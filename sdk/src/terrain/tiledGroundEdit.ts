// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tiledGroundEdit.ts
 * @brief   Brushes on ground kept as tiles: a dab changes the tiles in memory under it and the overview with them, and a changed tile stays
 *          in memory until it is saved.
 *
 * @details A dab is run on a window of the area's samples copied out of the tiles it covers (one sample wider, for smoothing), with the
 *          same brushes as an area of one heightfield (sculpt.ts), and written back to every tile that holds each changed sample, so a
 *          seam two tiles share stays one height. Where a tile under the brush is not in memory yet, it is read and that dab is skipped,
 *          as only loaded ground can be edited.
 */
import { encodeHeightmap, paintSplat, reach, sculptField, SculptMode, unionDirty, validPaintDab, type Brush, type BrushProfile, type Dirty } from './sculpt';
import { BeforeTiles, clearChannel, groundGridBounds, usedChannels, put, type Piece } from './groundEdit';
import type { ModifiedSource, Splat } from './source';
import { paintKernel, touchesPaintSelection, type TerrainPaintSettings } from './weightBrush';
import { sampleSplat } from './paint';
import { writeWeightBytes } from './paintLayers';
import { filteredSamples, gridFootprint, gridFraction, projectPaintChange } from './paintProjection';
import { HeightmapFormat, heightfieldFromPixels, sampleHeight, type Heightfield } from './heightfield';
import type { Tile, TiledSource, TerrainTilesDocument } from './tiles';
import type { GroundHost } from './groundEdit';

/** What one stroke changed in one array of a tiled ground. */
interface Arrays { heights: Piece<Float32Array> | null; splat: Piece<Uint8Array> | null; splat2: Piece<Uint8Array> | null }
type PaintBank = 'splat' | 'splat2';
type PreparedTilePaint = ReturnType<TiledSource['prepareTileSplats']>;

/** What one stroke on a tiled ground changed: in each tile it reached, and in the overview. @experimental */
export interface TiledGroundPatch { tiles: Map<string, Arrays>; overview: Arrays; bounds: [number, number, number, number] }

interface Kept {
    heights: BeforeTiles<Float32Array> | null;
    splat: BeforeTiles<Uint8Array> | null;
    splat2: BeforeTiles<Uint8Array> | null;
    h: Dirty | null;
    s: Dirty | null;
    s2: Dirty | null;
}

/** An image a save writes, with where it goes. @experimental */
export interface TiledGroundImage {
    path: string;
    width: number;
    height: number;
    pixels: Uint8Array;
    /** The destination's heightmap format. Height pixels are packed as RedGreen16 here, and splatmaps have no format. */
    heightFormat?: number;
}

function heightImage(path: string, field: Heightfield, heightFormat: number): TiledGroundImage {
    return { path, width: field.width, height: field.height, pixels: encodeHeightmap(field), heightFormat };
}

const kept = (): Kept => ({ heights: null, splat: null, splat2: null, h: null, s: null, s2: null });

/** One tiled ground, open to brushes. @experimental */
export class TiledGroundEdit {
    readonly tiled = true;
    private open_: { tiles: Map<string, Kept>; overview: Kept; bounds: [number, number, number, number] | null } | null = null;

    /** @internal */
    constructor(private readonly host: GroundHost, private readonly source: TiledSource, private readonly modified: ModifiedSource,
                private readonly sizeX: number, private readonly sizeZ: number) {}

    /** Active material layers and their stable weightmap slots, when the terrain has layer info. */
    get paintTargets() { return this.source.paintLayout; }
    get minHeight(): number { return this.source.minHeight; }
    get maxHeight(): number { return this.source.maxHeight; }
    get area(): { sizeX: number; sizeZ: number } { return { sizeX: this.sizeX, sizeZ: this.sizeZ }; }
    get origin(): { x: number; z: number } { return { x: this.modified.origin.x, z: this.modified.origin.z }; }
    get samplesX(): number { return this.source.samplesX; }
    get samplesZ(): number { return this.source.samplesZ; }
    /** Tiles changed and not saved yet. */
    get unsaved(): string[] { return this.source.dirtyTiles(); }
    get restoringEdits(): boolean { return this.source.restoringEdits; }
    waitForEdits(): Promise<void> { return this.source.waitForEdits(); }

    heightAt(x: number, z: number): number | null {
        return this.source.height(x - this.modified.origin.x, z - this.modified.origin.z);
    }

    /** Whether two handles still address the same loaded ground. */
    sameSource(other: TiledGroundEdit): boolean { return this.source === other.source; }

