// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    pages.ts
 * @brief   The ground's height, slope and paint in pages: one per quadtree node, made from the source and kept in two atlas textures.
 *
 * @details A page is a node's square sampled `PAGE_TEXELS` times along each side (two samples to a cell of its patch), with one sample
 *          more past each edge so the slope at the edge is known and a filtered read there stays inside the page. Its three images:
 *            - heights: red and green the height over the source's range, high byte then low (read texel by texel and blended in the
 *              shader, as a filtered pair of bytes is no number); blue and alpha the normal's x and z (filtered);
 *            - paint and paint2: the weights of layers 1 to 4 and 5 to 8 (filtered).
 *          Pages are made as the tree asks for them, coarse ones first, within a time budget a frame, and the least recently drawn give
 *          their slot up when the atlas is full. A node whose page is not made yet is drawn by an ancestor's.
 */
import { FieldSource, ModifiedSource, type LayerWeights, type TerrainRegionSamples, type TerrainSource } from './source';
import { encodeGroundNormalAxis } from './groundNormal';
import { TERRAIN_PATCH_CELLS } from './patchTopology';

/** Cells along a patch's side, and samples along a page's (two to a cell). */
export const PATCH_CELLS = TERRAIN_PATCH_CELLS;
export const PAGE_TEXELS = PATCH_CELLS * 2;
/** A page's side in the atlas: its samples, the one on its far edge, and one past each edge. */
export const PAGE_SIDE = PAGE_TEXELS + 3;

/** The terrain-space distance between samples, also the width of a page's one-sample border. */
export function pageSampleStep(size: number): number {
    return size / PAGE_TEXELS;
}

/** A page's place and what it found. */
export interface Page {
    slot: number;
    /** The least and most height in it: the node's box. */
    min: number;
    max: number;
    /** When it was last drawn, for choosing which to give up. */
    used: number;
    /** The ground changed under it: it is still drawn, as it was, until a new image takes its slot. */
    stale?: boolean;
}

const PAGE_CONTENT_VERSION = Symbol('pageContentVersion');
type ResidentPage = Page & { [PAGE_CONTENT_VERSION]: number };

/** Identifies the height and paint currently in a resident page. */
export function pageContentVersion(page: Page): number {
    return (page as ResidentPage)[PAGE_CONTENT_VERSION];
}

/** The pixels of one page. */
export interface PageImage {
    heights: Uint8Array;
    paint: Uint8Array;
    paint2: Uint8Array;
    /** Extrema of the decoded interior heights used for the render bounds. */
    min: number;
    max: number;
    /** The origin and span of the encoded heights. A legacy pager uses the current terrain range. */
    heightRange?: readonly [min: number, span: number];
}

/** Snapshot the source's encoding range for the whole page, including any missing samples. */
export function pageHeightRange(source: Pick<TerrainSource, 'minHeight' | 'maxHeight'>): readonly [min: number, span: number] {
    const min = source.minHeight;
    return [min, Math.max(source.maxHeight - min, 1e-6)];
}

export function encodePageHeight(height: number, low: number, span: number): number {
    return Math.round(Math.min(Math.max((height - low) / span, 0), 1) * 65535);
}

/** Encoding is monotone, so decoding the two extrema bounds every interpolated interior sample. */
export function decodedPageHeightBounds(min: number, max: number, [low, span]: readonly [number, number]): Pick<PageImage, 'min' | 'max'> {
    return {
        min: Number.isFinite(min) ? low + encodePageHeight(min, low, span) / 65535 * span : low,
        max: Number.isFinite(max) ? low + encodePageHeight(max, low, span) / 65535 * span : low + span,
    };
}

/** The atlas's last row has room for two RGBA8 texels per resident page at stock sizes. */
export function pageRangesFit(table: PageTable): boolean {
    return table.perRow * PAGE_SIDE < table.atlasSize && table.capacity * 2 <= table.atlasSize;
}

