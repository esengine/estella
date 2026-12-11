// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tiles.ts
 * @brief   An area's ground kept as tiles (`.esterrain`): a coarse overview always in memory, and full-detail tiles read near where
 *          they are looked at and let go, least recently used first, past a budget.
 *
 * @details Tiles share their edge samples, so tile (tx, tz) of `tileSamples` a side covers the area's samples
 *          [tx (tileSamples - 1), (tx + 1)(tileSamples - 1)] along x and the same along z. A page as coarse as the overview or coarser is
 *          made from it alone; a finer one uses it wherever a tile is missing. A height where no tile is in memory is not known yet (null),
 *          as with a provider: collision and queries try again once it is.
 */
import { normalizeLegacyPaint, normalizeLegacyPaintBanks, paintWeights, sampleSplat, sampleSplatBanks, sampleSplatPair } from './paint';
import { initialPaintWeights, materialPaintWeights, writeInitialPaintWeights, writeMaterialPaintWeights, writeWeightBytes, type TerrainPaintTarget } from './paintLayers';
import { curveBetween, heightfieldFromPixels, heightfieldWithCells, sampleHeight, terrainNormal, type Heightfield } from './heightfield';
import { overlappingTerrainTiles, terrainTileSizeError, type TerrainTileEntry, type TerrainTilesDocument } from './tileDocument';
import type { TerrainData } from './terrainPlugin';
import type { LayerWeights, Splat, TerrainRegionOptions, TerrainRegionSamples, TerrainSource } from './source';
import { log } from '../util/logger';

export { parseTerrainTiles, type TerrainTileEntry, type TerrainTilesDocument } from './tileDocument';

/** An image's pixels as the terrain reads them. */
export interface TerrainImage { width: number; height: number; pixels: Uint8Array; wide?: Uint16Array }

type ReadTerrainImage = (path: string) => Promise<TerrainImage | null>;

function asSplat(image: TerrainImage | null): Splat | null {
    return image && { width: image.width, height: image.height, pixels: image.pixels };
}

/** @internal Reads the overview's height and paint together, for initial load and asset refresh. */
export async function readTileOverview(
    doc: TerrainTilesDocument, read: ReadTerrainImage,
): Promise<{ field: Heightfield; splat: Splat | null; splat2: Splat | null } | null> {
    const [height, a, b] = await Promise.all([
        read(doc.overview), doc.overviewSplat ? read(doc.overviewSplat) : null, doc.overviewSplat2 ? read(doc.overviewSplat2) : null,
    ]);
    if (!height) return null;
    const field = heightfieldWithCells(heightfieldFromPixels(height.width, height.height, height.pixels, doc.format, height.wide));
    return { field, splat: asSplat(a), splat2: asSplat(b) };
}

/** What a tiled ground holds in memory and is reading. @experimental */
export interface TerrainTileStats { resident: number; reading: number; bytes: number; reads: number; evictions: number }

/** @internal One tile in memory. */
export interface Tile { field: Heightfield; splat: Splat | null; splat2: Splat | null; bytes: number; used: number }

interface TileSample { key: string; tx: number; tz: number; lx: number; lz: number }

function hasPaint(tile: Tile | null | undefined): tile is Tile {
    return !!(tile?.splat || tile?.splat2);
}

type Params = Pick<TerrainData, 'sizeX' | 'sizeZ' | 'height' | 'rockSlope' | 'dirtHeight' | 'snowHeight'> & { smooth?: boolean };

/** The default most a tiled ground keeps of its full-detail tiles in memory. */
export const TERRAIN_TILE_BUDGET = 256 * 1024 * 1024;

/** An area's ground read from tiles. @experimental */
export class TiledSource implements TerrainSource {
    paintLayout?: TerrainPaintTarget[];
    readonly infinite = false;
    readonly bounds: readonly [number, number, number, number];
    readonly minHeight = 0;
    readonly maxHeight: number;
    /** Samples along the whole area's sides. */
    readonly samplesX: number;
    readonly samplesZ: number;
    private readonly entries_ = new Map<string, TerrainTileEntry>();
    private readonly tiles_ = new Map<string, Tile>();
    private readonly reading_ = new Map<string, Promise<Tile | null>>();
    private readonly refreshQueued_ = new Set<string>();
    private readonly preserveDuringRead_ = new Set<string>();
    private readonly failedReads_ = new Set<string>();
    // Render and collision pages can still depend on detail after its CPU pixels have been evicted.
    private readonly evictedTiles_ = new Map<string, { splat: boolean; splat2: boolean }>();
    private changed_: Set<TerrainTileEntry> | null = null;
    private readonly importedHeights_ = new Map<string, Heightfield>();
    private readonly dirty_ = new Set<string>();
    private readonly pins_ = new Map<string, number>();
    private restoration_: Promise<void> | null = null;
    private overview_: Heightfield;
    private overviewDirty_ = false;
    private overviewChanged_ = false;
    private overviewEditRevision_ = 0;
    private overviewRefreshPending_ = false;
    private readingOverview_ = false;
    /** @internal Whether newly named images still need to be written to the manifest. */
    documentDirty = false;
    private clock_ = 0;
    /** The tile last read a sample from, and which it was: a curve reads sixteen samples, nearly always of one tile. */
    private near_: Tile | undefined;
    private nearX_ = -1;
    private nearZ_ = -1;
    private bytes_ = 0;
    private reads_ = 0;
    private evictions_ = 0;

    constructor(
        readonly doc: TerrainTilesDocument,
        private readonly params: Params,
        overview: Heightfield,
        private overviewSplat: Splat | null,
        private overviewSplat2: Splat | null,
        private readonly read: (path: string) => Promise<TerrainImage | null>,
        public budget = TERRAIN_TILE_BUDGET,
    ) {
        this.bounds = [-params.sizeX / 2, -params.sizeZ / 2, params.sizeX / 2, params.sizeZ / 2];
        this.overview_ = overview;
        this.maxHeight = params.height;
        this.samplesX = doc.tilesX * (doc.tileSamples - 1) + 1;
        this.samplesZ = doc.tilesZ * (doc.tileSamples - 1) + 1;
        for (const t of doc.tiles) this.entries_.set(`${t.x}:${t.z}`, t);
    }

    stats(): TerrainTileStats {
        return { resident: this.tiles_.size, reading: this.reading_.size, bytes: this.bytes_, reads: this.reads_, evictions: this.evictions_ };
    }

    get overview(): Heightfield { return this.overview_; }

