// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { HeightmapFormat, sampleHeight, type Heightfield } from '../src/terrain/heightfield';
import { TiledSource, parseTerrainTiles, type TerrainImage, type TerrainTilesDocument } from '../src/terrain/tiles';
import { terrainPaintTargets } from '../src/terrain/paintLayers';
import { normalizeLegacyPaint, normalizeLegacyPaintBanks, sampleSplat, sampleSplatPair } from '../src/terrain/paint';
import { makePage, PAGE_SIDE, PAGE_TEXELS } from '../src/terrain/pages';
import { FieldSource, ModifiedSource, type LayerWeights } from '../src/terrain/source';
import { TerrainSurface, TILE_CELLS } from '../src/terrain/surface';
import { coversTerrainTiles } from '../src/terrain/tileDocument';

const T = 9, TILES = 4, N = TILES * (T - 1) + 1, SIZE = 640, HEIGHT = 100;
const ground = (u: number, v: number): number => 0.5 + 0.4 * Math.sin(u * 7) * Math.cos(v * 5);
const params = { sizeX: SIZE, sizeZ: SIZE, height: HEIGHT, rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 };

function image(width: number, height: number, at: (i: number, j: number) => number): TerrainImage {
    const pixels = new Uint8Array(width * height * 4);
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
        const v = Math.round(at(i, j) * 65535);
        pixels.set([v >> 8, v & 255, 0, 255], (j * width + i) * 4);
    }
    return { width, height, pixels };
}

function world(budget?: number) {
    const files = new Map<string, TerrainImage>();
    const doc: TerrainTilesDocument = { version: 1, tileSamples: T, tilesX: TILES, tilesZ: TILES, format: HeightmapFormat.RedGreen16, overview: 'o.png', tiles: [] };
    for (let tz = 0; tz < TILES; tz++) for (let tx = 0; tx < TILES; tx++) {
        const name = `t${tx}_${tz}.png`;
        files.set(name, image(T, T, (i, j) => ground((tx * (T - 1) + i) / (N - 1), (tz * (T - 1) + j) / (N - 1))));
        doc.tiles.push({ x: tx, z: tz, height: name });
    }
    const o = image(5, 5, (i, j) => ground(i / 4, j / 4));
    const overview: Heightfield = { width: 5, height: 5, data: Float32Array.from({ length: 25 }, (_, k) => (o.pixels[k * 4]! * 256 + o.pixels[k * 4 + 1]!) / 65535) };
    const reads: string[] = [];
    const read = async (path: string) => { reads.push(path); return files.get(path) ?? null; };
    return { source: new TiledSource(doc, params, overview, null, null, read, budget), files, reads };
}

const exact = (x: number, z: number): number => {
    const whole: Heightfield = { width: N, height: N, data: Float32Array.from({ length: N * N }, (_, k) => {
        const v = ground((k % N) / (N - 1), Math.floor(k / N) / (N - 1));
        return Math.round(v * 65535) / 65535;
    }) };
    return HEIGHT * sampleHeight(whole, x / SIZE + 0.5, z / SIZE + 0.5);
};

