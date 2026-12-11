// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  surfaceCache.ts
 * @brief A terrain's baked surface (a runtime virtual texture): one page per node of ground, of what the Terrain Layers shader would make
 *        of it before lighting, drawn once on the GPU and read by every frame after.
 *
 * A page is two squares side by side in one render target: the square-root encoded colour with roughness, and the octahedral normal
 * with occlusion and a flag for colours that fit in the atlas. Each square is `texels` across with a texel of border all round, so a
 * page read bilinearly at its edge meets its neighbour. The Terrain Surface Bake shader reads the ground's own material parameters
 * through Renderer.bakeMaterial.
 *
 * Pages are kept by node and by what they were made from (`source`): a node whose page of heights and paint was made again, or a ground
 * whose layers were packed again, gets a new source and its surface is drawn again. The least recently drawn page gives up its slot.
 */
import { DeviceStatus, Renderer, deviceGeneration, getDeviceStatus } from '../render/renderer';
import { Material } from '../render/material';
import { getResourceManager } from '../wasm/resourceManager';
import { log } from '../util/logger';
import type { QuadtreeParams } from './quadtree';

/** Render target flags: linear filtering (2). */
const TARGET_FLAGS = 2;
const MAX_COLUMNS = 7;
const MAX_ROWS = 9;
/** Offset added to a perspective page's published slot in a mixed-projection atlas. */
export const SURFACE_PERSPECTIVE_SLOT = MAX_COLUMNS * MAX_ROWS + 1;
const SURFACE_FADE_SECONDS = 0.15;
export const SURFACE_FADE_STEPS = 7;
/** Fits the fade steps inside the half-unit left by rounded terrain edge codes. */
export const SURFACE_FADE_ENCODING = 16;

/** Reserve enough slots for any cut of a bounded terrain, even as the eye moves. */
export function surfaceAtlasLayout(texels: number, tree: Pick<QuadtreeParams, 'leafSize' | 'levels' | 'bounds'>,
                                   from: number, textureLimit: number): { perRow: number; rows: number } | null {
    if (from >= tree.levels) return null;
    const side = texels + 2;
    const columns = Math.min(MAX_COLUMNS, Math.floor(textureLimit / (side * 2)));
    const rows = Math.min(MAX_ROWS, Math.floor(textureLimit / side));
    let pages = columns * rows;
    if (tree.bounds) {
        const [minX, minZ, maxX, maxZ] = tree.bounds;
        const span = tree.leafSize * 2 ** from;
        // A coarser page covers one or more of these cells, and the draw cut has no overlapping pages.
        const x = Math.ceil(maxX / span) - Math.floor(minX / span);
        const z = Math.ceil(maxZ / span) - Math.floor(minZ / span);
        pages = Math.min(pages, x * z);
    }
    if (!(pages > 0)) return null;

    let best = { perRow: columns, rows };
    if (pages === columns * rows) return best;
    for (let perRow = 1; perRow <= columns && perRow <= pages; perRow++) {
        const neededRows = Math.ceil(pages / perRow);
        if (neededRows > rows) continue;
        const cells = perRow * neededRows;
        const bestCells = best.perRow * best.rows;
        if (cells < bestCells || (cells === bestCells && Math.max(perRow * 2, neededRows) < Math.max(best.perRow * 2, best.rows))) {
            best = { perRow, rows: neededRows };
        }
    }
    return best;
}

/** What a page is drawn from: the node's corner, size and representative view distance, its page of heights and paint, and what it was all made from. */
export interface SurfaceRequest {
    key: string;
    source: string;
    x0: number;
    z0: number;
    size: number;
    /** Distance for the material's tiling blend, captured when the page is requested. Zero for orthographic views. */
    viewDistance: number;
    /** Present when the shader reads the projection from the page slot. */
    perspective?: boolean;
    pageX: number;
    pageY: number;
}

/** Terrain-local offset of the bake's pattern coordinates, with phases at that offset. */
export interface SurfaceBakeBasis {
    x: number;
    z: number;
    bind(material: number): void;
}

interface BakeFrame {
    basis: SurfaceBakeBasis;
    material: number;
    pending: number;
}

interface Page {
    slot: number;
    source: string;
    /** The two squares' bake tickets while they are being drawn, and whether each is done. */
    tickets: [number, number] | null;
    done: [boolean, boolean];
    ready: boolean;
    readyAt: number;
    used: number;
    frame?: BakeFrame;
}