    /** @internal Whether replacing this source would discard edits. */
    get hasLocalEdits(): boolean {
        return this.dirty_.size > 0 || this.overviewDirty_ || this.documentDirty || this.restoringEdits;
    }

    /** @internal Prepare the new detail under the resident tiles before switching sources. */
    async warmResidentTiles(previous: TiledSource, current: () => boolean): Promise<void> {
        const warmed = new Set<string>();
        while (current()) {
            const keys = new Set<string>();
            // The previous ground stays live and may stream another tile while these reads are pending.
            for (const key of previous.tiles_.keys()) {
                const [left, back, right, front] = overlappingTerrainTiles(previous.entries_.get(key)!, previous.doc, this.doc);
                // Shared edge samples do not make tiles on the other side of the edge part of this footprint.
                if ((right - left) * (front - back) > this.entries_.size) {
                    for (const [nextKey, tile] of this.entries_) {
                        if (tile.x >= left && tile.x < right && tile.z >= back && tile.z < front) keys.add(nextKey);
                    }
                } else {
                    for (let tz = back; tz < front; tz++) for (let tx = left; tx < right; tx++) {
                        const nextKey = `${tx}:${tz}`;
                        if (this.entries_.has(nextKey)) keys.add(nextKey);
                    }
                }
            }
            const pending = [...keys].filter(key => !warmed.has(key));
            if (pending.length === 0) return;
            for (const key of pending) {
                if (!current()) return;
                await this.ensure(key);
                warmed.add(key);
            }
        }
    }

    /** Bytes the overview holds, which stay for as long as the ground does. */
    get overviewBytes(): number {
        return this.overview.data.byteLength + (this.overviewSplat?.pixels.byteLength ?? 0) + (this.overviewSplat2?.pixels.byteLength ?? 0);
    }

    /** The world-unit spacing of the overview's samples along x. */
    get overviewSpacing(): number {
        return this.params.sizeX / Math.max(this.overview.width - 1, 1);
    }

    /** @internal Farthest detailed sample the tile's height interpolation can read, in texels. */
    /** Pages at or above this spacing can use the overview alone on both axes. */
    get overviewPageSpacing(): number {
        const z = this.params.sizeZ / Math.max(this.overview.height - 1, 1);
        return Math.max(this.overviewSpacing, z) * 0.999;
    }

    get heightFilterRadius(): 1 | 2 {
        return this.params.smooth ? 2 : 1;
    }

    private containsPoint(x: number, z: number): boolean {
        const [minX, minZ, maxX, maxZ] = this.bounds;
        return x >= minX && x <= maxX && z >= minZ && z <= maxZ;
    }

    height(x: number, z: number): number | null {
        return this.containsPoint(x, z) ? this.sampleHeightAt(x, z, true) : null;
    }

    private sampleHeightAt(x: number, z: number, loadMissing: boolean): number | null {
        const at = this.locate(x, z), tile = this.tileForSample(at, loadMissing);
        if (!tile) return null;
        tile.used = ++this.clock_;
        const curved = this.params.smooth ? this.curvedAt(x, z) : null;
        return this.params.height * (curved ?? bilinear(tile.field.data, tile.field.width, at.lx, at.lz));
    }

    /** The area's sample (ix, iz) from a tile in memory, or NaN where none that holds it is (or there is no such sample). */
    private sampleOf(ix: number, iz: number): number {
        if (ix < 0 || iz < 0 || ix >= this.samplesX || iz >= this.samplesZ) return NaN;
        const n = this.doc.tileSamples - 1;
        const tx = Math.min(Math.floor(ix / n), this.doc.tilesX - 1), tz = Math.min(Math.floor(iz / n), this.doc.tilesZ - 1);
        if (this.near_ && tx === this.nearX_ && tz === this.nearZ_) return this.near_.field.data[(iz - tz * n) * this.near_.field.width + ix - tx * n]!;
        let tile = this.tiles_.get(`${tx}:${tz}`), lx = ix - tx * n, lz = iz - tz * n;
        if (tile) {
            this.near_ = tile; this.nearX_ = tx; this.nearZ_ = tz;
        } else {
            // A sample on a tile's first row or column is the last of the tile before it.
            const bx = lx === 0 && tx > 0, bz = lz === 0 && tz > 0;
            if (bx) tile = this.tiles_.get(`${tx - 1}:${tz}`);
            if (tile) lx = n;
            else if (bz) {
                tile = this.tiles_.get(`${tx}:${tz - 1}`);
                if (tile) lz = n;
                else if (bx) {
                    tile = this.tiles_.get(`${tx - 1}:${tz - 1}`);
                    lx = n;
                    lz = n;
                }
            }
            if (!tile) return NaN;
        }
        return tile.field.data[lz * tile.field.width + lx]!;
    }

    /**
     * The height (0 to 1) at (x, z) on the curved ground through the area's samples, as `sampleHeightSmooth` curves one heightmap: through
     * sixteen samples, across tiles where they lie in more than one. A sample that is not in memory, like one past the area's edge, is
     * taken to lie where the ground was going. Null where the four about the point are not all in memory.
     */
    private curvedAt(x: number, z: number): number | null {
        const gx = clamp(x / this.params.sizeX + 0.5, 0, 1) * (this.samplesX - 1), gz = clamp(z / this.params.sizeZ + 0.5, 0, 1) * (this.samplesZ - 1);
        const x1 = Math.min(Math.floor(gx), this.samplesX - 2), z1 = Math.min(Math.floor(gz), this.samplesZ - 2), fx = gx - x1, fz = gz - z1;
        const b = this.curvedRow(x1, z1, fx), c = this.curvedRow(x1, z1 + 1, fx);
        if (Number.isNaN(b) || Number.isNaN(c)) return null;
        const a = this.curvedRow(x1, z1 - 1, fx), d = this.curvedRow(x1, z1 + 2, fx);
        return curveBetween(Number.isNaN(a) ? 2 * b - c : a, b, c, Number.isNaN(d) ? 2 * c - b : d, fz);
    }

    /** The same sample bounds for loading curve dependencies and reading their heights. */
    private curveGrid(x0: number, z0: number, x1: number, z1: number): CurveGrid {
        const cellAt = (p: number, size: number, samples: number): number =>
            Math.min(Math.floor(clamp(p / size + 0.5, 0, 1) * (samples - 1)), samples - 2);
        return {
            ix0: cellAt(x0, this.params.sizeX, this.samplesX) - 1,
            iz0: cellAt(z0, this.params.sizeZ, this.samplesZ) - 1,
            ix1: cellAt(x1, this.params.sizeX, this.samplesX) + 2,
            iz1: cellAt(z1, this.params.sizeZ, this.samplesZ) + 2,
        };
    }