/** Store the two floats little-endian, one in each RGBA8 texel. */
export function packPageHeightRange([min, span]: readonly [number, number]): Uint8Array {
    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    view.setFloat32(0, min, true);
    view.setFloat32(4, span, true);
    return bytes;
}

/** The source usually gives every page the same encoding range. Fill the row once, then upload any exceptions. */
export class PageRangeRow {
    private common?: readonly [number, number];
    private readonly overrides = new Map<number, readonly [number, number]>();

    constructor(private readonly capacity: number) {}

    clear(): void {
        this.common = undefined;
        this.overrides.clear();
    }

    write(slot: number, range: readonly [number, number], put: (x: number, width: number, bytes: Uint8Array) => void): void {
        const [min, span] = range;
        if (!this.common) {
            const packed = packPageHeightRange(range);
            const row = new Uint8Array(packed.length * this.capacity);
            for (let offset = 0; offset < row.length; offset += packed.length) row.set(packed, offset);
            put(0, this.capacity * 2, row);
            this.common = [min, span];
            return;
        }
        const [oldMin, oldSpan] = this.overrides.get(slot) ?? this.common;
        if (Object.is(min, oldMin) && Object.is(span, oldSpan)) return;
        put(slot * 2, 2, packPageHeightRange(range));
        if (Object.is(min, this.common[0]) && Object.is(span, this.common[1])) this.overrides.delete(slot);
        else this.overrides.set(slot, [min, span]);
    }
}

/**
 * Samples a node's page from `source`: square (x0, z0) to (x0 + size, z0 + size) in the terrain's space. Heights are encoded over
 * the source's range. Off an area's edge the ground is its nearest edge's, so the pages there are whole. A source that samples regions
 * (a provider) is asked for the page's whole grid at once, and may answer later. `repaint`, given, has the last word on each sample's
 * paint (a world's biomes), from the paint the source gave it.
 */
export function makePage(source: TerrainSource, x0: number, z0: number, size: number, repaint?: Repaint): PageImage | Promise<PageImage> {
    const n = PAGE_SIDE, step = pageSampleStep(size);
    if (source.region) {
        const got = source.region(x0 - step, z0 - step, step, n, { allowOverview: true });
        return got instanceof Promise ? got.then((r) => encodePage(source, x0, z0, step, r.heights, r, repaint))
            : encodePage(source, x0, z0, step, got.heights, got, repaint);
    }
    return finishPage(makePageJob(source, x0, z0, size, repaint));
}

/** A page made in bounded sample batches. Use only when height() is ready and synchronous; region-only providers keep their async path. */
export function* makePageJob(source: TerrainSource, x0: number, z0: number, size: number, repaint?: Repaint): Generator<number, PageImage, void> {
    const n = PAGE_SIDE, step = pageSampleStep(size), h = new Float32Array(n * n);
    const range = pageHeightRange(source);
    const [bx0, bz0, bx1, bz1] = source.bounds ?? [-Infinity, -Infinity, Infinity, Infinity];
    // Ground nothing is laid over here is read as itself: the terrain's source asks its modifiers at every sample, of every page.
    const [rx, rz] = fieldPageSlopeRadius(source);
    const read = source instanceof ModifiedSource && !source.touched(x0 - step - rx, z0 - step - rz, x0 + size + step + rx, z0 + size + step + rz) ? source.base : source;
    for (let j = 0; j < n; j++) {
        const row = j * n;
        const z = Math.min(Math.max(z0 + (j - 1) * step, bz0), bz1);
        for (let i = 0; i < n; i++) {
            const k = row + i;
            const x = Math.min(Math.max(x0 + (i - 1) * step, bx0), bx1);
            h[k] = read.height(x, z) ?? range[0];
            if ((k + 1) % 32 === 0) yield 0.4 * (k + 1) / h.length;
        }
    }
    yield 0.4;
    return yield* encodePageJob(read, x0, z0, step, h, range, undefined, repaint);
}