export class SurfaceCache {
    readonly texels: number;
    readonly perRow: number;
    readonly rows: number;
    readonly width: number;
    readonly height: number;
    private target_ = 0;
    private texture_ = 0;
    private generation_ = -1;
    private readonly pages_ = new Map<string, Page>();
    private readonly free_: number[] = [];
    private tick_ = 0;
    private seconds_ = 0;
    private fading_ = false;
    private failed_ = false;
    private bakeFrame_?: BakeFrame;

    /** `texels` a page's side; `perRow` by `rows` pages. */
    constructor(texels: number, perRow: number, rows: number) {
        this.texels = texels;
        this.perRow = perRow;
        this.rows = rows;
        this.width = perRow * 2 * (texels + 2);
        this.height = rows * (texels + 2);
        for (let i = perRow * rows - 1; i >= 0; i--) this.free_.push(i);
    }

    /** The atlas's texture (a resource handle a material reads), made on first use; 0 when the renderer has no targets. */
    texture(): number {
        const generation = deviceGeneration();
        if (this.generation_ !== generation) {
            // Retire old writes before allowing their slots to be used again.
            if (this.target_) this.release();
            this.generation_ = generation;
            this.failed_ = false;
        }
        if (this.failed_ || this.texture_) return this.texture_;
        // Surface pages sample the restored layer textures, which can still be
        // placeholders while the new device is receiving their pixels.
        if (getDeviceStatus() !== DeviceStatus.Live) return 0;

        const target = Renderer.createRenderTarget(this.width, this.height, TARGET_FLAGS);
        const id = target ? Renderer.getTargetTexture(target) : 0;
        const texture = id ? getResourceManager()?.wrapDeviceTexture?.(id, this.width, this.height) ?? 0 : 0;
        if (!texture) {
            if (target) Renderer.releaseRenderTarget(target);
            this.failed_ = true;
            return 0;
        }
        this.target_ = target;
        this.texture_ = texture;
        return texture;
    }

    get allocatedTexture(): number { return this.texture_; }
    get fading(): boolean { return this.fading_; }

    /** Whether a bake failed outright (no target, shader or material that bakes): the ground is drawn from its layers. */
    get failed(): boolean { return this.failed_; }

    /** Every page is drawn again (the layers were packed again, the paint changed). */
    invalidate(): void {
        for (const page of this.pages_.values()) page.source = '';
    }

    /**
     * One frame: hands back the slot of each requested node whose page is ready, and asks for at most `budget` new pages to be drawn
     * through `material` and `shader`. The nearest requests, at the front of the list, have priority for atlas slots.
     * With an unscaled frame delta the slot's fractional part carries the remaining fade steps.
     */
    update(requests: readonly SurfaceRequest[], material: number, shader: number, budget: number,
           basis?: SurfaceBakeBasis, unscaledDelta?: number): Map<string, number> {
        this.fading_ = false;
        this.seconds_ += unscaledDelta ?? 0;
        const fade = unscaledDelta !== undefined;
        const ready = new Map<string, number>();
        if (!this.texture()) return ready;
        const tick = ++this.tick_;
        for (const page of this.pages_.values()) {
            if (this.poll(page, fade)) continue;
            log.warn('terrain', 'the engine could not bake the ground\'s surface; it is drawn from its layers');
            this.release();
            this.failed_ = true;
            return ready;
        }
        const capacity = this.perRow * this.rows;
        const admitted = Math.min(requests.length, capacity);
        // Pin the nearest pages before a new request takes a slot. A resident page can
        // be needed later in this list even if it was the least recently drawn.
        for (let i = 0; i < admitted; i++) {
            const r = requests[i]!;
            const page = this.pages_.get(r.key);
            if (page) page.used = tick;
            if (page?.ready && page.source === r.source) ready.set(r.key, this.slotForDraw(page, fade, r.perspective));
        }
        for (let i = 0; ready.size < admitted && budget > 0 && i < admitted; i++) {
            const r = requests[i]!;
            if (ready.has(r.key)) continue;
            let page = this.pages_.get(r.key);
            // Drawing already, from an older source: let it land, then draw again.
            if (page && (page.source === r.source || page.tickets)) continue;
            if (!page) {
                const slot = this.claim(tick);
                if (slot < 0) continue;
                page = { slot, source: '', tickets: null, done: [false, false], ready: false, readyAt: 0, used: tick };
                this.pages_.set(r.key, page);
            }
            this.bake(page, r, material, shader, basis);
            budget--;
        }
        // A farther page can still be drawn if it kept its slot while a nearer bake waited.
        for (let i = admitted; i < requests.length && ready.size < capacity; i++) {
            const r = requests[i]!;
            const page = this.pages_.get(r.key);
            if (page?.ready && page.source === r.source) {
                page.used = tick;
                ready.set(r.key, this.slotForDraw(page, fade, r.perspective));
            }
        }
        return ready;
    }

