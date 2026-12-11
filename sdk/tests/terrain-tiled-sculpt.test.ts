// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { HeightmapFormat, type Heightfield } from '../src/terrain/heightfield';
import { GroundEdit } from '../src/terrain/groundEdit';
import { connectLandscape, landscapePoint, type LandscapeSpline } from '../src/terrain/landscapeSpline';
import { gradeLandscapeGround, landscapeGradeBrushes } from '../src/terrain/landscapeGrade';
import { TiledGroundEdit } from '../src/terrain/tiledGroundEdit';
import { FieldSource, ModifiedSource, type Splat } from '../src/terrain/source';
import { SculptMode } from '../src/terrain/sculpt';
import { TiledSource, type TerrainImage, type TerrainTilesDocument } from '../src/terrain/tiles';

const T = 17, TILES = 3, N = TILES * (T - 1) + 1, SIZE = 480, HEIGHT = 100;
const params = { sizeX: SIZE, sizeZ: SIZE, height: HEIGHT, rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 };
const q = (v: number): number => Math.round(v * 65535) / 65535;
const ground = (i: number, j: number): number => q(0.5 + 0.3 * Math.sin(i / 5) * Math.cos(j / 7));

function image(width: number, at: (i: number, j: number) => number): TerrainImage {
    const pixels = new Uint8Array(width * width * 4);
    for (let j = 0; j < width; j++) for (let i = 0; i < width; i++) {
        const v = Math.round(at(i, j) * 65535);
        pixels.set([v >> 8, v & 255, 0, 255], (j * width + i) * 4);
    }
    return { width, height: width, pixels };
}

function tiled(budget?: number, missing?: 'entry' | 'image', beforeRead?: (path: string) => Promise<void> | undefined, overviewPaint?: [Splat | null, Splat?], smooth = false) {
    const files = new Map<string, TerrainImage>();
    const doc: TerrainTilesDocument = { version: 1, tileSamples: T, tilesX: TILES, tilesZ: TILES, format: HeightmapFormat.RedGreen16, overview: 'o.png', tiles: [] };
    for (let tz = 0; tz < TILES; tz++) for (let tx = 0; tx < TILES; tx++) {
        const last = tx === TILES - 1 && tz === TILES - 1;
        const height = `t${tx}_${tz}.png`;
        if (last && missing === 'entry') continue;
        doc.tiles.push({ x: tx, z: tz, height });
        if (last && missing === 'image') continue;
        files.set(height, image(T, (i, j) => ground(tx * (T - 1) + i, tz * (T - 1) + j)));
    }
    const overview: Heightfield = { width: 9, height: 9, data: Float32Array.from({ length: 81 }, (_, k) => ground((k % 9) * 6, Math.floor(k / 9) * 6)) };
    const reads: string[] = [];
    const source = new TiledSource(doc, { ...params, smooth }, overview, overviewPaint?.[0] ?? null, overviewPaint?.[1] ?? null, async (p) => {
        reads.push(p);
        const pending = beforeRead?.(p);
        if (pending) await pending;
        return files.get(p) ?? null;
    }, budget);
    const modified = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1);
    const remade: number[][] = [];
    const edit = new TiledGroundEdit({ remake: (b) => remade.push([...b]) }, source, modified, SIZE, SIZE);
    return { source, edit, reads, remade, files };
}

function whole() {
    const field: Heightfield = { width: N, height: N, data: Float32Array.from({ length: N * N }, (_, k) => ground(k % N, Math.floor(k / N))) };
    const source = new FieldSource(field, params, null, null);
    return { field, edit: new GroundEdit({ remake: () => {} }, source, new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1), SIZE, SIZE) };
}

async function loadAll(source: TiledSource): Promise<void> {
    for (let tz = 0; tz < TILES; tz++) for (let tx = 0; tx < TILES; tx++) await source.readTile(tx, tz);
}

function stitched(source: TiledSource): Float32Array {
    const out = new Float32Array(N * N), n = T - 1;
    for (let tz = 0; tz < TILES; tz++) for (let tx = 0; tx < TILES; tx++) {
        const tile = source.tileAt(tx, tz)!;
        for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
            const g = (tz * n + j) * N + tx * n + i, v = tile.field.data[j * T + i]!;
            out[g] = v;
        }
    }
    return out;
}

const seam = -SIZE / 2 + (T - 1) * SIZE / (N - 1);