    /** Interpolate each source row once at the page columns, then reuse it for the Z curves. */
    private curveRows(x: CurveAxis, z: CurveAxis): Float64Array {
        const count = x.offsets.length;
        const raw = new Float32Array(x.samples.length);
        // Keep full precision between the horizontal and vertical interpolation passes.
        const rows = new Float64Array(count * z.samples.length);
        for (const [j, iz] of z.samples.entries()) {
            for (let i = 0; i < raw.length; i++) raw[i] = this.sampleOf(x.samples[i]!, iz);
            const row = j * count;
            for (let i = 0; i < count; i++) rows[row + i] = curvedSpan(raw, x.offsets[i]!, x.fractions[i]!);
        }
        return rows;
    }

    private curvedRow(x1: number, iz: number, fx: number): number {
        const b = this.sampleOf(x1, iz), c = this.sampleOf(x1 + 1, iz);
        if (Number.isNaN(b) || Number.isNaN(c)) return NaN;
        const a = this.sampleOf(x1 - 1, iz), d = this.sampleOf(x1 + 2, iz);
        return curveBetween(Number.isNaN(a) ? 2 * b - c : a, b, c, Number.isNaN(d) ? 2 * c - b : d, fx);
    }

    normal(x: number, z: number): [number, number, number] | null {
        return this.containsPoint(x, z) ? this.sampleNormalAt(x, z, true) : null;
    }

    private sampleNormalAt(x: number, z: number, loadMissing: boolean): [number, number, number] | null {
        const [x0, z0, x1, z1] = this.bounds;
        x = clamp(x, x0, x1);
        z = clamp(z, z0, z1);
        const ex = this.params.sizeX / (this.samplesX - 1), ez = this.params.sizeZ / (this.samplesZ - 1);
        const left = Math.max(x - ex, x0), right = Math.min(x + ex, x1);
        const back = Math.max(z - ez, z0), front = Math.min(z + ez, z1);
        const l = this.sampleHeightAt(left, z, loadMissing), r = this.sampleHeightAt(right, z, loadMissing);
        const d = this.sampleHeightAt(x, back, loadMissing), u = this.sampleHeightAt(x, front, loadMissing);
        if (l === null || r === null || d === null || u === null) return null;
        const sx = (r - l) / (right - left), sz = (u - d) / (front - back), len = Math.hypot(sx, 1, sz);
        return [-sx / len, 1 / len, -sz / len];
    }

    paint(x: number, z: number, h: number, ny: number): LayerWeights {
        return this.materialPaint(this.rawPaint(x, z, h, ny));
    }

    private materialPaint(raw: LayerWeights): LayerWeights {
        return this.paintLayout?.length ? materialPaintWeights(raw, this.paintLayout) : raw;
    }

    private rawPaint(x: number, z: number, h: number, ny: number): LayerWeights {
        const at = this.locate(x, z), tile = this.tileForSample(at);
        if (tile) tile.used = ++this.clock_;
        const u = x / this.params.sizeX + 0.5, v = z / this.params.sizeZ + 0.5;
        const weights = hasPaint(tile)
            ? splatWeights(tile.splat, tile.splat2, at.lx / (this.doc.tileSamples - 1), at.lz / (this.doc.tileSamples - 1))
            : this.overviewSplat || this.overviewSplat2 ? splatWeights(this.overviewSplat, this.overviewSplat2, u, v) : null;
        return weights && (this.paintLayout?.length || normalizeLegacyPaint(weights)) ? weights : this.proceduralPaint(h, ny);
    }

    /** @internal Storage weights of overview ground used by a filter across a gap in the tile grid. */
    overviewPaintForEdit(u: number, v: number): LayerWeights {
        const a = this.overviewSplat, b = this.overviewSplat2;
        if (a || b) {
            const weights = splatWeights(a, b, u, v);
            if (this.paintLayout?.length || normalizeLegacyPaint(weights)) return weights;
        }
        const { sizeX, sizeZ, height } = this.params;
        const h = sampleHeight(this.overview, u, v) * height;
        const normal = terrainNormal(this.overview, u, v, sizeX, sizeZ, height);
        return this.proceduralPaint(h, normal[1]);
    }

    private proceduralPaint(h: number, ny: number): LayerWeights {
        return initialPaintWeights(this.slopePaint(h, ny), this.paintLayout);
    }

    private slopePaint(h: number, ny: number, out?: ReturnType<typeof paintWeights>): ReturnType<typeof paintWeights> {
        return paintWeights((h - this.minHeight) / Math.max(this.maxHeight, 1e-6), ny, this.params, out);
    }

    region(x0: number, z0: number, spacing: number, count: number, options?: TerrainRegionOptions): TerrainRegionSamples | Promise<TerrainRegionSamples> {
        if (spacing >= this.overviewPageSpacing) return this.fromOverview(x0, z0, spacing, count);
        const far = spacing * (count - 1), x1 = x0 + far, z1 = z0 + far;
        // Detailed pages at different resolutions must agree wherever they share a sample.
        const curve = this.heightFilterRadius === 2 ? this.curveGrid(x0, z0, x1, z1) : null;
        const a = this.locate(x0, z0), b = this.locate(x1, z1);
        const [left, back, right, front] = this.sharedTileRange(a, b);
        const keys = curve ? this.curveTiles(curve, left, back, right, front) : tileKeys(left, back, right, front);
        // Strict reads still require the tiles under the page. Shared edges and outer slopes can use a fallback.
        const primary = !options?.allowOverview ? new Set(tileKeys(a.tx, a.tz, b.tx, b.tz)) : null;
        const required = (key: string): boolean => primary?.has(key) ?? false;
        const missing = keys.filter(k => !this.tiles_.has(k) && this.entries_.has(k) && (required(k) || !this.failedReads_.has(k)));
        for (const k of keys) this.tile(k);
        if (missing.length === 0) return this.fromTiles(x0, z0, spacing, count, curve !== null);
        const release = this.pinTiles(keys);
        const reads = missing.map(k => required(k) ? this.ensure(k) : this.readInBackground(k));
        return Promise.all(reads).then(() => {
            for (const k of keys) this.tile(k);
            return this.fromTiles(x0, z0, spacing, count, curve !== null);
        }).finally(() => {
            release();
            this.trim();
        });
    }