    private slotForDraw(page: Page, fade: boolean, perspective?: boolean): number {
        const slot = page.slot + (perspective ? SURFACE_PERSPECTIVE_SLOT : 0);
        if (!fade) {
            page.readyAt = -Infinity;
            return slot;
        }
        const age = this.seconds_ - page.readyAt;
        if (age >= SURFACE_FADE_SECONDS) return slot;
        const steps = Math.ceil((1 - age / SURFACE_FADE_SECONDS) * SURFACE_FADE_STEPS);
        this.fading_ = true;
        return slot + steps / SURFACE_FADE_ENCODING;
    }

    release(): void {
        this.fading_ = false;
        if (this.texture_) getResourceManager()?.releaseTexture(this.texture_);
        if (this.target_) Renderer.releaseRenderTarget(this.target_);
        // Releasing the target cancels queued writes. Consume any results that finished before it was released.
        for (const page of this.pages_.values()) {
            for (const i of [0, 1] as const) if (page.tickets && !page.done[i]) Renderer.bakeState(page.tickets[i]);
            this.releasePageFrame(page);
        }
        if (this.bakeFrame_) Material.release(this.bakeFrame_.material);
        this.bakeFrame_ = undefined;
        this.target_ = 0;
        this.texture_ = 0;
        this.pages_.clear();
        this.free_.length = 0;
        for (let i = this.perRow * this.rows - 1; i >= 0; i--) this.free_.push(i);
    }

    /** A free slot, or the least recently drawn page's (not one drawn this frame); -1 when every page is in use. */
    private claim(tick: number): number {
        const free = this.free_.pop();
        if (free !== undefined) return free;
        let oldest: [string, Page] | null = null;
        for (const entry of this.pages_) {
            // A pending write owns the slot until the renderer reports completion.
            if (entry[1].used >= tick || entry[1].tickets) continue;
            if (!oldest || entry[1].used < oldest[1].used) oldest = entry;
        }
        if (!oldest) return -1;
        this.pages_.delete(oldest[0]);
        return oldest[1].slot;
    }

    private bake(page: Page, r: SurfaceRequest, material: number, shader: number, basis?: SurfaceBakeBasis): void {
        const old = this.bakeFrame_;
        if (old?.basis !== basis) {
            this.bakeFrame_ = undefined;
            if (old && old.pending === 0) Material.release(old.material);
            if (basis) {
                const instance = Material.createInstance(material);
                basis.bind(instance);
                this.bakeFrame_ = { basis, material: instance, pending: 0 };
            }
        }
        // A queued bake can wait for its shader across origin shifts. Its child
        // material owns the original phases until both of the page draws finish.
        const frame = this.bakeFrame_;
        if (frame) {
            frame.pending++;
            page.frame = frame;
            material = frame.material;
        }
        const side = this.texels + 2;
        const x = (page.slot % this.perRow) * 2 * side, y = Math.floor(page.slot / this.perRow) * side;
        const x0 = r.x0 - (basis?.x ?? 0), z0 = r.z0 - (basis?.z ?? 0);
        const b = [r.pageX, r.pageY, r.viewDistance, this.texels] as const;
        page.tickets = [
            Renderer.bakeMaterial(material, shader, this.target_, x, y, side, side, [x0, z0, r.size, 0], b),
            Renderer.bakeMaterial(material, shader, this.target_, x + side, y, side, side, [x0, z0, r.size, 1], b),
        ];
        page.done = [false, false];
        page.source = r.source;
        page.ready = false;
    }

    private releasePageFrame(page: Page): void {
        const frame = page.frame;
        if (!frame) return;
        page.frame = undefined;
        if (--frame.pending === 0 && frame !== this.bakeFrame_) Material.release(frame.material);
    }

    private poll(page: Page, fade: boolean): boolean {
        if (!page.tickets) return true;
        for (const i of [0, 1] as const) {
            if (page.done[i]) continue;
            const state = Renderer.bakeState(page.tickets[i]);
            if (state !== 0) page.done[i] = true;
            if (state < 0) return false;
        }
        if (page.done[0] && page.done[1]) {
            page.tickets = null;
            page.ready = true;
            page.readyAt = fade ? this.seconds_ : -Infinity;
            this.releasePageFrame(page);
        }
        return true;
    }
}