function finishPage(job: Generator<number, PageImage, void>): PageImage {
    for (;;) { const next = job.next(); if (next.done) return next.value; }
}

/** The paint of a sample at (x, z) in the terrain's space, `h` high and facing `ny` up, from what it would otherwise be. */
export type Repaint = (x: number, z: number, h: number, ny: number, w: LayerWeights) => LayerWeights;

/** Encodes a page's samples (row by row, one past each edge): heights and normals into one image, the paint into the other. */
function encodePage(source: TerrainSource, x0: number, z0: number, step: number, h: Float32Array, given?: TerrainRegionSamples, repaint?: Repaint): PageImage {
    return finishPage(encodePageJob(source, x0, z0, step, h, pageHeightRange(source), given, repaint, false));
}

function encodePaintBank(out: Uint8Array, at: number, weights: LayerWeights | Float32Array, start: number): void {
    for (let c = 0; c < 4; c++) {
        out[at + c] = Math.round(Math.min(Math.max(weights[start + c] ?? 0, 0), 1) * 255);
    }
}

/**
 * Where a page's samples along one axis stop repeating the terrain's low edge and start repeating its high one: the first sample past
 * the first's place, and the last before the last's. A page wholly on the ground answers 1 and the last but one.
 */
export function pageAxisRuns(origin: number, step: number, lo: number, hi: number): { afterLow: number; beforeHigh: number } {
    const last = PAGE_SIDE - 1;
    const at = (i: number): number => Math.min(Math.max(origin + (i - 1) * step, lo), hi);
    let afterLow = 1, beforeHigh = last - 1;
    while (afterLow <= last && at(afterLow) === at(0)) afterLow++;
    while (beforeHigh >= 0 && at(beforeHigh) === at(last)) beforeHigh--;
    return { afterLow, beforeHigh };
}

function pageSlopeAxis(origin: number, step: number, lo: number, hi: number) {
    const positions = Array.from({ length: PAGE_SIDE }, (_, i) => Math.min(Math.max(origin + (i - 1) * step, lo), hi));
    const last = positions.length - 1;
    const { afterLow, beforeHigh } = pageAxisRuns(origin, step, lo, hi);

    return positions.map((position, i) => {
        let before = Math.max(0, i - 1), after = Math.min(last, i + 1);
        // Repeated samples in the atlas border carry the slope of the nearest terrain edge.
        if (positions[before] === positions[after]) {
            if (position === positions[0] && afterLow <= last) after = afterLow;
            else if (position === positions[last] && beforeHigh >= 0) before = beforeHigh;
        }
        const span = lo === -Infinity && hi === Infinity ? 2 * step : positions[after]! - positions[before]!;
        return { position, before, after, span };
    });
}

export function fieldPageSlopeRadius(source: TerrainSource): readonly [number, number] {
    const base = source instanceof ModifiedSource ? source.base : source;
    return base instanceof FieldSource ? base.pageSlopeRadius : [0, 0];
}