    /** Lets go of tiles, least recently used first, until what is held is within the budget; those in `keep` stay. */
    trim(keep: ReadonlySet<string> = new Set()): void {
        if (this.bytes_ <= this.budget) return;
        const order = [...this.tiles_].filter(([k]) => !keep.has(k) && !this.dirty_.has(k) && !this.pins_.has(k)).sort((a, b) => a[1].used - b[1].used);
        for (const [key, tile] of order) {
            if (this.bytes_ <= this.budget) break;
            this.tiles_.delete(key);
            this.evictedTiles_.set(key, { splat: tile.splat !== null, splat2: tile.splat2 !== null });
            this.near_ = undefined;
            this.bytes_ -= tile.bytes;
            this.evictions_++;
        }
    }

    /** @internal The tile at (tx, tz) if it is in memory. */
    tileAt(tx: number, tz: number): Tile | undefined {
        return this.tile(`${tx}:${tz}`);
    }

    private pinTiles(keys: Iterable<string>): () => void {
        for (const key of keys) this.pins_.set(key, (this.pins_.get(key) ?? 0) + 1);
        return () => {
            for (const key of keys) {
                const n = this.pins_.get(key)! - 1;
                if (n) this.pins_.set(key, n); else this.pins_.delete(key);
            }
        };
    }

    /** @internal Loads and keeps all the tiles an edit needs until the caller releases them. */
    async holdForEdit(keys: Set<string>): Promise<() => void> {
        const release = this.pinTiles(keys);
        try {
            for (const key of keys) if (!await this.ensure(key)) throw new Error('Could not read landscape tile ' + key);
            return release;
        } catch (error) { release(); throw error; }
    }

    get restoringEdits(): boolean { return this.restoration_ !== null; }