    /** Keep all tiles reached by a compound stroke resident until the returned release function is called. */
    async prepareBrushes(brushes: readonly Brush[]): Promise<() => void> {
        await this.waitForEdits();
        const s = this.source, n = s.doc.tileSamples - 1, keys = new Set<string>();
        for (const brush of brushes) {
            const span = reach(s.samplesX, s.samplesZ, this.sizeX, this.sizeZ,
                { ...brush, x: brush.x - this.origin.x, z: brush.z - this.origin.z });
            if (!span) continue;
            const left = Math.max(0, Math.floor((span.i0 - 1) / n)), back = Math.max(0, Math.floor((span.j0 - 1) / n));
            const right = Math.min(s.doc.tilesX - 1, Math.floor((span.i1 + 1) / n)), front = Math.min(s.doc.tilesZ - 1, Math.floor((span.j1 + 1) / n));
            for (let z = back; z <= front; z++) for (let x = left; x <= right; x++) if (s.hasTile(x, z)) keys.add(x + ':' + z);
        }
        return s.holdForEdit(keys);
    }

    begin(): void {
        if (!this.open_) this.open_ = { tiles: new Map(), overview: kept(), bounds: null };
    }

    sculpt(mode: number, x: number, z: number, radius: number, falloff: number, amount: number, target?: number, profile?: BrushProfile): void {
        const span = this.span;
        this.dab({ ...profile, x, z, radius, falloff }, 'height', (win, sx, sz, brush) => {
            const filter = mode === SculptMode.Smooth || mode === SculptMode.Clay;
            const data = this.readWindow(win, (t) => t.field.data, 1, undefined, filter
                ? (out, at, u, v) => { out[at] = sampleHeight(this.source.overview, u, v); }
                : undefined);
            const field: Heightfield = { width: win.w, height: win.h, data };
            const hit = sculptField(field, sx, sz, { mode, brush, amount: mode <= SculptMode.Lower || mode === SculptMode.Clay ? amount / span : amount,
                target: target === undefined ? undefined : (target - this.minHeight) / span });
            if (hit) this.writeWindow(win, hit, field.data, 1, 'heights');
            return hit;
        });
    }

    paint(layer: number, x: number, z: number, radius: number, falloff: number, strength: number, erase = false, profile?: BrushProfile, settings?: TerrainPaintSettings): void {
        if (!validPaintDab(layer, strength)) return;
        const world = { ...profile, x, z, radius, falloff };
        if (!touchesPaintSelection(world, this.sizeX, this.sizeZ, settings)) return;
        this.dab(world, 'paint', (win, sx, sz, brush) => {
            const second = layer > 3 || (settings?.weighted ?? 0) > 15 || win.tiles.some(({ tile }) => this.source.tileUsesSecondPaintBank(tile));
            const maps = new Map(win.tiles.map(({ tile, tx, tz }) => [tile, this.source.prepareTileSplats(tile, tx, tz, second)]));
            const read = (bank: PaintBank): Splat => {
                const splat = (tile: Tile) => maps.get(tile)![bank]!;
                return { width: win.w, height: win.h,
                    pixels: this.readWindow(win, tile => splat(tile).pixels, 4, splat, settings?.tool === 'smooth'
                        ? (out, at, u, v) => writeWeightBytes(out, at, this.source.overviewPaintForEdit(u, v), bank === 'splat' ? 0 : 4)
                        : undefined),
                };
            };
            const a = read('splat'), b = second ? read('splat2') : null;
            const side = this.source.doc.tileSamples;
            const beforeA = win.tiles.some(({ tile }) => !onTileGrid(maps.get(tile)!.splat, side)) ? a.pixels.slice() : undefined;
            const beforeB = b && win.tiles.some(({ tile }) => !onTileGrid(maps.get(tile)!.splat2!, side)) ? b.pixels.slice() : undefined;
            const hit = paintSplat(a, b, sx, sz, { layer, brush, strength, erase, settings, worldCenter: { x, z } });
            if (!hit) return null;
            const primary = this.writeWindow(win, hit, a.pixels, 4, 'splat', beforeA, maps);
            const extra = b ? this.writeWindow(win, hit, b.pixels, 4, 'splat2', beforeB, maps) : null;
            return unionDirty(primary, extra);
        }, paintKernel(settings));
    }

    usedPaintSlots(): number {
        const { a, b } = this.source.overviewSplats(false, false);
        let mask = usedChannels(a) | (usedChannels(b) << 4);
        for (const e of this.source.doc.tiles) {
            const t = this.source.tileAt(e.x, e.z);
            // An unloaded authored image may hold any of its four channels. Keep it until it can be inspected.
            mask |= t ? usedChannels(t.splat) | (usedChannels(t.splat2) << 4) : (e.splat ? 15 : 0) | (e.splat2 ? 240 : 0);
            if (mask === 255) break;
        }
        return mask;
    }