function* encodePageJob(source: TerrainSource, x0: number, z0: number, step: number, h: Float32Array,
    range: readonly [min: number, span: number], given?: TerrainRegionSamples, repaint?: Repaint, sliced = true,
): Generator<number, PageImage, void> {
    const n = PAGE_SIDE;
    const [bx0, bz0, bx1, bz1] = source.bounds ?? [-Infinity, -Infinity, Infinity, Infinity];
    const axisX = pageSlopeAxis(x0, step, bx0, bx1), axisZ = pageSlopeAxis(z0, step, bz0, bz1);
    let min = Infinity, max = -Infinity;
    for (let j = 1; j <= n - 2; j++) for (let i = 1; i <= n - 2; i++) { const v = h[j * n + i]!; min = Math.min(min, v); max = Math.max(max, v); }
    const heights = new Uint8Array(n * n * 4), paint = new Uint8Array(n * n * 4), paint2 = new Uint8Array(n * n * 4);
    const p1 = given?.paint, p2 = given?.paint2;
    const hasRegionPaint = !!(p1 || p2);
    const paintMask = given?.paintMask;
    const [low, span] = range;
    // Read into the bytes at once, so the source may hand each sample the array it handed the last. A repaint may keep what it is given.
    const shared = !repaint && !!source.paintShared;
    const sharedFallback = !repaint && !!given?.paintFallbackShared;
    const base = source instanceof ModifiedSource ? source.base : source;
    const field = base instanceof FieldSource ? base : null;
    for (let j = 0; j < n; j++) {
        const axis = axisZ[j]!;
        const row = j * n, previous = axis.before * n, next = axis.after * n;
        const z = axis.position;
        for (let i = 0; i < n; i++) {
            const x = axisX[i]!;
            const k = row + i;
            const enc = encodePageHeight(h[k]!, low, span);
            let nx: number, ny: number, nz: number;
            if (field) {
                [nx, ny, nz] = field.pageNormal(x.position, z, source);
            } else {
                const sx = x.span > 0 ? (h[row + x.after]! - h[row + x.before]!) / x.span : 0;
                const sz = axis.span > 0 ? (h[next + i]! - h[previous + i]!) / axis.span : 0;
                const len = Math.sqrt(sx * sx + 1 + sz * sz);
                nx = -sx / len; ny = 1 / len; nz = -sz / len;
            }
            heights[k * 4] = enc >> 8;
            heights[k * 4 + 1] = enc & 255;
            heights[k * 4 + 2] = encodeGroundNormalAxis(nx);
            heights[k * 4 + 3] = encodeGroundNormalAxis(nz);
            const at = k * 4;
            const useRegionPaint = hasRegionPaint && (!paintMask || !!paintMask[k]);
            if (useRegionPaint && !repaint) {
                if (p1) encodePaintBank(paint, at, p1, at);
                if (p2) encodePaintBank(paint2, at, p2, at);
            } else {
                let w: LayerWeights = useRegionPaint
                    ? [p1?.[at] ?? 0, p1?.[at + 1] ?? 0, p1?.[at + 2] ?? 0, p1?.[at + 3] ?? 0,
                        ...(p2 ? [p2[at]!, p2[at + 1]!, p2[at + 2]!, p2[at + 3]!] : [])]
                    : (sharedFallback ? given!.paintFallbackShared!(x.position, z, h[k]!, ny)
                        : given?.paintFallback?.(x.position, z, h[k]!, ny))
                        ?? (shared ? source.paintShared!(x.position, z, h[k]!, ny) : source.paint(x.position, z, h[k]!, ny));
                if (repaint) w = repaint(x.position, z, h[k]!, ny, w);
                encodePaintBank(paint, at, w, 0);
                if (w.length > 4) encodePaintBank(paint2, at, w, 4);
            }
            if (sliced && (k + 1) % 32 === 0) yield 0.4 + 0.6 * (k + 1) / (n * n);
        }
    }
    return { heights, paint, paint2, ...decodedPageHeightBounds(min, max, range), heightRange: range };
}

/** Where the pages live: slots in a square atlas, given out and taken back by key. */
export class PageTable {
    readonly perRow: number;
    readonly capacity: number;
    private readonly pages_ = new Map<string, ResidentPage>();
    private readonly free_: number[] = [];
    /** Slots held for pages being drawn into them, by key: not resident yet, so not drawn, and not given up. */
    private readonly held_ = new Map<string, number>();
    private readonly drawnSlots_ = new Set<number>();
    private readonly retiredSlots_ = new Set<number>();
    private drawnPages_?: ReadonlyMap<string, unknown>;
    private drawnRevision_ = -1;
    private clock_ = 0;
    private revision_ = 0;

    constructor(readonly atlasSize: number) {
        this.perRow = Math.floor(atlasSize / PAGE_SIDE);
        this.capacity = this.perRow * this.perRow;
        for (let s = this.capacity - 1; s >= 0; s--) this.free_.push(s);
    }

