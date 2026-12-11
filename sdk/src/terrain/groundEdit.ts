// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    groundEdit.ts
 * @brief   A handle on one area terrain's ground that a tool can change: strokes in, the drawn ground, its queries and its collision follow.
 *
 * @details The ground an area draws is a field of heights and up to two splatmaps (source.ts). A handle changes those arrays in place with
 *          the brushes of sculpt.ts and has the terrain make again only the pages the stroke reached. A stroke is bracketed by
 *          {@link GroundEdit.begin} and {@link GroundEdit.end}, and `end` returns what changed as a {@link GroundPatch} that
 *          {@link GroundEdit.apply} lays down either way, which is what an editor's undo is made of. Nothing here writes a file: the
 *          arrays are what {@link GroundEdit.heightmapPixels} and {@link GroundEdit.splatmapPixels} hand over to be saved.
 */
import { paintKernel, touchesPaintSelection, type TerrainPaintSettings } from './weightBrush';
import type { Heightfield } from './heightfield';
import type { FieldSource, Splat } from './source';
import type { ModifiedSource } from './source';
import { encodeHeightmap, paintSplat, reach, sculptField, SculptMode, unionDirty, validPaintDab, type BrushProfile, type Dirty, type PaintDab } from './sculpt';
import { sampleSplat } from './paint';
import { gridFootprint, projectPaintChange } from './paintProjection';

type Texels = Float32Array | Uint8Array;

interface Tile<T> { rect: Dirty; before: T; after: T }

/** @internal What one stroke changed in one array: the 32-by-32 tiles it touched, as they were and as they are. */
export interface Piece<T> { rect: Dirty; width: number; tiles: Tile<T>[] }

const TILE = 32;

/** What one stroke changed. @experimental */
export interface GroundPatch {
    heights: Piece<Float32Array> | null;
    splat: Piece<Uint8Array> | null;
    splat2: Piece<Uint8Array> | null;
}

/** @internal */
export class BeforeTiles<T extends Texels> {
    readonly kept = new Map<number, { rect: Dirty; before: T }>();

    constructor(private readonly width: number, private readonly height: number, private readonly stride: number) {}

    keep(now: T, span: Dirty): void {
        for (let tj = span.j0 >> 5; tj <= span.j1 >> 5; tj++) for (let ti = span.i0 >> 5; ti <= span.i1 >> 5; ti++) {
            const key = tj * (((this.width - 1) >> 5) + 1) + ti;
            if (this.kept.has(key)) continue;
            const rect = { i0: ti * TILE, j0: tj * TILE, i1: Math.min(ti * TILE + TILE - 1, this.width - 1), j1: Math.min(tj * TILE + TILE - 1, this.height - 1) };
            this.kept.set(key, { rect, before: copied(now, this.width, rect, this.stride) });
        }
    }

    piece(now: T, rect: Dirty): Piece<T> {
        const tiles = [...this.kept.values()].map((tile) => ({ ...tile, after: copied(now, this.width, tile.rect, this.stride) }));
        return { rect, width: this.width, tiles };
    }
}

/** @internal Channels carrying saved or in-memory data. */
export function usedChannels(image: Splat | null): number {
    if (!image) return 0;
    let used = 0;
    for (let i = 0; i < image.pixels.length && used !== 15; i++) if (image.pixels[i]) used |= 1 << (i % 4);
    return used;
}

/** @internal Clears only a detached layer's bytes and keeps the affected tiles for undo. */
export function clearChannel(image: Splat | null, channel: number): Piece<Uint8Array> | null {
    if (!image) return null;
    const { width, height, pixels } = image, rect = { i0: width, j0: height, i1: -1, j1: -1 };
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (!pixels[(y * width + x) * 4 + channel]) continue;
        rect.i0 = Math.min(rect.i0, x); rect.i1 = Math.max(rect.i1, x);
        rect.j0 = Math.min(rect.j0, y); rect.j1 = y;
    }
    if (rect.i1 < 0) return null;
    const before = new BeforeTiles<Uint8Array>(width, height, 4);
    before.keep(pixels, rect);
    for (let y = rect.j0; y <= rect.j1; y++) for (let x = rect.i0; x <= rect.i1; x++) pixels[(y * width + x) * 4 + channel] = 0;
    return before.piece(pixels, rect);
}