    /** @internal Keep history operations in order, even across different edit handles. */
    restoreTiles(keys: Set<string>, apply: () => void): void | Promise<void> {
        const previous = this.restoration_;
        if (!previous && [...keys].every(key => this.tiles_.has(key))) {
            apply();
            return;
        }
        // A failed read leaves the old ground in place. A later undo or redo can try again.
        const task = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
            const release = await this.holdForEdit(keys);
            try { apply(); } finally { release(); }
        });
        this.restoration_ = task;
        const finish = () => {
            if (this.restoration_ === task) this.restoration_ = null;
        };
        void task.then(finish, finish);
        return task;
    }

    async waitForEdits(): Promise<void> {
        while (this.restoration_) await this.restoration_;
    }

    readTile(tx: number, tz: number): Promise<Tile | null> {
        return this.ensure(`${tx}:${tz}`);
    }

    /** @internal Starts a non-blocking read for a synchronous terrain operation. */
    requestTile(tx: number, tz: number): void {
        void this.readInBackground(`${tx}:${tz}`);
    }

    /** @internal Refreshes matching overview and tile images that may already contribute to the terrain. */
    refreshTileImages(matches: (ref: string) => boolean): void {
        const doc = this.doc;
        if (!this.overviewDirty_ && (matches(doc.overview)
            || (doc.overviewSplat && matches(doc.overviewSplat)) || (doc.overviewSplat2 && matches(doc.overviewSplat2)))) {
            this.overviewRefreshPending_ = true;
            if (!this.readingOverview_) void this.refreshOverview();
        }
        const candidates = new Set([...this.failedReads_, ...this.reading_.keys(), ...this.tiles_.keys(), ...this.evictedTiles_.keys()]);
        for (const key of candidates) {
            if (this.dirty_.has(key)) continue;
            const entry = this.entries_.get(key)!;
            if (matches(entry.height) || (entry.splat && matches(entry.splat)) || (entry.splat2 && matches(entry.splat2))) {
                // A pending read may have opened the previous file before the source changed.
                if (this.reading_.has(key)) this.refreshQueued_.add(key);
                // Keep existing pages until the replacement data can be read, even after CPU eviction.
                else void this.readInBackground(key, true);
            }
        }
    }

    private async refreshOverview(): Promise<void> {
        this.readingOverview_ = true;
        try {
            while (this.overviewRefreshPending_) {
                this.overviewRefreshPending_ = false;
                const revision = this.overviewEditRevision_;
                try {
                    const next = await readTileOverview(this.doc, this.read);
                    if (this.overviewRefreshPending_ || revision !== this.overviewEditRevision_) continue;
                    if (!next) continue;
                    this.replaceOverview(next.field);
                    this.overviewSplat = next.splat ?? this.overviewSplat;
                    this.overviewSplat2 = next.splat2 ?? this.overviewSplat2;
                    this.overviewChanged_ = true;
                } catch (error) {
                    log.warn('terrain', `Could not refresh overview ${this.doc.overview}`, error);
                }
            }
        } finally { this.readingOverview_ = false; }
    }

    /** @internal Local bounds of the tiles refreshed since the last terrain update. */
    takeChangedBounds(): [number, number, number, number][] | null {
        const changed = this.changed_;
        this.changed_ = null;
        if (this.overviewChanged_) {
            this.overviewChanged_ = false;
            return [[...this.bounds]];
        }
        if (!changed) return null;
        const [x0, z0] = this.bounds;
        const sx = this.params.sizeX / this.doc.tilesX, sz = this.params.sizeZ / this.doc.tilesZ;
        const padX = this.heightFilterRadius === 2 ? 2 * this.params.sizeX / (this.samplesX - 1) : 0;
        const padZ = this.heightFilterRadius === 2 ? 2 * this.params.sizeZ / (this.samplesZ - 1) : 0;
        return [...changed].map(({ x, z }) => [x0 + x * sx - padX, z0 + z * sz - padZ, x0 + (x + 1) * sx + padX, z0 + (z + 1) * sz + padZ]);
    }

    /** @internal Publish committed heights to resident tiles and to reads that can still return the previous file. */
    applyImportedHeights(tx: number, tz: number, samples: () => Float32Array): void {
        const key = `${tx}:${tz}`, tile = this.tile(key);
        if (tile) {
            if (this.reading_.has(key)) this.preserveDuringRead_.add(key);
            tile.field.data.set(samples());
        }
        else if (this.reading_.has(key)) {
            const side = this.doc.tileSamples;
            this.importedHeights_.set(key, { width: side, height: side, data: samples() });
        }
    }

    /** @internal Whether the document has a tile at (tx, tz). */
    hasTile(tx: number, tz: number): boolean {
        return this.entries_.has(`${tx}:${tz}`);
    }

    /** @internal Whether the document names any detail at the given local point. */
    hasTileAt(x: number, z: number): boolean {
        return this.containsPoint(x, z) && this.entries_.has(this.locate(x, z).key);
    }

    /** @internal The authored tile covering a point, including a neighbour's shared edge. */
    heightTileAt(x: number, z: number): TerrainTileEntry | undefined {
        if (!this.containsPoint(x, z)) return undefined;
        const at = this.locate(x, z);
        const primary = this.entries_.get(at.key);
        if (primary) return primary;
        const n = this.doc.tileSamples - 1;
        const dx = sharedTileOffset(at.lx, n), dz = sharedTileOffset(at.lz, n);
        return (dx ? this.entries_.get(`${at.tx + dx}:${at.tz}`) : undefined)
            ?? (dz ? this.entries_.get(`${at.tx}:${at.tz + dz}`) : undefined)
            ?? (dx && dz ? this.entries_.get(`${at.tx + dx}:${at.tz + dz}`) : undefined);
    }

    /** @internal Authored tiles in a closed rectangle, including its shared edges. */
    *heightTilesOver(x0: number, z0: number, x1: number, z1: number): Iterable<TerrainTileEntry> {
        const [x, z, right, front] = this.sharedTileRange(this.locate(x0, z0), this.locate(x1, z1));
        if ((right - x + 1) * (front - z + 1) > this.entries_.size) {
            for (const tile of this.entries_.values()) {
                if (tile.x >= x && tile.x <= right && tile.z >= z && tile.z <= front) yield tile;
            }
            return;
        }
        for (let tz = z; tz <= front; tz++) for (let tx = x; tx <= right; tx++) {
            const tile = this.entries_.get(`${tx}:${tz}`);
            if (tile) yield tile;
        }
    }

    /** @internal Keeps a changed tile in memory until {@link markSaved}: a tile let go with changes in it would lose them. */
    markDirty(tx: number, tz: number): void {
        const key = `${tx}:${tz}`;
        this.dirty_.add(key);
        if (this.reading_.has(key)) this.preserveDuringRead_.add(key);
    }

    /** @internal The tiles changed since they were read or last saved. */
    dirtyTiles(): string[] {
        return [...this.dirty_].sort();
    }

    /** @internal Resident dirty tiles and their manifest entries, in save order. */
    *residentDirtyTiles(): Iterable<{ tile: Tile; entry: TerrainTileEntry }> {
        for (const key of this.dirtyTiles()) {
            const tile = this.tiles_.get(key), entry = this.entries_.get(key);
            if (tile && entry) yield { tile, entry };
        }
    }

    /** @internal Whether the overview has changed since it was read or last saved. */
    get overviewDirty(): boolean {
        return this.overviewDirty_;
    }

    /** @internal */
    markOverviewDirty(): void {
        this.overviewDirty_ = true;
        this.overviewEditRevision_++;
        this.overviewRefreshPending_ = false;
    }

    /** @internal Publish the overview produced by a committed height import. */
    applyImportedOverview(field: Heightfield): void {
        this.overviewEditRevision_++;
        this.overviewRefreshPending_ = false;
        this.replaceOverview(field);
    }

    private replaceOverview(field: Heightfield): void {
        if (field.width === this.overview_.width && field.height === this.overview_.height) this.overview_.data.set(field.data);
        else this.overview_ = field;
    }

    /** @internal Lets saved tiles go again. */
    markSaved(): void {
        this.dirty_.clear();
        this.overviewDirty_ = false;
        this.documentDirty = false;
        this.trim();
    }

    /** @internal Which weight banks the tile currently uses, including inherited overview paint. */
    tileUsesSecondPaintBank(tile: Tile): boolean {
        return hasPaint(tile) ? tile.splat2 !== null : this.overviewSplat2 !== null;
    }

    /** @internal Gives a tile in memory its splatmaps where it has none, painted as the ground is painted now. */
    ensureTileSplats(tile: Tile, tx: number, tz: number, second: boolean): void {
        this.prepareTileSplats(tile, tx, tz, second).publish?.();
    }

    /** @internal Seed the missing maps without replacing paint inherited from the overview. */
    prepareTileSplats(tile: Tile, tx: number, tz: number, second: boolean): {
        splat: Splat; splat2: Splat | null; publish?: () => void;
    } {
        const needsFirst = !tile.splat, needsSecond = !tile.splat2 && (second || this.tileUsesSecondPaintBank(tile));
        if (!needsFirst && !needsSecond) return { splat: tile.splat!, splat2: tile.splat2 };
        const t = this.doc.tileSamples, n = t - 1;
        const sizeX = this.params.sizeX / this.doc.tilesX, sizeZ = this.params.sizeZ / this.doc.tilesZ;
        const first = needsFirst ? new Uint8Array(t * t * 4) : null;
        const extra = needsSecond ? new Uint8Array(t * t * 4) : null;
        // Read both banks before publishing either. Publishing the first map switches this tile off overview paint.
        for (let j = 0; j < t; j++) for (let i = 0; i < t; i++) {
            const x = ((tx * n + i) / (this.samplesX - 1) - 0.5) * this.params.sizeX, z = ((tz * n + j) / (this.samplesZ - 1) - 0.5) * this.params.sizeZ;
            const h = this.params.height * tile.field.data[j * t + i]!;
            // A stroke has the tile it paints. Use its own slope where a neighbor is still streaming.
            const normal = this.sampleNormalAt(x, z, false) ?? terrainNormal(tile.field, i / n, j / n, sizeX, sizeZ, this.params.height);
            const w = this.rawPaint(x, z, h, normal[1]);
            const at = (j * t + i) * 4;
            if (first) writeWeightBytes(first, at, w);
            if (extra) writeWeightBytes(extra, at, w, 4);
        }
        const splat = first ? { width: t, height: t, pixels: first } : tile.splat!;
        const splat2 = extra ? { width: t, height: t, pixels: extra } : tile.splat2;
        return { splat, splat2, publish: () => {
            const bytes = (tile.splat ? 0 : splat.pixels.byteLength) + (tile.splat2 ? 0 : splat2?.pixels.byteLength ?? 0);
            tile.splat = splat;
            tile.splat2 = splat2;
            tile.bytes += bytes;
            this.bytes_ += bytes;
        } };
    }

    /** @internal The overview's splatmaps, made at the overview's size where it has none. */
    overviewSplats(make: boolean, second: boolean): { a: Splat | null; b: Splat | null } {
        const w = this.overview.width, h = this.overview.height;
        if (make && !this.overviewSplat) {
            const pixels = new Uint8Array(w * h * 4);
            // An authored second bank already determines the overview's paint. Leave the new bank empty until the stroke reaches it.
            if (!this.overviewSplat2) {
                const d = this.overview.data;
                const ex = this.params.sizeX / Math.max(w - 1, 1), ez = this.params.sizeZ / Math.max(h - 1, 1);
                const height = this.params.height;
                for (let j = 0; j < h; j++) {
                    const back = Math.max(j - 1, 0), front = Math.min(j + 1, h - 1);
                    const spanZ = Math.max(front - back, 1) * ez;
                    for (let i = 0; i < w; i++) {
                        const left = Math.max(i - 1, 0), right = Math.min(i + 1, w - 1);
                        const sx = (d[j * w + right]! - d[j * w + left]!) * height / (Math.max(right - left, 1) * ex);
                        const sz = (d[front * w + i]! - d[back * w + i]!) * height / spanZ;
                        const weights = initialPaintWeights(paintWeights(d[j * w + i]!, 1 / Math.hypot(sx, 1, sz), this.params), this.paintLayout);
                        writeWeightBytes(pixels, (j * w + i) * 4, weights);
                    }
                }
            }
            this.overviewSplat = { width: w, height: h, pixels };
        }
        if (make && second && !this.overviewSplat2) this.overviewSplat2 = { width: w, height: h, pixels: new Uint8Array(w * h * 4) };
        return { a: this.overviewSplat, b: this.overviewSplat2 };
    }

    private tile(key: string): Tile | undefined {
        const t = this.tiles_.get(key);
        if (t) t.used = ++this.clock_;
        return t;
    }

    private readInBackground(key: string, retry = false): Promise<Tile | null> {
        if (!retry && this.failedReads_.has(key)) return Promise.resolve(null);
        return this.ensure(key, retry).catch((error) => {
            if (!this.failedReads_.has(key)) {
                this.failedReads_.add(key);
                log.warn('terrain', `Could not stream tile ${key} (${this.entries_.get(key)?.height})`, error);
            }
            return null;
        });
    }

    private ensure(key: string, refresh = false): Promise<Tile | null> {
        const have = this.tiles_.get(key);
        if (have && !refresh) return Promise.resolve(have);
        const reading = this.reading_.get(key);
        if (reading) return reading;
        const entry = this.entries_.get(key);
        if (!entry) return Promise.resolve(null);
        const release = have && this.pinTiles([key]);
        const job = (async (): Promise<Tile | null> => {
            let next: Tile;
            for (;;) {
                try {
                    next = await this.decodeTile(key, entry, have);
                } catch (error) {
                    if (have && this.preserveDuringRead_.has(key)) return have;
                    if (!this.refreshQueued_.delete(key)) throw error;
                    refresh = true;
                    continue;
                }
                if (have && this.preserveDuringRead_.has(key)) return have;
                if (!this.refreshQueued_.delete(key)) break;
                refresh = true;
            }
            const imported = this.importedHeights_.get(key);
            if (imported && imported !== next.field) {
                next.bytes += imported.data.byteLength - next.field.data.byteLength;
                next.field = imported;
            }
            this.bytes_ += next.bytes - (have?.bytes ?? 0);
            const tile = have ? Object.assign(have, next) : next;
            tile.used = ++this.clock_;
            this.tiles_.set(key, tile);
            this.evictedTiles_.delete(key);
            this.near_ = undefined;
            if (this.failedReads_.delete(key) || refresh) (this.changed_ ??= new Set()).add(entry);
            this.reads_++;
            this.trim(new Set([key]));
            return tile;
        })().finally(() => {
            release?.();
            this.reading_.delete(key);
            this.importedHeights_.delete(key);
            const queued = this.refreshQueued_.delete(key);
            const preserved = this.preserveDuringRead_.delete(key);
            if (queued && !preserved && !this.dirty_.has(key)) void this.readInBackground(key, true);
        });
        this.reading_.set(key, job);
        return job;
    }

    private async decodeTile(key: string, entry: TerrainTileEntry, previous?: Tile): Promise<Tile> {
        const [h, a, b] = await Promise.all([this.read(entry.height), entry.splat ? this.read(entry.splat) : null, entry.splat2 ? this.read(entry.splat2) : null]);
        let field = this.importedHeights_.get(key);
        if (!field) {
            if (!h) throw new Error(`the heights of terrain tile ${key} (${entry.height}) could not be read`);
            const sizeError = terrainTileSizeError(key, entry.height, this.doc.tileSamples, h);
            if (sizeError) throw new Error(sizeError);
            field = heightfieldFromPixels(h.width, h.height, h.pixels, this.doc.format, h.wide);
        }
        // An unavailable paint image can be transient during a write. Keep the last paint until its new pixels are ready.
        const splat = asSplat(a) ?? previous?.splat ?? null;
        const splat2 = asSplat(b) ?? previous?.splat2 ?? null;
        const evicted = this.evictedTiles_.get(key);
        const missing = evicted?.splat && !splat ? entry.splat : evicted?.splat2 && !splat2 ? entry.splat2 : undefined;
        if (missing) throw new Error(`the paint of terrain tile ${key} (${missing}) could not be read`);
        return { field, splat, splat2, used: 0, bytes: field.data.byteLength + (splat?.pixels.byteLength ?? 0) + (splat2?.pixels.byteLength ?? 0) };
    }

    /** Whether this local position belongs to a currently loaded terrain tile. */
    residentAt(x: number, z: number): boolean {
        return this.containsPoint(x, z) && this.tiles_.has(this.locate(x, z).key);
    }

    /** The tile and local sample coordinates, clamped to the edge for a render page's padding. */
    private locate(x: number, z: number): TileSample {
        const n = this.doc.tileSamples - 1;
        const gx = clamp(x / this.params.sizeX + 0.5, 0, 1) * (this.samplesX - 1), gz = clamp(z / this.params.sizeZ + 0.5, 0, 1) * (this.samplesZ - 1);
        const tx = Math.min(Math.floor(gx / n), this.doc.tilesX - 1), tz = Math.min(Math.floor(gz / n), this.doc.tilesZ - 1);
        return { key: `${tx}:${tz}`, tx, tz, lx: gx - tx * n, lz: gz - tz * n };
    }

    /** Resolve a resident sample, moving its local coordinates if the shared edge comes from a neighbour. */
    private tileForSample(at: TileSample, loadMissing = false): Tile | undefined {
        const primary = this.tiles_.get(at.key);
        if (primary) return primary;
        if (loadMissing) void this.readInBackground(at.key);

        const n = this.doc.tileSamples - 1;
        const dx = sharedTileOffset(at.lx, n), dz = sharedTileOffset(at.lz, n);
        let x = dx, z = 0;
        let tile = dx ? this.tiles_.get(`${at.tx + dx}:${at.tz}`) : undefined;
        if (!tile && dz) {
            x = 0; z = dz;
            tile = this.tiles_.get(`${at.tx}:${at.tz + dz}`);
        }
        if (!tile && dx && dz) {
            x = dx; z = dz;
            tile = this.tiles_.get(`${at.tx + dx}:${at.tz + dz}`);
        }
        if (tile) {
            if (x) at.lx = x < 0 ? n : 0;
            if (z) at.lz = z < 0 ? n : 0;
        }
        return tile;
    }

    /** A closed rectangle includes the tiles that can supply a sample from across a shared edge. */
    private sharedTileRange(a: TileSample, b: TileSample): [left: number, back: number, right: number, front: number] {
        const n = this.doc.tileSamples - 1;
        return [
            Math.max(0, a.tx + Math.min(sharedTileOffset(a.lx, n), 0)),
            Math.max(0, a.tz + Math.min(sharedTileOffset(a.lz, n), 0)),
            Math.min(this.doc.tilesX - 1, b.tx + Math.max(sharedTileOffset(b.lx, n), 0)),
            Math.min(this.doc.tilesZ - 1, b.tz + Math.max(sharedTileOffset(b.lz, n), 0)),
        ];
    }

    private curveTiles({ ix0, iz0, ix1, iz1 }: CurveGrid, left: number, back: number, right: number, front: number): string[] {
        const n = this.doc.tileSamples - 1;
        const tileAtSample = (sample: number, tiles: number): number => clamp(Math.floor(sample / n), 0, tiles - 1);
        // At the first sample of a tile the previous tile also holds its height.
        return tileKeys(Math.min(left, tileAtSample(ix0 - 1, this.doc.tilesX)), Math.min(back, tileAtSample(iz0 - 1, this.doc.tilesZ)),
            Math.max(right, tileAtSample(ix1, this.doc.tilesX)), Math.max(front, tileAtSample(iz1, this.doc.tilesZ)));
    }

    private fromOverview(x0: number, z0: number, spacing: number, count: number): TerrainRegionSamples {
        const heights = new Float32Array(count * count);
        const a = this.overviewSplat, b = this.overviewSplat2;
        const p1 = a || b ? new Float32Array(count * count * 4) : undefined;
        const p2 = b ? new Float32Array(count * count * 4) : undefined;
        for (let j = 0; j < count; j++) for (let i = 0; i < count; i++) {
            const k = j * count + i;
            const u = clamp((x0 + i * spacing) / this.params.sizeX + 0.5, 0, 1), v = clamp((z0 + j * spacing) / this.params.sizeZ + 0.5, 0, 1);
            heights[k] = this.params.height * bilinear(this.overview.data, this.overview.width, u * (this.overview.width - 1), v * (this.overview.height - 1));
            if (a && b) sampleSplatPair(p1!, k * 4, a, p2!, k * 4, b, u, v);
            else if (a) sampleSplat(p1!, k * 4, a, u, v);
            else if (b) sampleSplat(p2!, k * 4, b, u, v);
        }
        return this.materialRegion(heights, p1, p2);
    }

    private materialRegion(heights: Float32Array, paint?: Float32Array, paint2?: Float32Array, paintMask?: Uint8Array): TerrainRegionSamples {
        const layout = this.paintLayout;
        if (paint && layout?.length) {
            const raw = Array<number>(8), weights = Array<number>(8);
            if (layout.some(t => t.materialIndex >= 4)) paint2 ??= new Float32Array(paint.length);
            for (let at = 0; at < paint.length; at += 4) {
                if (paintMask && !paintMask[at / 4]) continue;
                for (let c = 0; c < 4; c++) { raw[c] = paint[at + c]!; raw[c + 4] = paint2?.[at + c] ?? 0; }
                writeMaterialPaintWeights(raw, layout, weights);
                for (let c = 0; c < 4; c++) { paint[at + c] = weights[c]!; if (paint2) paint2[at + c] = weights[c + 4]!; }
            }
        } else if (paint) {
            for (let at = 0, sample = 0; at < paint.length; at += 4, sample++) {
                if (paintMask && !paintMask[sample]) continue;
                if (!normalizeLegacyPaintBanks(paint, paint2, at)) {
                    paintMask ??= new Uint8Array(heights.length).fill(1);
                    paintMask[sample] = 0;
                }
            }
        }
        if (paint && !paintMask) return { heights, paint, paint2 };
        // An overview's unpainted samples must stay procedural even when detailed paint has loaded under them.
        const base: ReturnType<typeof paintWeights> = [0, 0, 0, 0];
        let raw: number[] | undefined, mapped: number[] | undefined;
        return {
            heights, paint, paint2, paintMask,
            paintFallback: (_x, _z, h, ny) => this.materialPaint(this.proceduralPaint(h, ny)),
            paintFallbackShared: (_x, _z, h, ny) => {
                const weights = this.slopePaint(h, ny, base), layout = this.paintLayout;
                if (!layout?.length) return weights;
                writeInitialPaintWeights(weights, layout, raw ??= Array<number>(8));
                writeMaterialPaintWeights(raw, layout, mapped ??= Array<number>(8));
                return mapped;
            },
        };
    }

    /** The tile (tx, tz) if it is in memory, remembered for the next sample: nearly always the same tile. */
    private residentTile(tx: number, tz: number): Tile | undefined {
        if (this.near_ && tx === this.nearX_ && tz === this.nearZ_) return this.near_;
        const tile = this.tiles_.get(`${tx}:${tz}`);
        if (tile) { this.near_ = tile; this.nearX_ = tx; this.nearZ_ = tz; }
        return tile;
    }

    private fromTiles(x0: number, z0: number, spacing: number, count: number, smooth: boolean): TerrainRegionSamples {
        const heights = new Float32Array(count * count);
        let p1: Float32Array | undefined, p2: Float32Array | undefined;
        let paintMask: Uint8Array | undefined;
        let paintTile: Tile | undefined, useTilePaint = false;
        let splat = this.overviewSplat, splat2 = this.overviewSplat2;
        const n = this.doc.tileSamples - 1;
        const columns = new Float64Array(count), rows = new Float64Array(count);
        for (let i = 0; i < count; i++) {
            columns[i] = clamp((x0 + i * spacing) / this.params.sizeX + 0.5, 0, 1);
            rows[i] = clamp((z0 + i * spacing) / this.params.sizeZ + 0.5, 0, 1);
        }
        const acrossX = this.samplesX - 1, acrossZ = this.samplesZ - 1, lastX = this.doc.tilesX - 1, lastZ = this.doc.tilesZ - 1;
        const curveZ = smooth ? curveAxis(rows, acrossZ) : null;
        const curves = curveZ ? this.curveRows(curveAxis(columns, acrossX), curveZ) : null;
        // Where a sample lies is worked out here as `locate` does it, without its key: 4489 samples a page asked a map by a string each.
        const at: TileSample = { key: '', tx: 0, tz: 0, lx: 0, lz: 0 };
        for (let j = 0; j < count; j++) {
            const v = rows[j]!, gz = v * acrossZ;
            const tz = Math.min(Math.floor(gz / n), lastZ), lz = gz - tz * n;
            const row = (curveZ?.offsets[j] ?? 0) * count, fz = curveZ?.fractions[j] ?? 0;
            for (let i = 0; i < count; i++) {
                const k = j * count + i, u = columns[i]!, gx = u * acrossX;
                at.tx = Math.min(Math.floor(gx / n), lastX); at.tz = tz;
                at.lx = gx - at.tx * n; at.lz = lz;
                let resident = this.residentTile(at.tx, at.tz);
                if (!resident) {
                    at.key = `${at.tx}:${at.tz}`;
                    resident = this.tileForSample(at);
                }
                const tile = resident;
                const curved = tile && curves ? curveFromRows(curves, count, row + i, fz) : null;
                heights[k] = tile ? this.params.height * (curved ?? bilinear(tile.field.data, tile.field.width, at.lx, at.lz))
                    : this.params.height * bilinear(this.overview.data, this.overview.width, u * (this.overview.width - 1), v * (this.overview.height - 1));
                if (tile !== paintTile) {
                    paintTile = tile;
                    const own = hasPaint(tile);
                    useTilePaint = own;
                    splat = own ? tile.splat : this.overviewSplat;
                    splat2 = own ? tile.splat2 : this.overviewSplat2;
                }
                if (!splat && !splat2) {
                    // If the page already sampled an authored map, its earlier samples are valid until the first gap.
                    if (p1 && !paintMask) paintMask = new Uint8Array(heights.length).fill(1, 0, k);
                    continue;
                }
                if (!p1) {
                    p1 = new Float32Array(heights.length * 4);
                    // A first painted sample after the start leaves the preceding samples procedural.
                    if (k > 0) paintMask = new Uint8Array(heights.length);
                }
                if (paintMask) paintMask[k] = 1;
                const su = useTilePaint ? at.lx / n : u, sv = useTilePaint ? at.lz / n : v;
                if (splat2) {
                    p2 ??= new Float32Array(p1.length);
                    if (splat) sampleSplatPair(p1, k * 4, splat, p2, k * 4, splat2, su, sv);
                    else sampleSplat(p2, k * 4, splat2, su, sv);
                } else if (splat) sampleSplat(p1, k * 4, splat, su, sv);
            }
        }
        return this.materialRegion(heights, p1, p2, paintMask);
    }
}