    get(key: string): Page | undefined {
        return this.pages_.get(key);
    }

    /** Changes when a page arrives, leaves, is replaced or needs to be rebuilt. Touching only updates eviction order. */
    get revision(): number {
        return this.revision_;
    }

    /** Keep the atlas slots named by the actual draw alive until the renderer places another cut. */
    publishDrawn(drawn: ReadonlyMap<string, unknown>): void {
        if (this.drawnPages_ === drawn && this.drawnRevision_ === this.revision_) return;
        for (const slot of this.retiredSlots_) this.free_.push(slot);
        this.retiredSlots_.clear();
        this.drawnSlots_.clear();
        for (const key of drawn.keys()) {
            const page = this.pages_.get(key);
            if (page) this.drawnSlots_.add(page.slot);
        }
        this.drawnPages_ = drawn;
        this.drawnRevision_ = this.revision_;
    }

    private freeSlot(slot: number): void {
        if (this.drawnSlots_.has(slot)) this.retiredSlots_.add(slot);
        else this.free_.push(slot);
    }

    /** Marks pages drawn this frame, so they are the last to be given up. */
    touch(key: string): void {
        const p = this.pages_.get(key);
        if (p) p.used = this.clock_;
    }

    /** Moves the clock a frame on. */
    tick(): void {
        this.clock_++;
    }

    /** A slot for a new page under `key`: a free one, or the least recently drawn one not drawn this frame. Null when every slot is in use now. */
    claim(key: string, min: number, max: number): Page | null {
        const slot = this.held_.get(key) ?? this.pages_.get(key)?.slot ?? this.take();
        if (slot === null) return null;
        this.held_.delete(key);
        return this.publish(key, slot, min, max);
    }

    /** Publish a CPU-produced page after every atlas write succeeds, preserving any resident version while uploading. */
    upload(key: string, min: number, max: number, write: (slot: number) => void): Page | null {
        // A queued GPU write owns its slot until it lands or is canceled.
        if (this.held_.has(key)) return null;
        const slot = this.holdReplacement(key);
        if (slot === null) return null;
        try {
            write(slot);
        } catch (error) {
            this.release(key);
            throw error;
        }
        return this.claim(key, min, max);
    }

    private publish(key: string, slot: number, min: number, max: number): Page {
        const had = this.pages_.get(key);
        if (had) {
            if (had.slot !== slot) this.freeSlot(had.slot);
            had.slot = slot; had.min = min; had.max = max; had.used = this.clock_; had.stale = false;
            had[PAGE_CONTENT_VERSION] = ++this.revision_;
            return had;
        }
        const page: ResidentPage = { slot, min, max, used: this.clock_, [PAGE_CONTENT_VERSION]: ++this.revision_ };
        this.pages_.set(key, page);
        return page;
    }

    /** A free slot, or the least recently drawn page's (not one drawn this frame); null when every slot is in use now. */
    private take(preserve?: string): number | null {
        const free = this.free_.pop();
        if (free !== undefined) return free;
        let oldest: string | null = null, at = this.clock_;
        this.pages_.forEach((p, key) => {
            if (p.used < at && key !== preserve && !this.held_.has(key) && !this.drawnSlots_.has(p.slot)) { at = p.used; oldest = key; }
        });
        if (oldest === null) return null;
        const slot = this.pages_.get(oldest)!.slot;
        this.pages_.delete(oldest);
        this.revision_++;
        return slot;
    }

    /**
     * The slot a page is drawn into before it is known to be drawn (a draw on the GPU lands a frame after it is asked for): the page's
     * own when the ground changed under it, else one held for `key` until `claim` makes the page resident or `release` gives the slot
     * back. Null when every slot is in use now.
     */
    hold(key: string): number | null {
        const slot = this.held_.get(key) ?? this.pages_.get(key)?.slot ?? this.take();
        if (slot !== null) this.held_.set(key, slot);
        return slot;
    }