    /** Read just tiles with the relevant weight image, then clear their channel in one synchronous edit. */
    async clearPaintLayer(slot: number, current: () => boolean = () => true): Promise<TiledGroundPatch | null> {
        if (!Number.isInteger(slot) || slot < 0 || slot > 7) return null;
        await this.waitForEdits();
        const s = this.source, field = slot < 4 ? 'splat' : 'splat2';
        const entries = s.doc.tiles.filter(e => e[field] || s.tileAt(e.x, e.z)?.[field]);
        const release = await s.holdForEdit(new Set(entries.map(e => e.x + ':' + e.z)));
        try {
            if (!current()) return null;
            const tiles = new Map<string, Arrays>();
            const clear = (image: Splat | null): Arrays => ({
                heights: null, splat: field === 'splat' ? clearChannel(image, slot % 4) : null,
                splat2: field === 'splat2' ? clearChannel(image, slot % 4) : null,
            });
            for (const e of entries) {
                const part = clear(s.tileAt(e.x, e.z)?.[field] ?? null);
                if (part[field]) tiles.set(e.x + ':' + e.z, part);
            }
            const { a, b } = s.overviewSplats(false, false), overview = clear(slot < 4 ? a : b);
            if (!tiles.size && !overview[field]) return null;
            const bounds: TiledGroundPatch['bounds'] = [-this.sizeX / 2, -this.sizeZ / 2, this.sizeX / 2, this.sizeZ / 2];
            const patch = { tiles, overview, bounds };
            await this.apply(patch, 'after');
            return patch;
        } finally { release(); }
    }

    end(): TiledGroundPatch | null {
        const o = this.open_;
        this.open_ = null;
        if (!o || !o.bounds) return null;
        const tiles = new Map<string, Arrays>();
        for (const [key, k] of o.tiles) {
            const [tx, tz] = key.split(':').map(Number) as [number, number];
            const tile = this.source.tileAt(tx, tz);
            if (tile) tiles.set(key, finish(k, tile.field.data, tile.splat?.pixels, tile.splat2?.pixels));
        }
        const { a, b } = this.source.overviewSplats(false, false);
        return { tiles, overview: finish(o.overview, this.source.overview.data, a?.pixels, b?.pixels), bounds: o.bounds };
    }

    /** Lays a patch back at once, loading any evicted tiles before changing the detail and overview together. */
    apply(patch: TiledGroundPatch, side: 'before' | 'after'): void | Promise<void> {
        const source = this.source;
        return source.restoreTiles(new Set(patch.tiles.keys()), () => {
            const tiles = [...patch.tiles].map(([key, arrays]) => {
                const [tx, tz] = key.split(':').map(Number) as [number, number];
                const tile = source.tileAt(tx, tz)!;
                checkRestoreGrid(arrays.heights, tile.field);
                checkRestoreGrid(arrays.splat, tile.splat);
                checkRestoreGrid(arrays.splat2, tile.splat2);
                return { tx, tz, tile, arrays };
            });
            const { a, b } = source.overviewSplats(!!patch.overview.splat, !!patch.overview.splat2);
            checkRestoreGrid(patch.overview.heights, source.overview);
            checkRestoreGrid(patch.overview.splat, a);
            checkRestoreGrid(patch.overview.splat2, b);
            for (const { tx, tz, tile, arrays } of tiles) {
                if (arrays.heights) put(tile.field.data, arrays.heights, side, 1);
                if (arrays.splat && tile.splat) put(tile.splat.pixels, arrays.splat, side, 4);
                if (arrays.splat2 && tile.splat2) put(tile.splat2.pixels, arrays.splat2, side, 4);
                source.markDirty(tx, tz);
            }
            if (patch.overview.heights) put(source.overview.data, patch.overview.heights, side, 1);
            if (patch.overview.splat && a) put(a.pixels, patch.overview.splat, side, 4);
            if (patch.overview.splat2 && b) put(b.pixels, patch.overview.splat2, side, 4);
            source.markOverviewDirty();
            this.host.remake(this.world(patch.bounds));
        });
    }