interface Open {
    heights: BeforeTiles<Float32Array>;
    splat: BeforeTiles<Uint8Array> | null;
    splat2: BeforeTiles<Uint8Array> | null;
    h: Dirty | null;
    s: Dirty | null;
    s2: Dirty | null;
}

/** What a handle needs of its terrain. @internal */
export interface GroundHost {
    /** Makes again the pages and the collision of the world square [minX, minZ, maxX, maxZ]. */
    remake(b: readonly [number, number, number, number]): void;
}

/** @internal Terrain-local bounds of the samples affected by an edit and its interpolation. */
export function groundGridBounds(dirty: Dirty, width: number, height: number, sizeX: number, sizeZ: number,
                                 radius: number): [number, number, number, number] {
    return [
        (gridFootprint(dirty.i0 - radius, width) - 0.5) * sizeX,
        (gridFootprint(dirty.j0 - radius, height) - 0.5) * sizeZ,
        (gridFootprint(dirty.i1 + radius, width) - 0.5) * sizeX,
        (gridFootprint(dirty.j1 + radius, height) - 0.5) * sizeZ,
    ];
}

/** One area terrain's ground, open to brushes. @experimental */
export class GroundEdit {
    private open_: Open | null = null;

    /** @internal */
    constructor(private readonly host: GroundHost, private readonly source: FieldSource, private readonly modified: ModifiedSource,
                private readonly sizeX: number, private readonly sizeZ: number) {}

    get field(): Heightfield { return this.source.field; }
    get samplesX(): number { return this.source.field.width; }
    get samplesZ(): number { return this.source.field.height; }
    /** The world height the field's 0 sits at and its 1 reaches. */
    /** Active material layers and their stable weightmap slots, when the terrain has layer info. */
    get paintTargets() { return this.source.paintLayout; }
    get minHeight(): number { return this.source.minHeight; }
    get maxHeight(): number { return this.source.maxHeight; }
    get area(): { sizeX: number; sizeZ: number } { return { sizeX: this.sizeX, sizeZ: this.sizeZ }; }
    /** The terrain's world position on the ground plane: the brush's world (x, z) is this far from the terrain's own. */
    get origin(): { x: number; z: number } { return { x: this.modified.origin.x, z: this.modified.origin.z }; }

    private get span(): number { return Math.max(this.maxHeight - this.minHeight, 1e-6); }

    /** The height of the ground (the brushes' own, without modifiers laid over it) at world (x, z), or null off the area. */
    heightAt(x: number, z: number): number | null {
        return this.source.height(x - this.modified.origin.x, z - this.modified.origin.z);
    }

    begin(): void {
        if (this.open_) return;
        this.open_ = {
            heights: new BeforeTiles(this.field.width, this.field.height, 1), splat: null, splat2: null,
            h: null, s: null, s2: null,
        };
    }

    /**
     * One dab of height. `amount` is in world units for raise, lower and clay (signed for clay) and 0 to 1 for smooth
     * and flatten (how much of the way they go); `target` is flatten's world height. At the world position (x, z).
     */
    sculpt(mode: number, x: number, z: number, radius: number, falloff: number, amount: number, target?: number, profile?: BrushProfile): void {
        const o = this.modified.origin;
        const dab = { mode, brush: { ...profile, x: x - o.x, z: z - o.z, radius, falloff }, amount: mode <= SculptMode.Lower || mode === SculptMode.Clay ? amount / this.span : amount,
            target: target === undefined ? undefined : (target - this.minHeight) / this.span };
        if (this.open_) {
            const span = reach(this.field.width, this.field.height, this.sizeX, this.sizeZ, dab.brush);
            if (span) this.open_.heights.keep(this.field.data, span);
        }
        const hit = sculptField(this.field, this.sizeX, this.sizeZ, dab);
        if (!hit) return;
        if (this.open_) this.open_.h = unionDirty(this.open_.h, hit);
        this.remakeGrid(this.field, hit, this.source.heightFilterRadius);
    }