    /** Reserve a separate slot so a replacement's writes cannot reach the page still being drawn. */
    holdReplacement(key: string): number | null {
        const slot = this.held_.get(key) ?? this.take(key);
        if (slot !== null) this.held_.set(key, slot);
        return slot;
    }

    heldSlot(key: string): number | undefined { return this.held_.get(key); }

    /** Whether `key` has a slot to be drawn into: a resident page's, or one held for it. */
    has(key: string): boolean {
        return this.pages_.has(key) || this.held_.has(key);
    }

    /** Unpins a canceled redraw, or gives an undrawn page's slot back. */
    release(key: string): void {
        const slot = this.held_.get(key);
        if (slot === undefined) return;
        this.held_.delete(key);
        if (this.pages_.get(key)?.slot !== slot) this.freeSlot(slot);
    }

    /** Forgets the pages `test` names (the ground changed under them): they are made again as they are wanted. */
    forget(test: (key: string) => boolean): void {
        for (const [key, page] of this.pages_) {
            if (!test(key)) continue;
            this.pages_.delete(key);
            if (this.held_.get(key) !== page.slot) this.freeSlot(page.slot);
            this.revision_++;
        }
    }

    /**
     * Marks the pages `test` names as out of date without taking them away: they go on being drawn as they were until each is made again
     * (`claim` on its key), so an edit never leaves a hole in the ground while its pages are rebuilt over the next frames.
     */
    markStale(test: (key: string) => boolean): void {
        for (const [key, page] of this.pages_) {
            if (!test(key) || page.stale) continue;
            page.stale = true;
            this.revision_++;
        }
    }

    /** Whether the page under `key` is out of date. */
    isStale(key: string): boolean {
        return this.pages_.get(key)?.stale === true;
    }

    /** Forgets every page (the device lost the atlas, or the ground changed). */
    clear(): void {
        if (this.pages_.size > 0) this.revision_++;
        this.pages_.clear();
        this.held_.clear();
        this.drawnSlots_.clear();
        this.retiredSlots_.clear();
        this.drawnPages_ = undefined;
        this.free_.length = 0;
        for (let s = this.capacity - 1; s >= 0; s--) this.free_.push(s);
    }

    /** Where a slot's page starts in the atlas, in texels. */
    origin(slot: number): [number, number] {
        return [(slot % this.perRow) * PAGE_SIDE, Math.floor(slot / this.perRow) * PAGE_SIDE];
    }

    get size(): number {
        return this.pages_.size;
    }
}

/** Draw history shared across selections of the same terrain. */
export interface PageCutCache<T> {
    resident?: { table: PageTable; revision: number; chosen: readonly T[]; levels: number; drawn: ReadonlyMap<string, T> };
    lastDrawn?: { table: PageTable; drawn: ReadonlyMap<string, T>; maxLevel: number; stitchable: boolean };
    /** Some selected nodes have no resident page or ancestor. */
    hasUncovered?: boolean;
    /** The requested pages are for a new view, but this draw still uses the old cut. */
    retainedPrevious?: boolean;
}