    /**
     * What a save writes: every changed tile's images, and the overview's, at the paths the document names. A splatmap the document did not
     * name before is given a path beside its tile's heights, and `document` is then the document to write as well (null when unchanged).
     * An authoring host can resolve height references to file paths when naming these new images.
     */
    saveImages(resolveHeightPath: (ref: string) => string = ref => ref): { images: TiledGroundImage[]; document: TerrainTilesDocument | null } {
        if (this.restoringEdits) throw new Error('Terrain is restoring a stroke. Wait for the edited tiles before saving.');
        const doc = this.source.doc, images: TiledGroundImage[] = [];
        const beside = (ref: string, suffix: string): string => {
            const path = resolveHeightPath(ref).replace(/(\.[^./]+)?$/, `${suffix}.png`);
            this.source.documentDirty = true;
            return path;
        };
        for (const { tile, entry } of this.source.residentDirtyTiles()) {
            images.push(heightImage(entry.height, tile.field, doc.format));
            if (tile.splat) {
                if (!entry.splat) entry.splat = beside(entry.height, '_splat');
                images.push({ path: entry.splat, ...tile.splat });
            }
            if (tile.splat2) {
                if (!entry.splat2) entry.splat2 = beside(entry.height, '_splat2');
                images.push({ path: entry.splat2, ...tile.splat2 });
            }
        }
        if (this.source.overviewDirty) {
            images.push(heightImage(doc.overview, this.source.overview, doc.format));
            const { a, b } = this.source.overviewSplats(false, false);
            if (a) {
                if (!doc.overviewSplat) doc.overviewSplat = beside(doc.overview, '_splat');
                images.push({ path: doc.overviewSplat, ...a });
            }
            if (b) {
                if (!doc.overviewSplat2) doc.overviewSplat2 = beside(doc.overview, '_splat2');
                images.push({ path: doc.overviewSplat2, ...b });
            }
        }
        return { images, document: this.source.documentDirty ? doc : null };
    }

    /**
     * The whole area as one heightmap image, the size {@link importImage} takes. `all` requires every tile in the grid and reads
     * each in turn. `loaded` uses the overview for the rest and returns null when no tile is in memory.
     */
    async exportImage(mode: 'all' | 'loaded'): Promise<{ width: number; height: number; pixels: Uint8Array } | null> {
        const s = this.source, n = s.doc.tileSamples - 1, t = n + 1;
        const expected = s.doc.tilesX * s.doc.tilesZ;
        if (mode === 'all' && s.doc.tiles.length !== expected) {
            throw new Error(`Terrain document lists ${s.doc.tiles.length} of ${expected} tiles. Full export requires every tile.`);
        }
        const chosen = s.doc.tiles.filter((e) => mode === 'all' || s.tileAt(e.x, e.z));
        if (chosen.length === 0) return null;
        const field: Heightfield = { width: s.samplesX, height: s.samplesZ, data: new Float32Array(s.samplesX * s.samplesZ) };
        if (mode === 'loaded') {
            const ov = s.overview;
            for (let j = 0; j < field.height; j++) for (let i = 0; i < field.width; i++) {
                const u = i / (s.samplesX - 1) * (ov.width - 1), v = j / (s.samplesZ - 1) * (ov.height - 1);
                field.data[j * field.width + i] = bilinear(ov.data, ov.width, u, v);
            }
        }
        for (const e of chosen) {
            const tile = s.tileAt(e.x, e.z) ?? (mode === 'all' ? await s.readTile(e.x, e.z) : null);
            if (!tile) {
                if (mode === 'all') throw new Error(`Terrain tile ${e.x}:${e.z} is missing. Full export requires every tile.`);
                continue;
            }
            for (let j = 0; j < t; j++) {
                const row = (e.z * n + j) * field.width + e.x * n;
                field.data.set(tile.field.data.subarray(j * t, j * t + t), row);
            }
        }
        return { width: field.width, height: field.height, pixels: encodeHeightmap(field) };
    }

    /**
     * A heightmap laid over the ground: on every tile (`all`) or the tiles in memory (`loaded`). `field` covers the whole area and is
     * resampled to it if its size differs. The tiles in memory take it at once; what comes back is every image to write (the tiles'
     * and the overview's). Refused while there are changes not saved, which it would overwrite.
     */
    importImage(field: Heightfield, mode: 'all' | 'loaded'): TiledGroundImage[] {
        const staged = this.prepareImageImport(field, mode);
        staged.apply();
        return staged.images;
    }