    /** One dab of paint at the world position (x, z). Layers 5 to 8 make the second splatmap if there is none. */
    paint(layer: number, x: number, z: number, radius: number, falloff: number, strength: number, erase = false, profile?: BrushProfile, settings?: TerrainPaintSettings): void {
        if (!validPaintDab(layer, strength)) return;
        const world = { ...profile, x, z, radius, falloff };
        if (!touchesPaintSelection(world, this.sizeX, this.sizeZ, settings)) return;
        const o = this.modified.origin;
        const brush = { ...world, x: x - o.x, z: z - o.z };
        const { a, b, publish } = this.source.prepareSplats(layer > 3 || (settings?.weighted ?? 0) > 15);
        const dab = { layer, brush, strength, erase, settings, worldCenter: { x, z } };
        if (a.width === 1 || a.height === 1 || (b && (b.width !== a.width || b.height !== a.height))) {
            this.paintOnMixedGrids(a, b, dab, publish);
            return;
        }
        const span = reach(a.width, a.height, this.sizeX, this.sizeZ, brush);
        let beforeA = this.open_?.splat, beforeB = this.open_?.splat2;
        if (this.open_ && span) {
            (beforeA ??= new BeforeTiles(a.width, a.height, 4)).keep(a.pixels, span);
            if (b) (beforeB ??= new BeforeTiles(b.width, b.height, 4)).keep(b.pixels, span);
        }
        const hit = paintSplat(a, b, this.sizeX, this.sizeZ, dab);
        if (!hit) return;
        publish?.();
        if (this.open_) {
            this.open_.splat = beforeA ?? null;
            this.open_.splat2 = beforeB ?? null;
            this.open_.s = unionDirty(this.open_.s, hit);
            if (b) this.open_.s2 = unionDirty(this.open_.s2, hit);
        }
        this.remakeGrid(a, hit);
    }