describe('ground kept as tiles', () => {
    it.each([false, true])('encodes shared procedural paint without giving reused arrays to repaint (configured=%s)', async configured => {
        const { source } = world();
        if (configured) source.paintLayout = terrainPaintTargets(['grass', 'dirt', 'snow', 'rock', 'moss'], [
            { name: 'grass', slot: 3, blend: 'weight', info: '', hardness: 0.5, physicalMaterial: '' },
            { name: 'moss', slot: 0, blend: 'alpha', info: '', hardness: 0.5, physicalMaterial: '' },
        ]);
        const region = await source.region(-280, -280, 0.5, PAGE_SIDE);
        const a = region.paintFallbackShared!(-280, -280, 44, 0.6);
        expect(a).toEqual(region.paintFallback!(-280, -280, 44, 0.6));
        expect(region.paintFallbackShared!(-280, -280, 60, 0.3)).toBe(a);
        expect(a).toEqual(region.paintFallback!(-280, -280, 60, 0.3));
        const page = await makePage(source, -280, -280, 32);
        const seen: LayerWeights[] = [];
        const snapshots: number[][] = [];
        const repainted = await makePage(source, -280, -280, 32, (_x, _z, _h, _ny, weights) => {
            if (seen.length < 2) { seen.push(weights); snapshots.push([...weights]); }
            return weights;
        });
        expect(seen[0]).not.toBe(seen[1]);
        expect(seen).toEqual(snapshots);
        expect(repainted.paint).toEqual(page.paint);
        expect(repainted.paint2).toEqual(page.paint2);
    });

    it('samples aligned and mixed-resolution weight maps at texel centers, along rows and between texels', () => {
        const a = { width: 2, height: 2, pixels: Uint8Array.of(10, 20, 30, 40, 50, 60, 70, 80, 110, 120, 130, 140, 150, 160, 170, 180) };
        const b = { width: 2, height: 2, pixels: Uint8Array.from(a.pixels, value => 255 - value) };
        const narrow = { width: 1, height: 2, pixels: Uint8Array.of(0, 4, 12, 0, 55, 33, 11, 255) };
        for (const [u, v, expected] of [[0, 0, 10], [0.25, 0, 20], [1, 0.5, 100], [0.25, 0.5, 70], [-1, 2, 110]] as const) {
            for (const other of [b, narrow]) {
                const both = new Float32Array(12).fill(1);
                const separate = new Float32Array(12).fill(1);
                sampleSplatPair(both, 4, a, both, 8, other, u, v);
                sampleSplat(separate, 4, a, u, v);
                sampleSplat(separate, 8, other, u, v);
                expect(both).toEqual(separate);
                expect(both[4]).toBe(Math.fround(expected / 255));
            }
        }
    });

    it('normalizes a stored weight sample like a point query without changing adjacent samples', () => {
        const first = Float32Array.of(0, 0, 0, 0, 0.123, 0.068, 0.2, 0.123);
        const second = Float32Array.of(0, 0, 0, 0, 0.6, 0, 1 / 255, 0.231);
        const point = [...first.slice(4), ...second.slice(4)];
        expect(normalizeLegacyPaint(point)).toBe(true);
        expect(normalizeLegacyPaintBanks(first, second, 4)).toBe(true);
        expect([...first.slice(4), ...second.slice(4)]).toEqual(point.map(Math.fround));
        expect(normalizeLegacyPaintBanks(first, second, 0)).toBe(false);
        expect([...first.slice(0, 4), ...second.slice(0, 4)]).toEqual(Array(8).fill(0));
    });

    it('keeps unrelated tile paint buffers out of a region and marks mixed samples', async () => {
        const { source, files } = world();
        source.doc.tiles[1]!.splat2 = 'rock.png';
        files.set('rock.png', { width: 1, height: 1, pixels: Uint8Array.of(255, 0, 0, 0) });
        await source.readTile(1, 0);
        const unpainted = await source.region(-300, -300, 1, 3);
        expect(unpainted.paint).toBeUndefined();
        expect(unpainted.paint2).toBeUndefined();
        expect(unpainted.paintMask).toBeUndefined();
        expect(unpainted.paintFallback).toBeDefined();

        const entering = await source.region(-161, -300, 1, 3);
        expect([...entering.paintMask!]).toEqual([0, 1, 1, 0, 1, 1, 0, 1, 1]);
        expect(entering.paint2?.[4]).toBe(1);
        const leaving = await source.region(-1, -300, 1, 3);
        expect([...leaving.paintMask!]).toEqual([1, 0, 0, 1, 0, 0, 1, 0, 0]);
        expect(leaving.paint2?.[0]).toBe(1);
    });

    it('normalizes both legacy paint banks and uses procedural ground where both banks are empty', async () => {
        const { source: base, files } = world();
        const primary = { width: 2, height: 1, pixels: Uint8Array.of(0, 0, 0, 0, 64, 64, 0, 0) };
        const secondary = { width: 2, height: 1, pixels: Uint8Array.of(0, 0, 0, 0, 128, 0, 0, 0) };
        base.doc.tiles[0].splat = 'ground.png';
        base.doc.tiles[0].splat2 = 'extra.png';
        files.set('ground.png', primary);
        files.set('extra.png', secondary);
        files.set(base.doc.tiles[0].height, image(T, T, () => 0));
        const flat = { ...base.overview, data: new Float32Array(base.overview.data.length) };
        const ground = new FieldSource(flat, { ...params, sizeZ: SIZE }, primary, null, undefined, secondary);
        const source = new TiledSource(base.doc, params, flat, primary, secondary, async path => files.get(path) ?? null);
        const x = -SIZE / 2, z = -SIZE / 2;
        expect(ground.paint(x, z, 0, 1)).toEqual([1, 0, 0, 0]);
        expect(source.paint(x, z, 0, 1)).toEqual(ground.paint(x, z, 0, 1));
        expect(source.paint(x + SIZE / 2, z, 0, 1)).toEqual([0.25, 0.25, 0, 0, 0.5, 0, 0, 0]);
        await source.readTile(0, 0);
        expect(source.paint(x, z, 0, 1)).toEqual([1, 0, 0, 0]);
        expect(source.paint(x + SIZE / TILES / 2, z, 0, 1)).toEqual([0.25, 0.25, 0, 0, 0.5, 0, 0, 0]);
        for (const spacing of [1, source.overviewSpacing]) {
            const blank = await source.region(x, z, spacing, 1);
            expect(blank.paintMask?.[0]).toBe(0);
            const mixed = await source.region(x + SIZE / TILES / 2, z, spacing, 1);
            expect([...mixed.paint!, ...mixed.paint2!]).toEqual([0.25, 0.25, 0, 0, 0.5, 0, 0, 0]);
        }
    });

    it('keeps blank overview paint independent of whether a detailed paint map is loaded', async () => {
        const { source: base, files } = world();
        const blank = { width: 1, height: 1, pixels: Uint8Array.of(0, 0, 0, 0) };
        const snow = { width: 1, height: 1, pixels: Uint8Array.of(0, 0, 255, 0) };
        files.set('snow.png', snow);
        base.doc.tiles[0].splat = 'snow.png';
        const flat = { ...base.overview, data: new Float32Array(base.overview.data.length) };
        const source = new TiledSource(base.doc, params, flat, blank, null, async path => files.get(path) ?? null);
        const x = -SIZE / 2;
        const page = () => makePage(source, x, x, source.overviewSpacing * PAGE_TEXELS);
        const before = await page();
        expect([...before.paint.subarray(0, 4)]).toEqual([255, 0, 0, 0]);
        await source.readTile(0, 0);
        expect(source.paint(x, x, 0, 1)).toEqual([0, 0, 1, 0]);
        const after = await page();
        expect(after.paint.findIndex((value, i) => value !== before.paint[i])).toBe(-1);
    });

    it('blends both paint maps between texels consistently in tiles, overviews and a single heightfield', async () => {
        const paint = { width: 2, height: 2, pixels: Uint8Array.of(255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) };
        const extra = { width: 1, height: 2, pixels: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 255) };
        const heights = image(3, 3, () => 0);
        const field = { width: 3, height: 3, data: new Float32Array(9) };
        const area = { ...params, sizeX: 16, sizeZ: 16 };
        const doc: TerrainTilesDocument = {
            version: 1, tileSamples: 3, tilesX: 1, tilesZ: 1, format: HeightmapFormat.RedGreen16, overview: 'overview.png',
            tiles: [{ x: 0, z: 0, height: 'heights.png', splat: 'paint.png', splat2: 'extra.png' }],
        };
        const files = new Map([['heights.png', heights], ['paint.png', paint], ['extra.png', extra]]);
        const tiled = new TiledSource(doc, area, field, paint, extra, async name => files.get(name) ?? null);
        const ground = new FieldSource(field, area, paint, null, undefined, extra);
        const expected = [3 / 16, 1 / 16, 0, 0, 0, 0, 0, 3 / 4];
        const x = -4, z = 4;
        expect(ground.paint(x, z, 0, 1)).toEqual(expected);
        expect(tiled.paint(x, z, 0, 1)).toEqual(expected); // Overview while the tile streams.
        await tiled.readTile(0, 0);
        expect(tiled.paint(x, z, 0, 1)).toEqual(expected);
        for (const spacing of [1, 16]) {
            const region = await tiled.region(x, z, spacing, 1);
            expect([...region.paint!, ...region.paint2!]).toEqual(expected);
        }
    });

    it('uses the physical slope for normals and the first paint on rectangular terrain', async () => {
        const slope = image(3, 3, (_i, j) => j / 2);
        const doc: TerrainTilesDocument = {
            version: 1, tileSamples: 3, tilesX: 1, tilesZ: 1, format: HeightmapFormat.RedGreen16,
            overview: 'overview.png', tiles: [{ x: 0, z: 0, height: 'slope.png' }],
        };
        const overview = { width: 3, height: 3, data: Float32Array.from({ length: 9 }, (_, i) => Math.floor(i / 3) / 2) };
        const source = new TiledSource(doc, { ...params, sizeX: 128, sizeZ: 16, height: 16, rockSlope: 0.2 }, overview,
            null, null, async () => slope);
        const tile = (await source.readTile(0, 0))!;
        for (const z of [-8, -4, 0, 4, 8]) {
            const normal = source.normal(0, z)!;
            expect(normal[1]).toBeCloseTo(Math.SQRT1_2, 4);
            expect(normal[2]).toBeCloseTo(-Math.SQRT1_2, 4);
        }
        source.ensureTileSplats(tile, 0, 0, false);
        const coarse = source.overviewSplats(true, false).a!;
        for (const paint of [tile.splat!, coarse]) {
            expect(paint.pixels[3]).toBe(255);
            expect(paint.pixels[(1 * 3 + 1) * 4 + 3]).toBe(255);
        }
    });

    it('initializes rock paint from the loaded slope while a neighboring tile is still missing', async () => {
        const slope = image(3, 3, (_i, j) => j / 2);
        const doc: TerrainTilesDocument = {
            version: 1, tileSamples: 3, tilesX: 2, tilesZ: 1, format: HeightmapFormat.RedGreen16,
            overview: 'overview.png', tiles: [{ x: 0, z: 0, height: 'loaded.png' }, { x: 1, z: 0, height: 'pending.png' }],
        };
        const overview = { width: 2, height: 2, data: Float32Array.of(0, 0, 1, 1) };
        const source = new TiledSource(doc, { ...params, sizeX: 128, sizeZ: 16, height: 16, rockSlope: 0.2 }, overview,
            null, null, async path => path === 'loaded.png' ? slope : null);
        const tile = (await source.readTile(0, 0))!;
        source.ensureTileSplats(tile, 0, 0, false);
        const edgeRock = (1 * 3 + 2) * 4 + 3;
        expect(tile.splat?.pixels[edgeRock]).toBe(255);
        expect(source.stats()).toMatchObject({ reads: 1, reading: 0 });
    });

    it('reads nothing until a height is asked for, then only the tile under it', async () => {
        const { source, reads } = world();
        expect(reads).toEqual([]);
        expect(source.height(-300, -300)).toBeNull();
        await Promise.resolve(); await new Promise((r) => setTimeout(r, 0));
        expect(reads).toEqual(['t0_0.png']);
        expect(source.height(-300, -300)).toBeCloseTo(exact(-300, -300), 6);
    });

    it('answers a seam from either tile the same as the whole field does', async () => {
        const { source } = world();
        const seam = -SIZE / 2 + (T - 1) * SIZE / (N - 1);
        await source.region(seam - 20, 0, 5, 9);
        for (const x of [seam - 1e-3, seam, seam + 1e-3]) expect(source.height(x, 3)).toBeCloseTo(exact(x, 3), 4);
    });

    it('warms only tiles whose area overlaps a resident tile on an unequal grid', async () => {
        const { source: previous } = world();
        await previous.readTile(1, 1);
        const tiles = Array.from({ length: 6 }, (_, i) => ({ x: i % 3, z: Math.floor(i / 3), height: `tile-${i}.png` }));
        const doc = { ...previous.doc, tilesX: 3, tilesZ: 2, tiles };
        const read = vi.fn(async (_path: string) => image(T, T, () => 0.5));
        const next = new TiledSource(doc, params, previous.overview, null, null, read);
        await next.warmResidentTiles(previous, () => true);
        expect(read.mock.calls.map(([path]) => path)).toEqual(['tile-0.png', 'tile-1.png']);
        const resident = { ...previous.doc, tiles: previous.doc.tiles.filter(tile => tile.x === 1 && tile.z === 1) };
        expect(coversTerrainTiles(resident, { ...doc, tiles: tiles.slice(0, 2) })).toBe(true);
        expect(coversTerrainTiles(resident, { ...doc, tiles: tiles.slice(1, 3) })).toBe(false);
    });

    it('answers point queries on the boundary but leaves ground beyond it to other terrains', async () => {
        const { source, reads } = world();
        const edge = SIZE / 2, inside = -SIZE / 2 + 40;
        const outside = [[-edge - 1, inside], [edge + 1, inside], [inside, -edge - 1], [inside, edge + 1]] as const;
        for (const [x, z] of outside) expect(source.height(x, z)).toBeNull();
        expect(reads).toEqual([]);

        for (const [tx, tz] of [[0, 0], [TILES - 1, 0], [0, TILES - 1]] as const) await source.readTile(tx, tz);
        for (const [x, z] of [[-edge, inside], [edge, inside], [inside, -edge], [inside, edge]] as const) {
            expect(source.height(x, z)).toBeCloseTo(exact(x, z), 6);
            expect(source.normal(x, z)).not.toBeNull();
            expect(source.residentAt(x, z)).toBe(true);
        }
        for (const [x, z] of outside) {
            expect(source.height(x, z)).toBeNull();
            expect(source.normal(x, z)).toBeNull();
            expect(source.residentAt(x, z)).toBe(false);
        }
        // Pages still extend the edge height into their filtering apron.
        const page = await source.region(-edge - 1, inside, 1, 2);
        expect(page.heights[0]).toBeCloseTo(page.heights[1]!, 6);
    });

    it('retains the height and paint of a resident tile at shared edges and corners', async () => {
        const { source: base, files } = world();
        base.doc.tiles[0].splat = 'detail-paint.png';
        files.set('detail-paint.png', { width: 1, height: 1, pixels: Uint8Array.of(0, 0, 255, 0) });
        files.set('t0_0.png', image(T, T, () => 0.8));
        for (const key of ['t1_0.png', 't0_1.png', 't1_1.png']) files.delete(key);
        const overview = { ...base.overview, data: new Float32Array(base.overview.data.length) };
        const source = new TiledSource(base.doc, params, overview, null, null, async path => files.get(path) ?? null);
        await source.readTile(0, 0);
        const seam = -160, interior = -240;
        for (const [x, z] of [[seam, interior], [interior, seam], [seam, seam]] as const) {
            expect(source.height(x, z)).toBeCloseTo(80);
            expect(source.paint(x, z, 80, 1)).toEqual([0, 0, 1, 0]);
            const region = await source.region(x, z, 1, 1, { allowOverview: true });
            expect(region.heights[0]).toBeCloseTo(80);
            expect([...region.paint!]).toEqual([0, 0, 1, 0]);
        }
        const page = await makePage(source, seam - 16, interior, 32);
        const edge = (PAGE_SIDE + PAGE_TEXELS / 2 + 1) * 4;
        expect(page.heights[edge]! * 256 + page.heights[edge + 1]!).toBe(Math.round(0.8 * 65535));
        expect(page.paint[edge + 2]).toBe(255);
        expect(page.heights.slice(edge + 4, edge + 6)).toEqual(Uint8Array.of(0, 0));
        expect(source.height(seam + 0.1, interior)).toBeNull();
        expect(source.normal(seam, interior)).toBeNull();

        const surface = new TerrainSurface(source, 16 / TILE_CELLS);
        expect(surface.height(seam - 0.1, interior)).toBeCloseTo(80);
        const tx = seam / 16, tz = interior / 16;
        expect(surface.tile(tx - 1, tz)?.positions[1]).toBeCloseTo(80);
        expect(surface.tile(tx, tz)).toBeNull();
    });

    it.each([false, true])('uses the authored edge on the first regional read at a sparse tile corner (smooth=%s)', async smooth => {
        const { source: base, files } = world();
        const edge = { ...base.doc.tiles[0]!, splat: 'edge.png' };
        const overview = { ...base.overview, data: new Float32Array(base.overview.data.length) };
        files.set(edge.height, image(T, T, () => 0.8));
        files.set(edge.splat, { width: 1, height: 1, pixels: Uint8Array.of(0, 0, 255, 0) });
        const cold = () => new TiledSource({ ...base.doc, tiles: [edge] }, { ...params, smooth }, overview, null, null,
            async path => files.get(path) ?? null);
        for (const [x, z] of [[-160, -240], [-240, -160], [-160, -160]] as const) {
            const source = cold();
            const region = await source.region(x, z, 0.5, 2, { allowOverview: true });
            expect(region.heights[0]).toBeCloseTo(80);
            expect(region.paint?.slice(0, 4)).toEqual(Float32Array.of(0, 0, 1, 0));
            expect(region.heights[3]).toBe(0);
        }
    });

    it('reports a height tile whose dimensions do not match the manifest grid', async () => {
        const { source, files } = world();
        files.set('t0_0.png', image(8, T, () => 0.5));
        await expect(source.region(-300, -300, 1, 2)).rejects.toThrow('terrain tile 0:0 (t0_0.png) is 8 by 9, not 9 a side');
        expect(source.stats().resident).toBe(0);
    });

    it('builds a visual page from the overview when a tile cannot be read, without inventing collision heights', async () => {
        const { source, files, reads } = world();
        const missing = files.get('t0_0.png')!;
        files.delete('t0_0.png');
        const ground = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 1);
        const page = await makePage(ground, -300, -300, 32);
        expect(page.min).toBeGreaterThan(0);
        expect(source.height(-300, -300)).toBeNull();
        const again = await makePage(ground, -300, -300, 32);
        expect(again.heights).toEqual(page.heights);
        expect(reads).toEqual(['t0_0.png']);

        const seam = await source.region(-180, -300, 16, 7, { allowOverview: true });
        expect(seam.heights[0]).toBeGreaterThan(0);
        expect(seam.heights[6]).toBeCloseTo(exact(-84, -300), 4);
        expect(reads.filter(path => path === 't0_0.png')).toHaveLength(1);

        await expect(source.readTile(0, 0)).rejects.toThrow(/t0_0\.png/);
        files.set('t0_0.png', missing);
        await source.readTile(0, 0);
        expect(source.height(-300, -300)).toBeCloseTo(exact(-300, -300), 6);
        expect(source.takeChangedBounds()).toEqual([[-320, -320, -160, -160]]);
        expect(source.takeChangedBounds()).toBeNull();
    });

    it('retries matching failed tiles without loading untouched tiles', async () => {
        const { source, files, reads } = world();
        const missing = files.get('t0_0.png')!;
        files.delete('t0_0.png');
        const overview = await makePage(source, -300, -300, 32);
        const resident = await source.readTile(1, 0);
        expect(source.takeChangedBounds()).toBeNull();

        files.set('t0_0.png', missing);
        source.refreshTileImages(ref => ref === 't2_0.png');
        expect(reads).toEqual(['t0_0.png', 't1_0.png']);
        source.refreshTileImages(ref => ref === 't0_0.png');
        expect(reads).toEqual(['t0_0.png', 't1_0.png', 't0_0.png']);
        await source.readTile(0, 0);
        const page = await makePage(source, -300, -300, 32);
        expect(page.heights).not.toEqual(overview.heights);
        expect(reads).toHaveLength(3);
        expect(source.tileAt(1, 0)).toBe(resident);
        expect(source.height(-300, -300)).toBeCloseTo(exact(-300, -300), 6);
        expect(source.takeChangedBounds()).toEqual([[-320, -320, -160, -160]]);
    });

    it.each(['height', 'splat', 'splat2'] as const)('keeps pages until an evicted tile can replace its %s', async channel => {
        const { source: base, files } = world();
        const tile = { ...base.doc.tiles[0]!, splat: 'paint.png', splat2: 'paint2.png' };
        const paint = (pixels: number[]) => ({ width: 1, height: 1, pixels: Uint8Array.from(pixels) });
        files.set(tile.splat, paint([255, 0, 0, 0]));
        files.set(tile.splat2, paint([0, 0, 0, 0]));
        const read = vi.fn(async (ref: string) => files.get(ref) ?? null);
        const source = new TiledSource({ ...base.doc, tiles: [tile] }, params, base.overview, null, null, read);
        const before = await makePage(source, -300, -300, 32);

        const budget = source.budget;
        source.budget = 0;
        source.trim();
        source.budget = budget;
        expect(source.stats().resident).toBe(0);
        expect(source.takeChangedBounds()).toBeNull();

        // The cache's render page is still good while a rewrite makes the file briefly unreadable.
        files.delete(tile[channel]);
        source.refreshTileImages(ref => ref === tile[channel]);
        await vi.waitFor(() => expect(source.stats().reading).toBe(0));
        expect(source.stats().resident).toBe(0);
        expect(source.takeChangedBounds()).toBeNull();

        const replacement = channel === 'height' ? image(T, T, () => 0.75) : paint([0, 0, 0, 255]);
        files.set(tile[channel], replacement);
        source.refreshTileImages(ref => ref === tile[channel]);
        expect(source.takeChangedBounds()).toBeNull();
        await vi.waitFor(() => expect(source.stats().resident).toBe(1));
        expect(source.takeChangedBounds()).toEqual([[-320, -320, -160, -160]]);
        expect(source.takeChangedBounds()).toBeNull();

        const after = await makePage(source, -300, -300, 32);
        const bank = channel === 'height' ? 'heights' : channel === 'splat' ? 'paint' : 'paint2';
        expect(after[bank]).not.toEqual(before[bank]);
    });

    it('reloads a changed resident tile while leaving its current detail visible until the replacement is ready', async () => {
        const { source, files, reads } = world();
        const x = -300, z = -300;
        const old = await source.readTile(0, 0);
        const neighbor = await source.readTile(1, 0);
        const original = source.height(x, z);
        files.set('t0_0.png', image(T, T, () => 0.75));
        source.refreshTileImages(ref => ref === 't0_0.png');
        expect(source.height(x, z)).toBe(original);
        expect(source.tileAt(0, 0)).toBe(old);
        await vi.waitFor(() => expect(source.height(x, z)).toBeCloseTo(75, 2));
        expect(source.tileAt(1, 0)).toBe(neighbor);
        expect(source.stats()).toMatchObject({ reads: 3, resident: 2, bytes: 2 * T * T * 4 });
        expect(reads).toEqual(['t0_0.png', 't1_0.png', 't0_0.png']);
        expect(source.takeChangedBounds()).toEqual([[-320, -320, -160, -160]]);
    });

    it('keeps the last working tile through an invalid replacement and reloads its changed paint', async () => {
        const { source: original, files } = world();
        original.doc.tiles[0].splat = 'paint.png';
        const solidPaint = (pixels: number[]) => ({ width: 1, height: 1, pixels: Uint8Array.from(pixels) });
        files.set('paint.png', solidPaint([255, 0, 0, 0]));
        const source = new TiledSource(original.doc, params, original.overview, null, null, async path => files.get(path) ?? null);
        const tile = (await source.readTile(0, 0))!;
        const height = source.height(-300, -300);
        const valid = files.get('t0_0.png')!;
        files.set('t0_0.png', image(T - 1, T, () => 0));
        source.refreshTileImages(ref => ref === 't0_0.png');
        await vi.waitFor(() => expect(source.stats().reading).toBe(0));
        expect(source.height(-300, -300)).toBe(height);
        expect(source.takeChangedBounds()).toBeNull();

        files.set('t0_0.png', valid);
        files.set('paint.png', solidPaint([0, 0, 255, 0]));
        source.refreshTileImages(ref => ref === 'paint.png');
        await vi.waitFor(() => expect(source.paint(-300, -300, height!, 1)).toEqual([0, 0, 1, 0]));
        expect(source.tileAt(0, 0)).toBe(tile);
        expect(source.takeChangedBounds()).toEqual([[-320, -320, -160, -160]]);
    });

    it('does not publish a superseded asset read or overwrite an edit made during a refresh', async () => {
        const { source: original, files } = world();
        let finish: ((image: TerrainImage) => void) | undefined;
        let stall = false;
        const source = new TiledSource(original.doc, params, original.overview, null, null, async path => {
            if (stall) {
                stall = false;
                return new Promise(resolve => { finish = resolve; });
            }
            return files.get(path) ?? null;
        });
        const tile = (await source.readTile(0, 0))!;
        stall = true;
        source.refreshTileImages(ref => ref === 't0_0.png');
        files.set('t0_0.png', image(T, T, () => 0.6));
        source.refreshTileImages(ref => ref === 't0_0.png');
        finish!(image(T, T, () => 0.2));
        await vi.waitFor(() => expect(source.height(-300, -300)).toBeCloseTo(60, 2));
        expect(source.stats().reads).toBe(2);
        expect(source.takeChangedBounds()).toHaveLength(1);

        stall = true;
        source.refreshTileImages(ref => ref === 't0_0.png');
        tile.field.data.fill(0.8);
        source.markDirty(0, 0);
        source.markSaved();
        finish!(image(T, T, () => 0.2));
        await vi.waitFor(() => expect(source.stats().reading).toBe(0));
        expect(source.height(-300, -300)).toBeCloseTo(80, 2);
        expect(source.stats().reads).toBe(2);
        expect(source.takeChangedBounds()).toBeNull();
    });

    it('replaces the overview images without reloading resident detail', async () => {
        const { source: original, files } = world();
        original.doc.overviewSplat = 'overview-paint.png';
        const map = (pixels: number[]) => ({ width: 1, height: 1, pixels: Uint8Array.from(pixels) });
        const source = new TiledSource(original.doc, params, original.overview, map([255, 0, 0, 0]), null,
            async path => files.get(path) ?? null);
        const detail = await source.readTile(0, 0);
        const old = await source.region(-300, -300, 320, 1);
        files.set(source.doc.overview, image(3, 2, () => 0.75));
        files.set('overview-paint.png', map([0, 255, 0, 0]));
        source.refreshTileImages(ref => ref === source.doc.overview);
        expect((await source.region(-300, -300, 640, 1)).heights).toEqual(old.heights);
        await vi.waitFor(async () => {
            const fresh = await source.region(-300, -300, 640, 1);
            expect(fresh.heights[0]).toBeCloseTo(75, 2);
            expect(Array.from(fresh.paint!)).toEqual([0, 1, 0, 0]);
        });
        expect(source.overview).toMatchObject({ width: 3, height: 2 });
        expect(source.tileAt(0, 0)).toBe(detail);
        expect(source.stats().reads).toBe(1);
        expect(source.takeChangedBounds()).toEqual([source.bounds]);
    });

    it('keeps the newest overview through overlapping refreshes and discards reads superseded by an edit', async () => {
        const { source: original, files } = world();
        const path = original.doc.overview;
        let finish: ((pixels: TerrainImage | null) => void) | undefined;
        let pause = false;
        const source = new TiledSource(original.doc, params, original.overview, null, null, async path => {
            if (pause) {
                pause = false;
                return new Promise(resolve => { finish = resolve; });
            }
            return files.get(path) ?? null;
        });
        const refresh = () => source.refreshTileImages(ref => ref === path);
        pause = true;
        refresh();
        files.set(path, image(5, 5, () => 0.6));
        refresh();
        finish!(image(5, 5, () => 0.2));
        await vi.waitFor(() => expect(source.overview.data[0]).toBeCloseTo(0.6));
        expect(source.takeChangedBounds()).toEqual([source.bounds]);

        pause = true;
        refresh();
        source.overview.data.fill(0.8);
        source.markOverviewDirty();
        source.markSaved();
        finish!(image(5, 5, () => 0.2));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(source.overview.data[0]).toBeCloseTo(0.8);
        expect(source.takeChangedBounds()).toBeNull();

        files.delete(path);
        refresh();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(source.overview.data[0]).toBeCloseTo(0.8);
        expect(source.takeChangedBounds()).toBeNull();
    });

    it('retries a pending read that fails after the tile file has changed', async () => {
        const { source, files, reads } = world();
        const missing = files.get('t0_0.png')!;
        files.delete('t0_0.png');
        const overview = makePage(source, -300, -300, 32);
        expect(reads).toEqual(['t0_0.png']);

        files.set('t0_0.png', missing);
        source.refreshTileImages(ref => ref === 't0_0.png');
        await overview;
        await vi.waitFor(() => expect(source.stats().resident).toBe(1));
        expect(source.height(-300, -300)).toBeCloseTo(exact(-300, -300), 6);
        expect(reads).toEqual(['t0_0.png', 't0_0.png']);
        expect(source.takeChangedBounds()).toEqual([[-320, -320, -160, -160]]);
    });

    it('keeps all tiles needed by a region until its fine samples have been copied', async () => {
        const oneTile = T * T * 4;
        const { source } = world(oneTile);
        const region = await source.region(-210, -300, 16, 7);
        for (let x = 0; x < 7; x++) expect(region.heights[x]).toBeCloseTo(exact(-210 + x * 16, -300), 4);
        expect(source.stats().resident).toBe(1);
    });

    it('makes a page as coarse as the overview from it alone, and a finer one from the tiles it covers', async () => {
        const { source, reads } = world();
        const coarse = source.region(-320, -320, 160, 5);
        expect(coarse).not.toBeInstanceOf(Promise);
        expect(reads).toEqual([]);
        const fine = await source.region(-320, -320, 30, 9);
        expect(reads.sort()).toEqual(['t0_0.png', 't1_0.png', 't0_1.png', 't1_1.png'].sort());
        expect(fine.heights[0]).toBeCloseTo(exact(-320, -320), 4);
        expect(source.region(-320, -320, 30, 9)).not.toBeInstanceOf(Promise);
    });

    it('retains detailed heights and paint while either axis is finer than a rectangular overview', async () => {
        const doc: TerrainTilesDocument = { version: 1, tilesX: 1, tilesZ: 1, tileSamples: T,
            format: HeightmapFormat.RedGreen16, overview: 'overview.png', tiles: [{ x: 0, z: 0, height: 'detail.png', splat: 'detail-paint.png' }] };
        const overview = { width: 5, height: 3, data: new Float32Array(15) };
        const overviewPaint = { width: 1, height: 1, pixels: Uint8Array.of(0, 255, 0, 0) };
        const detailPaint = { width: 1, height: 1, pixels: Uint8Array.of(0, 0, 255, 0) };
        const reads = vi.fn(async (path: string) => path === 'detail.png' ? image(T, T, (_i, j) => j / (T - 1)) : detailPaint);
        const source = new TiledSource(doc, { ...params, sizeX: 64, sizeZ: 128 }, overview, overviewPaint, null, reads);
        expect(source.overviewSpacing).toBe(16);

        const coarse = source.region(-24, -48, 64, 2);
        expect(coarse).not.toBeInstanceOf(Promise);
        expect(reads).not.toHaveBeenCalled();
        const fallback = await coarse;
        expect(fallback.heights).toEqual(new Float32Array(4));
        expect(Array.from(fallback.paint!.subarray(0, 4))).toEqual([0, 1, 0, 0]);

        const detail = await source.region(-24, -48, 16, 2);
        for (const [i, height] of detail.heights.entries()) expect(height).toBeCloseTo(i < 2 ? 12.5 : 25, 3);
        expect(Array.from(detail.paint!.subarray(0, 4))).toEqual([0, 0, 1, 0]);
        expect(reads.mock.calls.flat().sort()).toEqual(['detail-paint.png', 'detail.png']);
    });

    it('uses a standalone second paint map in overview, detailed pages and point queries', async () => {
        const { source: base, files } = world();
        const overlay = (alpha: number): TerrainImage => ({ width: 2, height: 2,
            pixels: Uint8Array.from([alpha, 0, 0, 0, alpha, 0, 0, 0, alpha, 0, 0, 0, alpha, 0, 0, 0]) });
        base.doc.tiles[0].splat2 = 'detail-paint.png';
        files.set('detail-paint.png', overlay(192));
        const source = new TiledSource(base.doc, params, base.overview, null, overlay(64), async path => files.get(path) ?? null);
        const names = ['grass', 'dirt', 'snow', 'rock', 'trail'];
        source.paintLayout = terrainPaintTargets(names, [
            { name: 'trail', slot: 4, blend: 'alpha', info: '', physicalMaterial: '', hardness: 0.5 },
        ]);
        const x = -300, z = -300;
        const overview = await source.region(x, z, source.overviewSpacing, 1);
        expect(overview.paint?.[0]).toBeCloseTo(191 / 255);
        expect(overview.paint2?.[0]).toBeCloseTo(64 / 255);
        expect(source.paint(x, z, 0, 1)[4]).toBeCloseTo(64 / 255);
        expect((await makePage(source, x, z, source.overviewSpacing * PAGE_TEXELS)).paint2[0]).toBe(64);

        const detail = await source.region(x, z, 1, 1);
        expect(detail.paint?.[0]).toBeCloseTo(63 / 255);
        expect(detail.paint2?.[0]).toBeCloseTo(192 / 255);
        expect(source.paint(x, z, 0, 1)[4]).toBeCloseTo(192 / 255);
        expect((await makePage(source, x, z, 32)).paint2[0]).toBe(192);
    });

    it('composites each overview sample like a point query across both paint banks', async () => {
        const { source: base } = world();
        const primary = { width: 2, height: 2, pixels: Uint8Array.of(0, 255, 0, 0, 0, 0, 0, 0, 0, 32, 128, 0, 255, 0, 0, 0) };
        const secondary = { width: 2, height: 2, pixels: Uint8Array.of(128, 0, 0, 0, 0, 0, 0, 0, 64, 192, 0, 0, 0, 255, 0, 0) };
        const source = new TiledSource(base.doc, params, base.overview, primary, secondary, async () => null);
        const names = ['grass', 'dirt', 'snow', 'rock', 'mud', 'trail'];
        source.paintLayout = terrainPaintTargets(names, names.slice(4).map((name, i) => ({
            name, slot: 5 - i, blend: 'alpha', info: '', physicalMaterial: '', hardness: 0.5,
        })));
        const start = -SIZE / 2, spacing = source.overviewSpacing, count = base.overview.width;
        const region = await source.region(start, start, spacing, count);
        for (let z = 0; z < count; z++) for (let x = 0; x < count; x++) {
            const at = (z * count + x) * 4;
            const point = Float32Array.from(source.paint(start + x * spacing, start + z * spacing, 0, 1));
            expect(region.paint?.slice(at, at + 4)).toEqual(point.slice(0, 4));
            expect(region.paint2?.slice(at, at + 4)).toEqual(point.slice(4, 8));
        }
    });

    it.each([0, 255])('keeps procedural paint beside a tile whose authored snow weight is %i', async snow => {
        const { source: base, files } = world();
        base.doc.tiles[0].splat = 'paint.png';
        files.set('paint.png', { width: 2, height: 2, pixels: Uint8Array.from({ length: 16 }, (_, i) => i % 4 === 2 ? snow : 0) });
        for (const tile of base.doc.tiles.slice(0, 2)) files.set(tile.height, image(T, T, () => 0.72));
        const source = new TiledSource(base.doc, params, base.overview, null, null, async path => files.get(path) ?? null);
        source.paintLayout = terrainPaintTargets(['grass', 'dirt', 'snow', 'rock']);
        const x = -192, z = -300;
        const page = await makePage(source, x, z, PAGE_TEXELS);
        const bytes = (i: number) => [...page.paint.slice((PAGE_SIDE + i) * 4, (PAGE_SIDE + i + 1) * 4)];
        expect(bytes(1)).toEqual([255 - snow, 0, snow, 0]);
        const unpaintedX = x + 40;
        const expected = source.paint(unpaintedX, z, source.height(unpaintedX, z)!, 1).slice(0, 4).map(w => Math.round(w * 255));
        expect(expected[1]).toBeGreaterThan(0);
        expect(bytes(41)).toEqual(expected);
    });

    it('lets go of the least recently used tiles past its budget, and reads them again when asked', async () => {
        const one = T * T * 4;
        const { source, reads } = world(one * 2);
        for (const x of [-300, -140, 20]) await source.region(x, -300, 1, 2);
        expect(source.stats()).toMatchObject({ resident: 2, evictions: 1, bytes: one * 2 });
        reads.length = 0;
        await source.region(-300, -300, 1, 2);
        expect(reads).toEqual(['t0_0.png']);
    });

    it('keeps to a budget lowered after it was made, as a quality level changing hands it one', async () => {
        const one = T * T * 4;
        const { source } = world();
        for (const x of [-300, -140, 20]) await source.region(x, -300, 1, 2);
        expect(source.stats().resident).toBe(3);
        source.budget = one;
        await source.region(180, -300, 1, 2);
        expect(source.stats()).toMatchObject({ resident: 1, bytes: one });
    });

    it('requires in-grid, unique tiles with named heights', () => {
        const doc = { version: 1, tileSamples: 9, tilesX: 1, tilesZ: 1, overview: 'o.png', tiles: [{ x: 0, z: 0, height: 'a.png' }] };
        expect(parseTerrainTiles(doc).tiles).toHaveLength(1);
        expect(() => parseTerrainTiles({ ...doc, tiles: [{ x: 1, z: 0, height: 'a.png' }] })).toThrow(/outside/);
        expect(() => parseTerrainTiles({ ...doc, tiles: [doc.tiles[0], doc.tiles[0]] })).toThrow(/twice/);
        expect(() => parseTerrainTiles({ ...doc, tiles: [{ x: 0, z: 0, height: '' }] })).toThrow(/names no heights/);
    });

    it('rejects invalid paint image references and unsupported height formats', () => {
        const doc = { version: 1, tileSamples: 9, tilesX: 1, tilesZ: 1, overview: 'o.png', tiles: [{ x: 0, z: 0, height: 'a.png' }] };
        expect(() => parseTerrainTiles({ ...doc, overviewSplat: 42 })).toThrow(/overviewSplat/);
        expect(() => parseTerrainTiles({ ...doc, tiles: [{ ...doc.tiles[0], splat2: { path: 'paint.png' } }] })).toThrow(/tile 0:0.*splat2/);
        expect(() => parseTerrainTiles({ ...doc, format: 2 })).toThrow(/heightmap format/);
        expect(parseTerrainTiles({ ...doc, overviewSplat: null, overviewSplat2: '' }).format).toBe(HeightmapFormat.RedGreen16);
    });
});