const clamp = (v: number, a: number, b: number): number => Math.min(Math.max(v, a), b);

interface CurveGrid { ix0: number; iz0: number; ix1: number; iz1: number }

function tileKeys(x0: number, z0: number, x1: number, z1: number): string[] {
    const keys: string[] = [];
    for (let tz = z0; tz <= z1; tz++) for (let tx = x0; tx <= x1; tx++) keys.push(`${tx}:${tz}`);
    return keys;
}

interface CurveAxis {
    samples: number[];
    offsets: Int32Array;
    fractions: Float64Array;
}

/** Pack just the four-sample spans the page reads. Coarse pages skip the samples between spans. */
function curveAxis(positions: Float64Array, steps: number): CurveAxis {
    const samples: number[] = [];
    const offsets = new Int32Array(positions.length), fractions = new Float64Array(positions.length);
    let end = -Infinity;
    for (let i = 0; i < positions.length; i++) {
        const at = positions[i]! * steps;
        const cell = Math.min(Math.floor(at), steps - 1);
        for (let sample = Math.max(cell - 1, end + 1); sample <= cell + 2; sample++) samples.push(sample);
        end = cell + 2;
        offsets[i] = samples.length - 3;
        fractions[i] = at - cell;
    }
    return { samples, offsets, fractions };
}