describe('brushes on ground kept as tiles', () => {
    it('keeps masked dabs and an adjacent brush halo from installing tile paint maps', async () => {
        const { source, edit, remade } = tiled();
        const left = (await source.readTile(0, 0))!;
        const right = (await source.readTile(1, 0))!;
        const bytes = source.stats().bytes;
        const center = -SIZE / 2 + SIZE / TILES / 2;
        const cell = SIZE / (N - 1);
        edit.begin();
        edit.paint(4, seam - cell, center, 1, 0.5, 1, false, undefined, { region: [0, 0, 50, 50] });
        edit.paint(4, seam - cell, center, 1, 0.5, 1, true, undefined, { weighted: 15 });
        expect(edit.end()).toBeNull();
        expect(left).toMatchObject({ splat: null, splat2: null });
        expect(right).toMatchObject({ splat: null, splat2: null });
        expect(source.stats().bytes).toBe(bytes);
        expect(remade).toEqual([]);

        edit.paint(3, seam - cell, center, 1, 0.5, 1);
        expect(left.splat).not.toBeNull();
        expect(right).toMatchObject({ splat: null, splat2: null });
        expect(source.dirtyTiles()).toEqual(['0:0']);
    });

    it('leaves a resident tile unpainted and does not request neighbors for a zero-strength dab', async () => {
        const { source, edit, reads, remade } = tiled();
        const tile = await source.readTile(0, 0);
        const center = -SIZE / 2 + SIZE / TILES / 2;
        edit.begin();
        edit.paint(4, center, center, 18, 0.5, 0);
        edit.paint(0, seam + 5, center, 18, 0.5, 0);
        expect(edit.end()).toBeNull();
        expect(tile).toMatchObject({ splat: null, splat2: null });
        expect(reads).toEqual(['t0_0.png']);
        expect(remade).toEqual([]);
    });

    it('keeps smoothing and clay level next to an overview-only tile', async () => {
        const { source, edit } = tiled(undefined, 'entry');
        await loadAll(source);
        source.overview.data.fill(0.5);
        const resident = source.tileAt(1, 2)!;
        resident.field.data.fill(0.5);
        // At this height the footprint crosses from tile (1, 2) into the missing east tile.
        edit.begin();
        edit.sculpt(SculptMode.Smooth, 80, 160, 35, 0, 1);
        expect(edit.end()).toBeNull();
        expect(resident.field.data.every(h => h === 0.5)).toBe(true);
        edit.begin();
        edit.sculpt(SculptMode.Clay, 80, 160, 35, 0, 4);
        expect(edit.end()!.tiles.size).toBe(1);
        expect(resident.field.data[8 * T + T - 1]).toBeCloseTo(0.54, 5);
        expect(source.hasTile(2, 2)).toBe(false);
    });

    it('smooths uniform paint across an overview-only tile without eroding either bank', async () => {
        const solid = (weight: number): Splat => ({
            width: 5, height: 5, pixels: Uint8Array.from({ length: 100 }, (_, i) => i % 4 === 0 ? weight : 0),
        });
        const { source, edit } = tiled(undefined, 'entry', undefined, [solid(64), solid(191)]);
        await loadAll(source);
        edit.begin();
        for (const layer of [0, 4]) edit.paint(layer, 80, 160, 35, 0, 1, false, undefined, { tool: 'smooth', kernel: 3, weighted: 17 });
        expect(edit.end()).toBeNull();
        expect(source.paint(80, 160, 0, 1)[0]).toBeCloseTo(64 / 255);
        expect(source.paint(80, 160, 0, 1)[4]).toBeCloseTo(191 / 255);
        expect(source.hasTile(2, 2)).toBe(false);
    });

    it('preserves distant secondary-only paint when a stroke adds the overview primary bank', async () => {
        const extra: Splat = { width: 5, height: 5, pixels: Uint8Array.from({ length: 100 }, (_, i) => i % 4 === 0 ? 64 : 0) };
        const { source, edit } = tiled(undefined, undefined, undefined, [null, extra]);
        await loadAll(source);
        const far = () => source.region(60, 60, source.overviewSpacing, 1);
        const initial = await far();
        expect(initial.paint2?.[0]).toBe(1);
        edit.begin();
        edit.paint(0, -160, -160, 20, 0.5, 1);
        const patch = edit.end()!;
        expect(patch.overview.splat).not.toBeNull();
        expect(await far()).toEqual(initial);
        await edit.apply(patch, 'before');
        expect(await far()).toEqual(initial);
        await edit.apply(patch, 'after');
        expect(await far()).toEqual(initial);
    });

    it('keeps both inherited overview banks on the first dab in an unpainted tile', async () => {
        const solid = (weight: number): Splat => ({
            width: 5, height: 5, pixels: Uint8Array.from({ length: 100 }, (_, i) => i % 4 === 0 ? weight : 0),
        });
        const { source, edit } = tiled(undefined, undefined, undefined, [solid(64), solid(191)]);
        await loadAll(source);
        const x = -180, z = -180, away = -210;
        const expected = source.paint(away, away, 0, 1);
        expect(expected[4]).toBeCloseTo(191 / 255);
        edit.begin();
        edit.paint(0, x, z, 4, 0, 1);
        const patch = edit.end()!;
        expect(source.paint(away, away, 0, 1)).toEqual(expected);
        expect(source.paint(x, z, 0, 1)[4]).toBe(0);
        await edit.apply(patch, 'before');
        expect(source.paint(x, z, 0, 1)).toEqual(expected);
        await edit.apply(patch, 'after');
        expect(source.paint(away, away, 0, 1)).toEqual(expected);
        expect(source.paint(x, z, 0, 1)[4]).toBe(0);
        const coarse = await source.region(away, away, source.overviewSpacing, 1);
        expect(coarse.paint2?.[0]).toBeCloseTo(expected[4]!);
        const saved = edit.saveImages();
        const extra = saved.document?.tiles.find(tile => tile.x === 0 && tile.z === 0)?.splat2;
        expect(extra).toBeDefined();
        expect(saved.images.find(image => image.path === extra)?.pixels[0]).toBe(191);
    });

    it.each([false, true])('refreshes the height interpolation across a tile seam on dab, undo and redo (smooth=%s)', async smooth => {
        const { source, edit, remade } = tiled(undefined, undefined, undefined, undefined, smooth);
        await loadAll(source);
        const x = seam + 10, z = seam + 40, pad = smooth ? 20 : 10;
        edit.begin();
        edit.sculpt(SculptMode.Raise, x, z, 1, 0.5, 20);
        const patch = edit.end()!;
        expect(patch.overview.heights).toBeNull();
        await edit.apply(patch, 'before');
        await edit.apply(patch, 'after');
        const bounds = [x - pad, z - pad, x + pad, z + pad];
        expect(remade).toHaveLength(3);
        for (const changed of remade) changed.forEach((edge, i) => expect(edge).toBeCloseTo(bounds[i]!));
    });

    it('paints both authored tile maps in place without dropping their resolution or undo data', async () => {
        const { source, edit, files } = tiled();
        const a = { width: 9, height: 5, pixels: Uint8Array.from({ length: 9 * 5 * 4 }, (_, i) => i % 4 === 0 ? 255 : 0) };
        const b = { width: 33, height: 33, pixels: Uint8Array.from({ length: 33 * 33 * 4 }, (_, i) => i % 8 === 5 ? 200 : 0) };
        Object.assign(source.doc.tiles[0]!, { splat: 'paint.png', splat2: 'overlay.png' });
        files.set('paint.png', a);
        files.set('overlay.png', b);
        await source.readTile(0, 0);
        const beforeA = a.pixels.slice(), beforeB = b.pixels.slice();

        edit.begin();
        edit.paint(1, -160, -160, 4, 0, 1, false, undefined, { weighted: 3 });
        edit.paint(4, -160, -160, 4, 0, 1, false, undefined, { weighted: 3 });
        const patch = edit.end()!;
        const tile = source.tileAt(0, 0)!;
        expect(tile.splat).toMatchObject({ width: 9, height: 5 });
        expect(tile.splat2).toMatchObject({ width: 33, height: 33 });
        expect([...tile.splat!.pixels.subarray(88, 92)]).toEqual([0, 255, 0, 0]);
        expect(tile.splat2!.pixels[(16 * 33 + 16) * 4]).toBe(255);
        expect(tile.splat2!.pixels[(16 * 33 + 17) * 4]).toBe(128);
        expect(tile.splat2!.pixels[(16 * 33 + 17) * 4 + 1]).toBe(200);
        expect(edit.saveImages().images.find(i => i.path === 'paint.png')).toMatchObject({ width: 9, height: 5 });
        const afterA = a.pixels.slice(), afterB = b.pixels.slice();
        edit.apply(patch, 'before');
        expect(a.pixels).toEqual(beforeA);
        expect(b.pixels).toEqual(beforeB);
        edit.apply(patch, 'after');
        expect(a.pixels).toEqual(afterA);
        expect(b.pixels).toEqual(afterB);
    });

    for (const [name, mode, amount] of [['raise', SculptMode.Raise, 12], ['clay', SculptMode.Clay, 12], ['carve', SculptMode.Clay, -12], ['smooth', SculptMode.Smooth, 0.8], ['flatten', SculptMode.Flatten, 0.6]] as const) {
        it(`${name} across a seam leaves the same ground as on one heightfield, and the seam one height`, async () => {
            const t = tiled(), w = whole();
            await loadAll(t.source);
            const profile = mode === SculptMode.Clay ? { shape: 'square', curve: 'spherical' } as const : undefined;
            for (const [x, z] of [[seam, seam], [seam + 7, seam - 11], [-200, 150]]) {
                t.edit.sculpt(mode, x!, z!, 40, 0.5, amount, 60, profile);
                w.edit.sculpt(mode, x!, z!, 40, 0.5, amount, 60, profile);
            }
            const got = stitched(t.source);
            let worst = 0;
            for (let k = 0; k < N * N; k++) worst = Math.max(worst, Math.abs(got[k]! - w.field.data[k]!));
            expect(worst).toBeLessThan(1e-6);
            const n = T - 1, a = t.source.tileAt(0, 0)!, b = t.source.tileAt(1, 0)!;
            for (let j = 0; j < T; j++) expect(a.field.data[j * T + n]).toBe(b.field.data[j * T]);
        });
    }

    it('matches area paint for world noise, masked flatten and halo smoothing across a four-tile junction', async () => {
        const { source, edit } = tiled(), { edit: area } = whole();
        await loadAll(source);
        const seam = ((T - 1) / (N - 1) - 0.5) * SIZE;
        for (const g of [edit, area]) {
            g.begin();
            g.paint(5, seam, seam, 100, 0, 1, false, undefined, { tool: 'noise', noiseScale: 35, weighted: 0 });
            g.paint(5, seam, seam, 95, 0.2, 1, false, undefined, { tool: 'flatten', target: 0.7, weighted: 0, region: [seam, seam, seam + 110, seam + 110] });
            g.paint(5, seam, seam, 75, 0.3, 0.8, false, undefined, { tool: 'smooth', kernel: 5, weighted: 0 });
        }
        const actual = edit.end()!, expected = area.end()!, bytes = area.splatmapPixels().b!.pixels;
        for (const {x, z} of source.doc.tiles) {
            const tile = source.tileAt(x,z)!.splat2;
            if (!tile) continue;
            for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
                expect(tile.pixels[(j*T+i)*4+1], [x,z,i,j].join(',')).toBe(bytes[((z*(T-1)+j)*N+x*(T-1)+i)*4+1]);
            }
        }
        edit.apply(actual,'before'); area.apply(expected,'before');
        expect(source.tileAt(0,0)!.splat2!.pixels.every(v => v === 0)).toBe(true);
        edit.apply(actual,'after');
        expect(edit.saveImages().images.some(image => image.path.includes('splat2'))).toBe(true);
    });

    it('deletes one detached channel without allocating unused maps and restores tile and overview bytes', async () => {
        const { source, edit } = tiled(); await loadAll(source);
        edit.begin();
        edit.paint(5, 0, 0, 50, 0, 1, false, undefined, { weighted: 0 });
        edit.paint(6, 0, 0, 50, 0, 0.3, false, undefined, { weighted: 0 });
        edit.end();
        const before = edit.saveImages().images.filter(x => x.path.includes('splat2')).map(x => ({ path: x.path, bytes: x.pixels.slice() }));
        const mask = edit.usedPaintSlots();
        expect(mask & 96).toBe(96);
        const patch = await edit.clearPaintLayer(5);
        expect(patch).not.toBeNull(); expect(edit.usedPaintSlots() & 96).toBe(64);
        edit.apply(patch!, 'before');
        for (const image of before) expect(edit.saveImages().images.find(x => x.path === image.path)!.pixels).toEqual(image.bytes);
        edit.apply(patch!, 'after'); expect(edit.usedPaintSlots() & 96).toBe(64);
    });

    it('grades a spline across unloaded tile seams and undoes its height and paint together', async () => {
        const {source, edit} = tiled(1);
        const {edit: flat, field} = whole();
        const a = landscapePoint(1, {x:-175, y:70, z:-80}, 40);
        const b = landscapePoint(2, {x:165, y:70, z:-80}, 40);
        const graph: LandscapeSpline = {points:[a,b], segments:[]};
        connectLandscape(graph, a, b)!.layer = 5;
        const brushes = landscapeGradeBrushes(graph, edit);
        const release = await edit.prepareBrushes(brushes);
        edit.begin(); flat.begin();
        gradeLandscapeGround(edit, graph, brushes); gradeLandscapeGround(flat, graph, landscapeGradeBrushes(graph, flat));
        const patch = edit.end()!, flatPatch = flat.end()!;
        const left = source.tileAt(0, 0)!, right = source.tileAt(1, 0)!;
        const leftSeam = (T*T-1), rightSeam = (T-1)*T;
        expect(left.field.data[leftSeam]).toBeCloseTo(0.7);
        expect(right.field.data[rightSeam]).toBe(left.field.data[leftSeam]);
        expect(right.splat2!.pixels[rightSeam*4+1]).toBe(255);
        expect(right.field.data[rightSeam]).toBe(field.data[(T-1)*N+(T-1)]);
        release(); edit.apply(patch, 'before'); flat.apply(flatPatch, 'before');
        expect(right.field.data[rightSeam]).toBe(field.data[(T-1)*N+(T-1)]);
        expect(right.splat2!.pixels[rightSeam*4+1]).toBe(0);
        edit.apply(patch, 'after');
        expect(right.field.data[rightSeam]).toBeCloseTo(0.7);
    });

    it('preserves a rotated pattern across tile windows and undo', async () => {
        const t = tiled(), w = whole();
        await loadAll(t.source);
        const before = stitched(t.source);
        t.edit.begin();
        const image = { width: 2, height: 1, pixels: Uint8Array.of(0, 255, 0, 0, 255, 0, 0, 255) };
        for (const x of [seam - 11, seam + 17]) {
            const a = 0.013, b = 0.009;
            const mask = { image, channel: 1 as const, axisU: { x: a, z: b }, axisV: { x: -b, z: a }, u: x * a + seam * b, v: -x * b + seam * a, repeat: true };
            for (const edit of [t.edit, w.edit]) edit.sculpt(SculptMode.Clay, x, seam, 55, 0.4, 8, undefined, { mask });
        }
        const patch = t.edit.end()!;
        const after = stitched(t.source);
        expect(patch).toBeTruthy();
        for (let i = 0; i < after.length; i++) expect(after[i]).toBeCloseTo(w.field.data[i]!, 6);
        t.edit.apply(patch, 'before');
        expect(stitched(t.source)).toEqual(before);
        t.edit.apply(patch, 'after');
        expect(stitched(t.source)).toEqual(after);
    });

    it('skips a dab over a tile not in memory, and reads it for the next', async () => {
        const t = tiled();
        await t.source.readTile(0, 0);
        t.reads.length = 0;
        t.edit.sculpt(SculptMode.Raise, seam, -200, 30, 0.5, 10);
        expect(t.remade).toEqual([]);
        expect(t.reads).toEqual(['t1_0.png']);
        await t.source.readTile(1, 0);
        t.edit.sculpt(SculptMode.Raise, seam, -200, 30, 0.5, 10);
        expect(t.remade).toHaveLength(1);
    });

    it('keeps a changed tile in memory past the budget until it is saved', async () => {
        const one = T * T * 4;
        const t = tiled(one);
        await t.source.readTile(0, 0);
        t.edit.sculpt(SculptMode.Raise, -220, -220, 10, 0.5, 10);
        await t.source.readTile(2, 2);
        expect(t.source.tileAt(0, 0)).toBeDefined();
        expect(t.edit.unsaved).toEqual(['0:0']);
        t.edit.saved();
        await t.source.readTile(2, 1);
        expect(t.source.tileAt(0, 0)).toBeUndefined();
    });

    it('takes a stroke back and puts it again, in the tiles and the overview', async () => {
        const t = tiled();
        await loadAll(t.source);
        const before = stitched(t.source), overview = Float32Array.from(t.source.overview.data);
        t.edit.begin();
        t.edit.sculpt(SculptMode.Raise, seam, seam, 50, 0.5, 30);
        t.edit.sculpt(SculptMode.Raise, seam + 20, seam, 50, 0.5, 30);
        const patch = t.edit.end()!;
        const after = stitched(t.source), overviewAfter = Float32Array.from(t.source.overview.data);
        expect(overviewAfter).not.toEqual(overview);
        t.edit.apply(patch, 'before');
        expect(stitched(t.source)).toEqual(before);
        expect(t.source.overview.data).toEqual(overview);
        t.edit.apply(patch, 'after');
        expect(stitched(t.source)).toEqual(after);
        expect(t.source.overview.data).toEqual(overviewAfter);
    });

    it('waits for all evicted tiles before replaying a stroke and making its undo available to save', async () => {
        let delayed = false, unblock!: () => void, started!: () => void;
        const blocked = new Promise<void>(resolve => { unblock = resolve; });
        const waiting = new Promise<void>(resolve => { started = resolve; });
        const { source, edit, files } = tiled(1, undefined, path => {
            if (delayed && path === 't1_0.png') { started(); return blocked; }
            return undefined;
        });
        const brush = { x: seam, z: -180, radius: 32, falloff: 0.5 };
        const release = await edit.prepareBrushes([brush]);
        const original = source.overview.data.slice();
        edit.begin();
        edit.sculpt(SculptMode.Raise, brush.x, brush.z, brush.radius, brush.falloff, 20);
        const patch = edit.end()!;
        const painted = source.overview.data.slice(), left = source.height(seam - 10, -180);
        expect(painted).not.toEqual(original);
        for (const image of edit.saveImages().images) files.set(image.path, image);
        edit.saved();
        release();
        source.trim();
        expect(source.stats().resident).toBe(0);
        delayed = true;
        const undo = edit.apply(patch, 'before');
        try {
            expect(source.overview.data).toEqual(painted);
            expect(() => edit.saveImages()).toThrow(/restor/i);
            await waiting;
            expect(source.height(seam - 10, -180)).toBeCloseTo(left!, 2);
            expect(source.overview.data).toEqual(painted);
        } finally {
            unblock();
            await undo;
        }
        expect(source.overview.data).toEqual(original);
        const restored = edit.saveImages().images;
        expect(restored.map(i => i.path).sort()).toEqual(['o.png', 't0_0.png', 't1_0.png']);
        for (const image of restored) files.set(image.path, image);
        edit.saved();
        source.trim();
        const right = files.get('t1_0.png')!;
        files.delete('t1_0.png');
        await expect(edit.apply(patch, 'after')).rejects.toThrow(/t1_0/);
        expect(source.overview.data).toEqual(original);
        expect(edit.unsaved).toEqual([]);

        files.set('t1_0.png', right);
        const other = new TiledGroundEdit({ remake: () => {} }, source,
            new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1), SIZE, SIZE);
        const redo = edit.apply(patch, 'after');
        const undoAgain = other.apply(patch, 'before');
        await other.waitForEdits();
        await Promise.all([redo, undoAgain]);
        expect(source.overview.data).toEqual(original);
        expect(source.height(seam - 10, -180)).toBeCloseTo(HEIGHT * ground(15, 6), 4);
    });

    it('draws distant ground from the overview as the stroke left it', async () => {
        const t = tiled();
        await loadAll(t.source);
        const at = () => t.source.region(0, 0, 60, 1);
        const was = (at() as { heights: Float32Array }).heights[0]!;
        t.edit.sculpt(SculptMode.Raise, 0, 0, 80, 0.5, 30);
        expect((at() as { heights: Float32Array }).heights[0]!).toBeGreaterThan(was + 10);
    });

    it('resamples a paint stroke into the overview paint grid and restores that grid on undo', async () => {
        const overviewPaint = { width: 10, height: 3, pixels: Uint8Array.from({ length: 120 }, (_, i) => i % 4 === 0 ? 255 : 0) };
        const extra = { width: 4, height: 1, pixels: new Uint8Array(16) };
        const { source, edit, remade } = tiled(undefined, undefined, undefined, [overviewPaint, extra]);
        await loadAll(source);
        const before = overviewPaint.pixels.slice();
        const heights = source.overview.data.slice();
        edit.begin();
        edit.paint(1, -30, 0, 4, 0, 1);
        edit.paint(5, 80, 0, 4, 0, 1, false, undefined, { weighted: 0 });
        const patch = edit.end()!;
        const saved = edit.saveImages().images.find(i => i.path === 'o_splat.png')!;
        expect(saved).toMatchObject({ width: 10, height: 3 });
        const index = (10 + 4) * 4; // This texel samples a third of the way from x = -30 to x = -20.
        expect([...saved.pixels.subarray(index, index + 4)]).toEqual([85, 170, 0, 0]);
        const coarse = await source.region((4 / 9 - 0.5) * SIZE, 0, source.overviewSpacing, 1);
        expect(Array.from(coarse.paint!, weight => Math.round(weight * 255))).toEqual([64, 128, 0, 0]);
        expect(Array.from(coarse.paint2!, weight => Math.round(weight * 255))).toEqual([0, 64, 0, 0]);
        expect(patch.overview.splat?.width).toBe(10);
        expect(extra.pixels[2 * 4 + 1]).toBe(255);
        expect(patch.overview.splat2?.width).toBe(4);
        expect(source.overview.data).toEqual(heights);
        expect(remade[0]![0]).toBeLessThan(-70);
        expect(remade[0]![2]).toBeGreaterThan(20);
        const after = overviewPaint.pixels.slice();
        edit.apply(patch, 'before');
        expect(overviewPaint.pixels).toEqual(before);
        expect(extra.pixels[2 * 4 + 1]).toBe(0);
        edit.apply(patch, 'after');
        expect(overviewPaint.pixels).toEqual(after);
        expect(extra.pixels[2 * 4 + 1]).toBe(255);
    });

    it('saves the changed tiles and the overview, and names the splatmaps it made', async () => {
        const t = tiled();
        await loadAll(t.source);
        t.edit.paint(2, -220, -220, 20, 0.5, 1);
        const out = t.edit.saveImages();
        expect(out.images.map((i) => i.path).sort()).toEqual(['o.png', 'o_splat.png', 't0_0.png', 't0_0_splat.png']);
        expect(out.document?.tiles.find((e) => e.x === 0 && e.z === 0)?.splat).toBe('t0_0_splat.png');
        expect(out.document?.overviewSplat).toBe('o_splat.png');
        expect(t.edit.saveImages().document?.overviewSplat).toBe('o_splat.png');
        t.edit.saved();
        expect(t.edit.saveImages().document).toBeNull();
    });

    it('captures only resident dirty tiles in coordinate-key order', async () => {
        const { source, edit } = tiled();
        await source.readTile(2, 1);
        await source.readTile(0, 2);
        await source.readTile(1, 1);
        source.markDirty(2, 1);
        source.markDirty(0, 2);
        source.markDirty(2, 2);
        const { images, document } = edit.saveImages();
        expect(images.map(image => image.path)).toEqual(['t0_2.png', 't2_1.png']);
        expect(images[0]?.pixels).toEqual(image(T, (i, j) => ground(i, 2 * (T - 1) + j)).pixels);
        expect(document).toBeNull();
    });
});