/** Select resident pages and request missing pages or replacements for stale ones. */
export function resolvePageCut<T extends { level: number }>(
    table: PageTable, wanted: Map<string, T>, chosen: readonly T[], levels: number,
    keyOf: (node: T) => string, parentOf: (node: T) => T, cache?: PageCutCache<T>,
    balance?: (drawn: Map<string, T>, highest: number) => boolean,
): ReadonlyMap<string, T> {
    wanted.clear();
    const revision = table.revision;
    const resident = cache?.resident;
    if (cache) cache.retainedPrevious = false;
    if (resident?.table === table && resident.revision === revision && resident.chosen === chosen && resident.levels === levels) return resident.drawn;
    if (cache) cache.resident = undefined;
    const history = cache?.lastDrawn?.table === table ? cache.lastDrawn : undefined;
    const previous = history?.drawn;
    const maxLevel = Math.max(levels - 1, history?.maxLevel ?? -1);
    const missing = previous?.size ? new Map<string, T>() : undefined;
    const drawn = new Map<string, T>();
    let hasUncovered = false;
    let fallbacks: Set<string> | undefined;
    let coarsestFallback = -1;
    type Fallback = { key: string; node: T; page: Page };
    let routes: Map<string, Fallback | null> | undefined;
    const residentAncestor = (node: T): Fallback | null => {
        // An infinite terrain can shrink its roots when detail or reach changes.
        // Reuse coarser pages still resident in this atlas, even after the view has moved elsewhere.
        for (let ancestor = node; ancestor.level < maxLevel;) {
            ancestor = parentOf(ancestor);
            const key = keyOf(ancestor);
            const page = table.get(key);
            if (page) return { key, node: ancestor, page };
        }
        return null;
    };
    // A ready parent is the common case. Cache only the longer walks through missing pages.
    const findFallback = (node: T, key: string): Fallback | null => {
        const known = routes?.get(key);
        if (known !== undefined) return known;
        wanted.set(key, node);
        if (node.level + 1 >= levels) {
            const result = residentAncestor(node);
            (routes ??= new Map()).set(key, result);
            return result;
        }
        const parent = parentOf(node);
        const parentKey = keyOf(parent);
        const page = table.get(parentKey);
        const result = page ? { key: parentKey, node: parent, page } : findFallback(parent, parentKey);
        (routes ??= new Map()).set(key, result);
        return result;
    };
    for (const node of chosen) {
        let n = node;
        const selectedKey = keyOf(n);
        let key = selectedKey;
        let page = table.get(key);
        if (!page && n.level + 1 < levels) {
            wanted.set(key, n);
            n = parentOf(n);
            key = keyOf(n);
            page = table.get(key);
        }
        if (!page) {
            const fallback = findFallback(n, key);
            if (!fallback) {
                hasUncovered = true;
                missing?.set(selectedKey, node);
                continue;
            }
            ({ key, node: n, page } = fallback);
        }
        // A stale old root is temporary coverage; only the active cut's pages need rebuilding.
        if (page.stale === true && n.level < levels) wanted.set(key, n);
        if (n !== node) {
            (fallbacks ??= new Set()).add(key);
            coarsestFallback = Math.max(coarsestFallback, n.level);
        }
        drawn.set(key, n);
    }
    // Siblings share the same ancestors. Probe each branch only as far as a fallback can cover it.
    let covered: Map<string, boolean> | undefined;
    const underFallback = (node: T): boolean => {
        if (node.level >= coarsestFallback) return false;
        const parent = parentOf(node);
        const key = keyOf(parent);
        const previous = covered?.get(key);
        if (previous !== undefined) return previous;
        const result = fallbacks?.has(key) === true || underFallback(parent);
        (covered ??= new Map()).set(key, result);
        return result;
    };
    if (fallbacks) for (const [key, node] of drawn) if (underFallback(node)) drawn.delete(key);
    if (missing?.size && previous) {
        for (const [key, node] of missing) if (underFallback(node)) missing.delete(key);
        if (missing.size) retainUncoveredPages(table, drawn, previous, missing, keyOf, parentOf);
    }
    const stitchable = (!fallbacks && !missing?.size) || (balance?.(drawn, maxLevel) ?? true);
    // Keep the previous stitchable cut while its replacement waits for edge
    // pages. The requests still come from the new view.
    if (cache) {
        cache.hasUncovered = hasUncovered;
        if (!stitchable && history?.stitchable && previous?.size && previous.size < table.capacity
            && [...drawn.keys()].some(key => previous.has(key))
            && [...previous.keys()].every(key => table.get(key))) {
            cache.retainedPrevious = true;
            return previous;
        }
        cache.lastDrawn = { table, drawn, maxLevel, stitchable };
        if (wanted.size === 0) cache.resident = { table, revision, chosen, levels, drawn };
    }
    return drawn;
}