function curveFromRows(rows: Float64Array, width: number, at: number, fz: number): number | null {
    const b = rows[at]!, c = rows[at + width]!;
    if (Number.isNaN(b) || Number.isNaN(c)) return null;
    const a = rows[at - width]!, d = rows[at + 2 * width]!;
    return curveBetween(Number.isNaN(a) ? 2 * b - c : a, b, c, Number.isNaN(d) ? 2 * c - b : d, fz);
}

/** The curve between samples `at` and `at + 1` of a row, a share `fx` along, with the one before and the one after where they are known. */
function curvedSpan(data: Float32Array, at: number, fx: number): number {
    const b = data[at]!, c = data[at + 1]!;
    if (Number.isNaN(b) || Number.isNaN(c)) return NaN;
    const a = data[at - 1]!, d = data[at + 2]!;
    return curveBetween(Number.isNaN(a) ? 2 * b - c : a, b, c, Number.isNaN(d) ? 2 * c - b : d, fx);
}

function sharedTileOffset(at: number, steps: number): number {
    // Round-off can put a coordinate a fraction of a sample on either side of the seam.
    const epsilon = 1e-9;
    return at <= epsilon ? -1 : at >= steps - epsilon ? 1 : 0;
}

function bilinear(data: Float32Array, width: number, fx: number, fz: number): number {
    const height = data.length / width;
    const i = clamp(Math.floor(fx), 0, width - 2), j = clamp(Math.floor(fz), 0, height - 2);
    const u = fx - i, v = fz - j;
    const a = data[j * width + i]!, b = data[j * width + i + 1]!, c = data[(j + 1) * width + i]!, d = data[(j + 1) * width + i + 1]!;
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function splatWeights(a: Splat | null, b: Splat | null, u: number, v: number): number[] {
    const out = new Float32Array(b ? 8 : 4);
    sampleSplatBanks(out, a, b, u, v);
    return [...out];
}