describe('a heightmap in and out of ground kept as tiles', () => {
    const heightsOf = (img: { width: number; height: number; pixels: Uint8Array }): Float32Array =>
        Float32Array.from({ length: img.width * img.height }, (_, k) => (img.pixels[k * 4]! * 256 + img.pixels[k * 4 + 1]!) / 65535);

    it('exports every tile byte-for-byte even when tiles are evicted during export', async () => {
        const t = tiled(T * T * Float32Array.BYTES_PER_ELEMENT);
        const out = (await t.edit.exportImage('all'))!;
        expect([out.width, out.height]).toEqual([N, N]);
        expect(out.pixels).toEqual(image(N, ground).pixels);
        expect(t.source.stats().evictions).toBe(TILES * TILES - 1);
    });

    it('rejects a full export with an unlisted tile and still allows exporting loaded tiles', async () => {
        const t = tiled(undefined, 'entry');
        await expect(t.edit.exportImage('all')).rejects.toThrow('8 of 9 tiles');
        expect(t.reads).toEqual([]);
        await t.source.readTile(0, 0);
        expect(await t.edit.exportImage('loaded')).toMatchObject({ width: N, height: N });
        expect(t.reads).toEqual(['t0_0.png']);
    });

    it('rejects a full export when a listed height image cannot be read', async () => {
        const t = tiled(undefined, 'image');
        await expect(t.edit.exportImage('all')).rejects.toThrow('t2_2.png');
    });

    it('exports what is loaded at the whole size, the rest from the overview, reading nothing', async () => {
        const t = tiled();
        await t.source.readTile(1, 0);
        await t.source.readTile(2, 1);
        t.reads.length = 0;
        const out = (await t.edit.exportImage('loaded'))!;
        expect(t.reads).toEqual([]);
        expect([out.width, out.height]).toEqual([N, N]);
        const got = heightsOf(out);
        expect(got[3 * N + T - 1 + 3]).toBeCloseTo(ground(T - 1 + 3, 3), 4);
        const off = -SIZE / 2 + 3 * SIZE / (N - 1);
        const fromOverview = (t.source.region(off, off, 1e9, 1) as { heights: Float32Array }).heights[0]! / HEIGHT;
        expect(got[3 * N + 3]).toBeCloseTo(fromOverview, 4);
        expect(await tiled().edit.exportImage('loaded')).toBeNull();
    });

    it('imports onto every tile, or only those in memory, and the overview follows', async () => {
        const flat: Heightfield = { width: 5, height: 5, data: new Float32Array(25).fill(0.25) };
        const all = tiled();
        await all.source.readTile(0, 0);
        const written = all.edit.importImage(flat, 'all').map((i) => i.path);
        expect(written.length).toBe(TILES * TILES + 1);
        expect(all.source.height(-230, -230)).toBeCloseTo(25, 4);
        expect(all.source.overview.data.every((v) => Math.abs(v - 0.25) < 1e-6)).toBe(true);

        const some = tiled();
        await some.source.readTile(0, 0);
        expect(some.edit.importImage(flat, 'loaded').map((i) => i.path)).toEqual(['t0_0.png', 'o.png']);
        expect(some.source.overview.data[0]).toBeCloseTo(0.25, 6);
        expect(some.source.overview.data[80]).not.toBeCloseTo(0.25, 3);
    });

    it.each(['sparse', 'loaded'] as const)('updates exactly the overview samples owned by the %s import', async (scope) => {
        const t = tiled(undefined, 'entry');
        const loaded = [[0, 1], [2, 0]] as const;
        for (const [x, z] of loaded) await t.source.readTile(x, z);
        const ov = t.source.overview, before = ov.data.slice();
        const flat: Heightfield = { width: 2, height: 2, data: new Float32Array(4).fill(0.25) };
        const written = t.edit.importImage(flat, scope === 'sparse' ? 'all' : 'loaded');
        const owns = (x: number, z: number): boolean => scope === 'sparse'
            ? x !== 2 || z !== 2 : loaded.some(([tx, tz]) => x === tx && z === tz);
        const owners = [0, 0, 0, 1, 1, 1, 2, 2, 2];
        const expected = before.map((height, i) => owns(owners[i % 9]!, owners[Math.floor(i / 9)]!) ? 0.25 : height);
        expect(ov.data).toEqual(expected);
        const map = written.at(-1)!;
        expect(map.path).toBe('o.png');
        expect(map.pixels).toEqual(image(9, (x, z) => expected[z * 9 + x]!).pixels);
    });

    it('prepares the import without editing the ground and updates tiles loaded before it is applied', async () => {
        const t = tiled();
        const field: Heightfield = { width: 2, height: 2, data: new Float32Array(4).fill(0.25) };
        const staged = t.edit.prepareImageImport(field, 'all');
        const tile = (await t.source.readTile(0, 0))!;
        expect(tile.field.data[0]).toBeCloseTo(ground(0, 0), 6);
        expect(t.source.overview.data[0]).toBeCloseTo(ground(0, 0), 6);
        expect(t.remade).toHaveLength(0);
        staged.apply();
        expect(tile.field.data[0]).toBeCloseTo(q(0.25), 6);
        expect(t.source.overview.data[0]).toBe(0.25);
        staged.apply();
        expect(t.remade).toHaveLength(1);
    });

    it.each(['all', 'loaded'] as const)('honors the %s scope when a tile read completes after applying the import', async (mode) => {
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        const t = tiled(undefined, undefined, path => path === 't0_0.png' ? blocked : undefined);
        const reading = t.source.readTile(0, 0);
        const resident = (await t.source.readTile(1, 0))!;
        const field: Heightfield = { width: 2, height: 2, data: new Float32Array(4).fill(0.25) };
        const staged = t.edit.prepareImageImport(field, mode);
        expect(t.source.stats().reading).toBe(1);
        staged.apply();
        release();

        const tile = (await reading)!;
        expect(tile.field.data[0]).toBeCloseTo(mode === 'all' ? q(0.25) : ground(0, 0), 6);
        expect(resident.field.data[0]).toBe(0.25);
        expect(t.reads).toEqual(['t0_0.png', 't1_0.png']);
    });

    it('refuses to import over changes not saved', async () => {
        const t = tiled();
        await loadAll(t.source);
        const field = { width: 2, height: 2, data: new Float32Array(4) };
        const staged = t.edit.prepareImageImport(field, 'all');
        t.edit.sculpt(SculptMode.Raise, 0, 0, 30, 0.5, 10);
        expect(() => t.edit.importImage(field, 'all')).toThrow(/save or undo/);
        expect(staged.assertClean).toThrow(/save or undo/);
        expect(staged.apply).toThrow(/save or undo/);
    });
});