function retainUncoveredPages<T extends { level: number }>(table: PageTable, drawn: Map<string, T>, previous: ReadonlyMap<string, T>,
    missing: ReadonlyMap<string, T>, keyOf: (node: T) => string, parentOf: (node: T) => T): void {
    let coarsest = -1;
    for (const node of missing.values()) coarsest = Math.max(coarsest, node.level);
    // Keep a slot open for a missing page even if the previous cut filled the atlas.
    for (const [key, node] of previous) {
        if (drawn.size >= table.capacity - 1) break;
        if (node.level >= coarsest || !table.get(key)) continue;
        for (let ancestor = parentOf(node); ancestor.level <= coarsest; ancestor = parentOf(ancestor)) {
            if (!missing.has(keyOf(ancestor))) continue;
            drawn.set(key, node);
            break;
        }
    }
}

/** Drop queued replies that the current cut has abandoned. */
export function discardUnwantedPageReplies(replies: Map<string, PageImage> | undefined, asked: Set<string>,
                                           wanted: ReadonlyMap<string, unknown>): void {
    if (!replies) return;
    for (const key of replies.keys()) {
        if (wanted.has(key)) continue;
        replies.delete(key);
        asked.delete(key);
    }
}

/** Upload replies within the frame budget. Retry rejected uploads behind untried pages. */
export function uploadPageReplies(replies: Map<string, PageImage>, asked: Set<string>, wanted: Map<string, unknown>,
                                  store: (key: string, reply: PageImage) => boolean, hasTime: () => boolean): boolean {
    // A failed reply moves to the tail. Only visit the replies that were
    // already queued at the start, so no upload is retried in this frame.
    let remaining = replies.size;
    for (const [key, image] of replies) {
        const stored = store(key, image);
        replies.delete(key);
        if (stored) {
            asked.delete(key);
            wanted.delete(key);
        } else {
            replies.set(key, image);
        }
        if (!hasTime()) return false;
        if (--remaining === 0) break;
    }
    return true;
}

/** A full queue can borrow at most one extra batch to work around requests the current cut no longer needs. */
export function pageRequestReserve(
    inFlight: number, limit: number, asked: ReadonlySet<string>, wanted: ReadonlyMap<string, unknown>,
): number {
    if (inFlight < limit) return 0;
    let active = 0;
    for (const key of asked) if (wanted.has(key)) active++;
    return Math.min(limit, inFlight - active);
}

/**
 * Queue coarser pages first. Only measure and sort a level once it is reached. `stages` are sets of pages wanted before the rest,
 * each in the same order within itself.
 */
export function* orderPageRequests<T extends { level: number }>(
    wanted: ReadonlyMap<string, T>, asked: ReadonlySet<string>, distanceTo: (node: T, key: string) => number,
    stages: readonly ReadonlyMap<string, unknown>[] = [],
): Generator<{ key: string; node: T }, void> {
    const given = new Set<string>();
    for (const stage of stages) {
        const pages = new Map<string, T>();
        for (const key of stage.keys()) {
            const node = wanted.get(key);
            if (node !== undefined && !given.has(key)) { pages.set(key, node); given.add(key); }
        }
        yield* orderPageRequests(pages, asked, distanceTo);
    }
    const levels = new Map<number, { key: string; node: T; distance: number }[]>();
    for (const [key, node] of wanted) {
        if (asked.has(key) || given.has(key)) continue;
        let requests = levels.get(node.level);
        if (!requests) levels.set(node.level, requests = []);
        requests.push({ key, node, distance: 0 });
    }
    for (const level of [...levels.keys()].sort((a, b) => b - a)) {
        const requests = levels.get(level)!;
        if (requests.length > 1) {
            for (const request of requests) request.distance = distanceTo(request.node, request.key);
            requests.sort((a, b) => a.distance - b.distance);
        }
        yield* requests;
    }
}