    /** Prepare the files without changing the live ground. Apply after the caller has published the files. */
    prepareImageImport(field: Heightfield, mode: 'all' | 'loaded'): {
        images: TiledGroundImage[];
        assertClean(): void;
        apply(): void;
    } {
        const s = this.source, n = s.doc.tileSamples - 1, t = n + 1;
        const assertClean = () => {
            if (s.dirtyTiles().length > 0 || s.overviewDirty) throw new Error('save or undo the changes to this terrain before importing over it');
        };
        assertClean();
        const at = (gi: number, gj: number): number => bilinear(field.data, field.width,
            gi / (s.samplesX - 1) * (field.width - 1), gj / (s.samplesZ - 1) * (field.height - 1));
        const chosen = s.doc.tiles.filter((e) => mode === 'all' || s.tileAt(e.x, e.z));
        const images: TiledGroundImage[] = [];
        const columnsByRow = new Map<number, Set<number>>();
        const preparedResident = new Map<number, Float32Array>();
        for (const e of chosen) {
            let columns = columnsByRow.get(e.z);
            if (!columns) columnsByRow.set(e.z, columns = new Set());
            columns.add(e.x);
            const heights: Heightfield = { width: t, height: t, data: new Float32Array(t * t) };
            for (let j = 0; j < t; j++) for (let i = 0; i < t; i++) heights.data[j * t + i] = at(e.x * n + i, e.z * n + j);
            if (s.tileAt(e.x, e.z)) preparedResident.set(images.length, heights.data);
            images.push(heightImage(e.height, heights, s.doc.format));
        }
        const ov = { ...s.overview, data: s.overview.data.slice() };
        for (let oj = 0; oj < ov.height; oj++) {
            const gj = oj / (ov.height - 1) * (s.samplesZ - 1);
            const columns = columnsByRow.get(Math.min(Math.floor(gj / n), s.doc.tilesZ - 1));
            if (!columns) continue;
            for (let oi = 0; oi < ov.width; oi++) {
                const gi = oi / (ov.width - 1) * (s.samplesX - 1);
                const tx = Math.min(Math.floor(gi / n), s.doc.tilesX - 1);
                if (columns.has(tx)) ov.data[oj * ov.width + oi] = at(gi, gj);
            }
        }
        images.push(heightImage(s.doc.overview, ov, s.doc.format));
        let applied = false;
        return {
            images, assertClean,
            apply: () => {
                if (applied) return;
                assertClean();
                for (const [i, entry] of chosen.entries()) {
                    s.applyImportedHeights(entry.x, entry.z, () =>
                        preparedResident.get(i) ?? heightfieldFromPixels(t, t, images[i]!.pixels, HeightmapFormat.RedGreen16).data);
                }
                s.applyImportedOverview(ov);
                applied = true;
                this.host.remake(this.world([-this.sizeX / 2, -this.sizeZ / 2, this.sizeX / 2, this.sizeZ / 2]));
            },
        };
    }

    /** After the images of {@link saveImages} are written: the tiles may leave memory again. */
    saved(): void {
        this.source.markSaved();
    }

    private get span(): number {
        return Math.max(this.maxHeight - this.minHeight, 1e-6);
    }

    /** The samples and filter halo a brush reaches. Request any authored tile that is still loading before editing. */
    private dab(world: Brush, kind: 'height' | 'paint', run: (win: Window, sx: number, sz: number, brush: Brush) => Dirty | null, halo = 1): void {
        if (this.restoringEdits) return;
        const o = this.modified.origin, s = this.source;
        const brush = { ...world, x: world.x - o.x, z: world.z - o.z };
        const span = reach(s.samplesX, s.samplesZ, this.sizeX, this.sizeZ, brush);
        if (!span) return;
        const win = this.window(span, halo);
        if (!win || !win.tiles.length) return;
        const ex = this.sizeX / (s.samplesX - 1), ez = this.sizeZ / (s.samplesZ - 1);
        const cx = ((win.i0 + win.i1) / 2 / (s.samplesX - 1) - 0.5) * this.sizeX, cz = ((win.j0 + win.j1) / 2 / (s.samplesZ - 1) - 0.5) * this.sizeZ;
        const hit = run(win, (win.w - 1) * ex, (win.h - 1) * ez, { ...brush, x: brush.x - cx, z: brush.z - cz });
        if (!hit) return;
        const global = { i0: hit.i0 + win.i0, j0: hit.j0 + win.j0, i1: hit.i1 + win.i0, j1: hit.j1 + win.j0 };
        const bounds = groundGridBounds(global, s.samplesX, s.samplesZ, this.sizeX, this.sizeZ, kind === 'height' ? s.heightFilterRadius : 1);
        if (kind === 'height') this.updateOverviewHeights(global, bounds);
        else {
            const { a, b } = s.overviewSplats(true, win.tiles.some(({ tile }) => tile.splat2));
            if (a) this.updateOverviewPaint(global, a, 'splat', bounds);
            if (b) this.updateOverviewPaint(global, b, 'splat2', bounds);
        }
        if (this.open_) {
            const b = this.open_.bounds;
            this.open_.bounds = b ? [Math.min(b[0], bounds[0]), Math.min(b[1], bounds[1]), Math.max(b[2], bounds[2]), Math.max(b[3], bounds[3])] : bounds;
        }
        this.host.remake(this.world(bounds));
    }