    private paintOnMixedGrids(a: Splat, b: Splat | null, dab: PaintDab, publish?: () => void): void {
        const width = Math.max(a.width === 1 ? 3 : a.width, b?.width ?? 0);
        const height = Math.max(a.height === 1 ? 3 : a.height, b?.height ?? 0);
        const span = reach(width, height, this.sizeX, this.sizeZ, dab.brush);
        if (!span) return;
        const halo = paintKernel(dab.settings);
        const i0 = Math.max(span.i0 - halo, 0), i1 = Math.min(span.i1 + halo, width - 1);
        const j0 = Math.max(span.j0 - halo, 0), j1 = Math.min(span.j1 + halo, height - 1);
        const w = i1 - i0 + 1, h = j1 - j0 + 1;
        const sample = (splat: Splat): Splat => {
            const pixels = new Uint8Array(w * h * 4), weights = [0, 0, 0, 0];
            for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
                sampleSplat(weights, 0, splat, (i + i0) / (width - 1), (j + j0) / (height - 1));
                for (let c = 0; c < 4; c++) pixels[(j * w + i) * 4 + c] = Math.round(weights[c]! * 255);
            }
            return { width: w, height: h, pixels };
        };
        const first = sample(a), second = b && sample(b);
        const beforeA = first.pixels.slice(), beforeB = second?.pixels.slice();
        const dx = this.sizeX / (width - 1), dz = this.sizeZ / (height - 1);
        const centerX = (i0 + i1) * dx / 2 - this.sizeX / 2, centerZ = (j0 + j1) * dz / 2 - this.sizeZ / 2;
        const brush = { ...dab.brush, x: dab.brush.x - centerX, z: dab.brush.z - centerZ };
        const hit = paintSplat(first, second, (w - 1) * dx, (h - 1) * dz, { ...dab, brush });
        if (!hit) return;
        const placement = { x: -i0, z: -j0, cellsX: width - 1, cellsZ: height - 1 };
        const write = (target: Splat, previous: Uint8Array, next: Uint8Array, bank: 'splat' | 'splat2') => {
            return projectPaintChange(target, { width: w, height: h, previous, next, hit }, placement, (rect) => {
                if (!this.open_) return;
                (this.open_[bank] ??= new BeforeTiles(target.width, target.height, 4)).keep(target.pixels, rect);
                if (bank === 'splat') this.open_.s = unionDirty(this.open_.s, rect);
                else this.open_.s2 = unionDirty(this.open_.s2, rect);
            });
        };
        const dirtyA = write(a, beforeA, first.pixels, 'splat');
        const dirtyB = b && second && beforeB ? write(b, beforeB, second.pixels, 'splat2') : null;
        if (dirtyA || dirtyB) publish?.();
        if (dirtyA) this.remakeGrid(a, dirtyA);
        if (b && dirtyB) this.remakeGrid(b, dirtyB);
    }

    usedPaintSlots(): number {
        const { a, b } = this.source.splats();
        return usedChannels(a) | (usedChannels(b) << 4);
    }

    /** Remove a detached storage channel and return its undo patch. */
    clearPaintLayer(slot: number): GroundPatch | null {
        if (!Number.isInteger(slot) || slot < 0 || slot > 7) return null;
        const { a, b } = this.source.splats(), part = clearChannel(slot < 4 ? a : b, slot % 4);
        if (!part) return null;
        const patch = { heights: null, splat: slot < 4 ? part : null, splat2: slot >= 4 ? part : null };
        this.apply(patch, 'after');
        return patch;
    }

    /** Ends the stroke and says what it changed, or null when it changed nothing. */
    end(): GroundPatch | null {
        const o = this.open_;
        this.open_ = null;
        if (!o) return null;
        const { a, b } = this.source.splats();
        const patch: GroundPatch = {
            heights: o.h ? o.heights.piece(this.field.data, o.h) : null,
            splat: o.s && a && o.splat ? o.splat.piece(a.pixels, o.s) : null,
            splat2: o.s2 && b && o.splat2 ? o.splat2.piece(b.pixels, o.s2) : null,
        };
        return patch.heights || patch.splat || patch.splat2 ? patch : null;
    }

    /** Lays a patch's `before` or its `after` back over the ground. */
    apply(patch: GroundPatch, side: 'before' | 'after'): void {
        const { a, b } = this.source.splats();
        const restore = <T extends Texels>(piece: Piece<T> | null, pixels: T, grid: { width: number; height: number }, stride: number, radius?: number) => {
            if (!piece) return;
            put(pixels, piece, side, stride);
            this.remakeGrid(grid, piece.rect, radius);
        };
        restore(patch.heights, this.field.data, this.field, 1, this.source.heightFilterRadius);
        if (a) restore(patch.splat, a.pixels, a, 4);
        if (b) restore(patch.splat2, b.pixels, b, 4);
    }

    /** The heights as the image a heightmap is saved as: red and green 16 bits, `RGBA`, `field.width` by `field.height`. */
    heightmapPixels(): { width: number; height: number; pixels: Uint8Array } {
        return { width: this.field.width, height: this.field.height, pixels: encodeHeightmap(this.field) };
    }

    /** The splatmaps as `RGBA` images to save, null where the ground has none. */
    splatmapPixels(): { a: Splat | null; b: Splat | null } {
        return this.source.splats();
    }

    private remakeGrid(grid: { width: number; height: number }, dirty: Dirty, radius = 1): void {
        const { x, z } = this.origin;
        const [x0, z0, x1, z1] = groundGridBounds(dirty, grid.width, grid.height, this.sizeX, this.sizeZ, radius);
        this.host.remake([x0 + x, z0 + z, x1 + x, z1 + z]);
    }
}

function blank<T extends Texels>(like: T, rect: Dirty, stride: number): T {
    return new (like.constructor as { new (n: number): T })((rect.i1 - rect.i0 + 1) * (rect.j1 - rect.j0 + 1) * stride);
}

function copied<T extends Texels>(from: T, width: number, rect: Dirty, stride: number): T {
    const out = blank(from, rect, stride), w = (rect.i1 - rect.i0 + 1) * stride;
    for (let j = rect.j0; j <= rect.j1; j++) {
        const at = (j * width + rect.i0) * stride;
        out.set(from.subarray(at, at + w) as never, (j - rect.j0) * w);
    }
    return out;
}

/** @internal */
export function put<T extends Texels>(into: T, p: Piece<T>, side: 'before' | 'after', stride: number): void {
    for (const tile of p.tiles) {
        const from = tile[side], r = tile.rect, w = (r.i1 - r.i0 + 1) * stride;
        for (let j = r.j0; j <= r.j1; j++) {
            const row = (j - r.j0) * w;
            into.set(from.subarray(row, row + w) as never, (j * p.width + r.i0) * stride);
        }
    }
}