    private window(span: Dirty, halo: number): Window | null {
        const s = this.source, n = s.doc.tileSamples - 1;
        const i0 = Math.max(span.i0 - halo, 0), j0 = Math.max(span.j0 - halo, 0);
        const i1 = Math.min(span.i1 + halo, s.samplesX - 1), j1 = Math.min(span.j1 + halo, s.samplesZ - 1);
        const tiles: Window['tiles'] = [];
        const gaps: Window['gaps'] = [];
        let missing = false;
        for (let tz = Math.min(Math.floor(j0 / n), s.doc.tilesZ - 1); tz <= Math.min(Math.floor(j1 / n), s.doc.tilesZ - 1); tz++) {
            for (let tx = Math.min(Math.floor(i0 / n), s.doc.tilesX - 1); tx <= Math.min(Math.floor(i1 / n), s.doc.tilesX - 1); tx++) {
                if (!s.hasTile(tx, tz)) { gaps.push({ tx, tz }); continue; }
                const tile = s.tileAt(tx, tz);
                if (tile) tiles.push({ tile, tx, tz });
                else { missing = true; s.requestTile(tx, tz); }
            }
        }
        return missing ? null : { i0, j0, i1, j1, w: i1 - i0 + 1, h: j1 - j0 + 1, tiles, gaps };
    }

    /** The window's values of one array, read from whichever tile holds each sample. */
    private readWindow<T extends Float32Array | Uint8Array>(win: Window, of: (t: Tile) => T, stride: number, paint?: (tile: Tile) => Splat,
        overview?: (out: T, at: number, u: number, v: number) => void): T {
        const n = this.source.doc.tileSamples - 1, t = n + 1;
        const weights = paint ? [0, 0, 0, 0] : undefined;
        const ArrayType = of(win.tiles[0]!.tile).constructor as { new (size: number): T };
        const out = new ArrayType(win.w * win.h * stride);
        // Overview samples are read-only context for a filter. Copy resident tiles afterward so their shared edge samples win.
        if (overview) for (const { tx, tz } of win.gaps) {
            const i0 = Math.max(win.i0, tx * n), i1 = Math.min(win.i1, (tx + 1) * n);
            const j0 = Math.max(win.j0, tz * n), j1 = Math.min(win.j1, (tz + 1) * n);
            for (let j = j0; j <= j1; j++) {
                const row = (j - win.j0) * win.w, v = j / (this.source.samplesZ - 1);
                for (let i = i0; i <= i1; i++) {
                    overview(out, (row + i - win.i0) * stride, i / (this.source.samplesX - 1), v);
                }
            }
        }
        for (const { tile, tx, tz } of win.tiles) {
            const src = of(tile);
            const gi0 = Math.max(win.i0, tx * n), gi1 = Math.min(win.i1, tx * n + n), gj0 = Math.max(win.j0, tz * n), gj1 = Math.min(win.j1, tz * n + n);
            const splat = paint?.(tile);
            const resample = splat && !onTileGrid(splat, t) ? splat : undefined;
            for (let gj = gj0; gj <= gj1; gj++) {
                const from = ((gj - tz * n) * t + (gi0 - tx * n)) * stride;
                const to = ((gj - win.j0) * win.w + gi0 - win.i0) * stride;
                if (resample) {
                    for (let gi = gi0; gi <= gi1; gi++) {
                        sampleSplat(weights!, 0, resample, (gi - tx * n) / n, (gj - tz * n) / n);
                        for (let c = 0; c < 4; c++) out[to + (gi - gi0) * 4 + c] = Math.round(weights![c]! * 255);
                    }
                } else out.set(src.subarray(from, from + (gi1 - gi0 + 1) * stride) as never, to);
            }
        }
        return out;
    }

    /** Writes the window's `hit` back into every tile that holds a sample of it, keeping each tile's values first for undo. */
    private writeWindow(win: Window, hit: Dirty, values: Float32Array | Uint8Array, stride: number,
                        which: 'heights' | PaintBank, previous?: Uint8Array, maps?: ReadonlyMap<Tile, PreparedTilePaint>): Dirty | null {
        const n = this.source.doc.tileSamples - 1, t = n + 1;
        const gi0 = hit.i0 + win.i0, gi1 = hit.i1 + win.i0, gj0 = hit.j0 + win.j0, gj1 = hit.j1 + win.j0;
        let changed: Dirty | null = null;
        for (const { tile, tx, tz } of win.tiles) {
            const prepared = maps?.get(tile);
            if (which !== 'heights' && previous) {
                const splat = prepared?.[which] ?? tile[which]!;
                if (!onTileGrid(splat, t)) {
                    const hitTile = this.projectPaint(win, hit, values, previous, splat, which, tx, tz);
                    if (hitTile) prepared?.publish?.();
                    changed = unionDirty(changed, hitTile);
                    continue;
                }
            }
            const a0 = Math.max(gi0, tx * n), a1 = Math.min(gi1, tx * n + n), b0 = Math.max(gj0, tz * n), b1 = Math.min(gj1, tz * n + n);
            if (a0 > a1 || b0 > b1) continue;
            const into = which === 'heights' ? tile.field.data : (prepared?.[which] ?? tile[which]!).pixels;
            if (which !== 'heights' && prepared?.publish && (tile.splat !== prepared.splat || tile.splat2 !== prepared.splat2)) {
                let differs = false;
                for (let gj = b0; gj <= b1 && !differs; gj++) {
                    const from = ((gj - win.j0) * win.w + (a0 - win.i0)) * stride;
                    const at = ((gj - tz * n) * t + (a0 - tx * n)) * stride;
                    for (let i = 0; i < (a1 - a0 + 1) * stride; i++) {
                        if (into[at + i] !== values[from + i]) { differs = true; break; }
                    }
                }
                if (!differs) continue;
                prepared.publish();
            }
            const local = { i0: a0 - tx * n, j0: b0 - tz * n, i1: a1 - tx * n, j1: b1 - tz * n };
            if (this.open_) {
                const key = `${tx}:${tz}`;
                let k = this.open_.tiles.get(key);
                if (!k) this.open_.tiles.set(key, k = kept());
                if (which === 'heights') { (k.heights ??= new BeforeTiles(t, t, 1)).keep(into as Float32Array, local); k.h = unionDirty(k.h, local); }
                else if (which === 'splat') { (k.splat ??= new BeforeTiles(t, t, 4)).keep(into as Uint8Array, local); k.s = unionDirty(k.s, local); }
                else { (k.splat2 ??= new BeforeTiles(t, t, 4)).keep(into as Uint8Array, local); k.s2 = unionDirty(k.s2, local); }
            }
            for (let gj = b0; gj <= b1; gj++) {
                const from = ((gj - win.j0) * win.w + (a0 - win.i0)) * stride;
                into.set(values.subarray(from, from + (a1 - a0 + 1) * stride) as never, ((gj - tz * n) * t + (a0 - tx * n)) * stride);
            }
            this.source.markDirty(tx, tz);
            if (which !== 'heights') changed = unionDirty(changed, hit);
        }
        return changed;
    }

    /** Reprojects the brush's change, keeping the original pixels and resolution of authored maps. */
    private projectPaint(win: Window, hit: Dirty, next: ArrayLike<number>, previous: Uint8Array,
                         splat: Splat, bank: PaintBank, tx: number, tz: number): Dirty | null {
        const n = this.source.doc.tileSamples - 1, ox = tx * n - win.i0, oz = tz * n - win.j0;
        const local = projectPaintChange(splat, { width: win.w, height: win.h, previous, next, hit },
            { x: ox, z: oz, cellsX: n, cellsZ: n }, span => this.keepPaint(splat, bank, span, tx, tz));
        if (!local) return null;
        this.source.markDirty(tx, tz);
        // Each changed texel affects its neighbors' full filter footprint on the fine grid.
        return {
            i0: ox + Math.floor(gridFootprint(local.i0 - 1, splat.width) * n),
            i1: ox + Math.ceil(gridFootprint(local.i1 + 1, splat.width) * n),
            j0: oz + Math.floor(gridFootprint(local.j0 - 1, splat.height) * n),
            j1: oz + Math.ceil(gridFootprint(local.j1 + 1, splat.height) * n),
        };
    }

    private keepPaint(splat: Splat, bank: PaintBank, span: Dirty, tx: number, tz: number): void {
        if (!this.open_) return;
        const key = `${tx}:${tz}`;
        let k = this.open_.tiles.get(key);
        if (!k) this.open_.tiles.set(key, k = kept());
        (k[bank] ??= new BeforeTiles(splat.width, splat.height, 4)).keep(splat.pixels, span);
        if (bank === 'splat') k.s = unionDirty(k.s, span);
        else k.s2 = unionDirty(k.s2, span);
    }

    private updateOverviewHeights(changed: Dirty, bounds: TiledGroundPatch['bounds']): void {
        const s = this.source, overview = s.overview;
        const span = this.overviewSpan(changed, overview.width, overview.height);
        if (!span) return;
        const k = this.open_?.overview;
        if (k) {
            (k.heights ??= new BeforeTiles(overview.width, overview.height, 1)).keep(overview.data, span);
            k.h = unionDirty(k.h, span);
        }
        for (const { at, tile, u, v } of this.overviewSamples(span, overview.width, overview.height)) {
            const n = tile.field.width - 1;
            overview.data[at] = bilinear(tile.field.data, n + 1, u * n, v * n);
        }
        this.includeOverviewBounds(bounds, span, overview.width, overview.height);
        s.markOverviewDirty();
    }

    private updateOverviewPaint(changed: Dirty, overview: Splat, bank: 'splat' | 'splat2', bounds: TiledGroundPatch['bounds']): void {
        const span = this.overviewSpan(changed, overview.width, overview.height);
        if (!span) return;
        const k = this.open_?.overview;
        if (k) {
            (k[bank] ??= new BeforeTiles(overview.width, overview.height, 4)).keep(overview.pixels, span);
            if (bank === 'splat') k.s = unionDirty(k.s, span);
            else k.s2 = unionDirty(k.s2, span);
        }
        const weights = [0, 0, 0, 0];
        for (const { at, tile, u, v } of this.overviewSamples(span, overview.width, overview.height)) {
            const splat = tile[bank];
            if (!splat) continue;
            sampleSplat(weights, 0, splat, u, v);
            for (let c = 0; c < 4; c++) overview.pixels[at * 4 + c] = Math.round(weights[c]! * 255);
        }
        this.includeOverviewBounds(bounds, span, overview.width, overview.height);
        this.source.markOverviewDirty();
    }

    /** An edited overview texel can change every page under its interpolation footprint. */
    private includeOverviewBounds(bounds: TiledGroundPatch['bounds'], span: Dirty, width: number, height: number): void {
        const [x0, z0, x1, z1] = groundGridBounds(span, width, height, this.sizeX, this.sizeZ, 1);
        bounds[0] = Math.min(bounds[0], x0);
        bounds[1] = Math.min(bounds[1], z0);
        bounds[2] = Math.max(bounds[2], x1);
        bounds[3] = Math.max(bounds[3], z1);
    }

    private overviewSpan(changed: Dirty, width: number, height: number): Dirty | null {
        const { samplesX, samplesZ } = this.source;
        const x = filteredSamples(changed.i0, changed.i1, width, samplesX);
        const z = filteredSamples(changed.j0, changed.j1, height, samplesZ);
        return x && z ? { i0: x[0], i1: x[1], j0: z[0], j1: z[1] } : null;
    }

    private *overviewSamples(span: Dirty, width: number, height: number): Generator<{ at: number; tile: Tile; u: number; v: number }> {
        const s = this.source, n = s.doc.tileSamples - 1;
        for (let j = span.j0; j <= span.j1; j++) {
            const gz = gridFraction(j, height) * (s.samplesZ - 1);
            const tz = Math.min(Math.floor(gz / n), s.doc.tilesZ - 1);
            for (let i = span.i0; i <= span.i1; i++) {
                const gx = gridFraction(i, width) * (s.samplesX - 1);
                const tx = Math.min(Math.floor(gx / n), s.doc.tilesX - 1);
                const tile = s.tileAt(tx, tz);
                if (tile) yield { at: j * width + i, tile, u: gx / n - tx, v: gz / n - tz };
            }
        }
    }

    private world(b: readonly [number, number, number, number]): [number, number, number, number] {
        const o = this.modified.origin;
        return [b[0] + o.x, b[1] + o.z, b[2] + o.x, b[3] + o.z];
    }
}

function checkRestoreGrid(piece: Piece<Float32Array> | Piece<Uint8Array> | null, grid: Heightfield | Splat | null): void {
    if (piece && (!grid || piece.width !== grid.width || piece.tiles.some(({ rect }) => rect.j1 >= grid.height))) {
        throw new Error('A terrain image changed size or could not be read while restoring a stroke.');
    }
}

interface Window {
    i0: number; j0: number; i1: number; j1: number; w: number; h: number;
    tiles: Array<{ tile: Tile; tx: number; tz: number }>;
    gaps: Array<{ tx: number; tz: number }>;
}

const onTileGrid = (splat: Splat, side: number): boolean => splat.width === side && splat.height === side;

function finish(k: Kept, heights: Float32Array, splat: Uint8Array | undefined, splat2: Uint8Array | undefined): Arrays {
    return {
        heights: k.heights && k.h ? k.heights.piece(heights, k.h) : null,
        splat: k.splat && k.s && splat ? k.splat.piece(splat, k.s) : null,
        splat2: k.splat2 && k.s2 && splat2 ? k.splat2.piece(splat2, k.s2) : null,
    };
}

function bilinear(data: Float32Array, width: number, fx: number, fz: number): number {
    const height = data.length / width;
    const i = Math.min(Math.max(Math.floor(fx), 0), width - 2), j = Math.min(Math.max(Math.floor(fz), 0), height - 2);
    const u = fx - i, v = fz - j;
    const a = data[j * width + i]!, b = data[j * width + i + 1]!, c = data[(j + 1) * width + i]!, d = data[(j + 1) * width + i + 1]!;
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
