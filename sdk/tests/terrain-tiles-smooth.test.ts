// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { HeightmapFormat, type Heightfield } from '../src/terrain/heightfield';
import { TiledSource, type TerrainImage, type TerrainTilesDocument } from '../src/terrain/tiles';
import { FieldSource } from '../src/terrain/source';

// A large land is tiles, and close to it was facets as one heightmap was: the same curve runs through its samples, across its tiles.
describe('ground kept as tiles, curved between its samples', () => {
    const T = 9, TILES = 4, N = TILES * (T - 1) + 1, SIZE = 640, HEIGHT = 100;
    const wide = (u: number, v: number): number => Math.round((0.5 + 0.3 * Math.sin(u * 9) * Math.cos(v * 7) + 0.1 * Math.sin(u * 31 + v * 17)) * 65535);
    const image = (width: number, height: number, at: (i: number, j: number) => number): TerrainImage => {
        const pixels = new Uint8Array(width * height * 4);
        for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) { const v = at(i, j); pixels.set([v >> 8, v & 255, 0, 255], (j * width + i) * 4); }
        return { width, height, pixels };
    };
    const params = (smooth: boolean) => ({ sizeX: SIZE, sizeZ: SIZE, height: HEIGHT, rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88, smooth });
    const whole: Heightfield = { width: N, height: N, data: Float32Array.from({ length: N * N }, (_, k) => wide((k % N) / (N - 1), Math.floor(k / N) / (N - 1)) / 65535) };
    const world = (smooth: boolean, without: string[] = []) => {
        const files = new Map<string, TerrainImage>();
        const doc: TerrainTilesDocument = { version: 1, tileSamples: T, tilesX: TILES, tilesZ: TILES, format: HeightmapFormat.RedGreen16, overview: 'o.png', tiles: [] };
        for (let tz = 0; tz < TILES; tz++) for (let tx = 0; tx < TILES; tx++) {
            const name = `t${tx}_${tz}.png`;
            files.set(name, image(T, T, (i, j) => wide((tx * (T - 1) + i) / (N - 1), (tz * (T - 1) + j) / (N - 1))));
            doc.tiles.push({ x: tx, z: tz, height: name });
        }
        const overview: Heightfield = { width: 5, height: 5, data: Float32Array.from({ length: 25 }, (_, k) => wide((k % 5) / 4, Math.floor(k / 5) / 4) / 65535) };
        return new TiledSource(doc, params(smooth), overview, null, null, async path =>
            without.some(key => path === `t${key.replace(':', '_')}.png`) ? null : files.get(path) ?? null);
    };
    const all = async (source: TiledSource): Promise<void> => {
        for (let tz = 0; tz < TILES; tz++) for (let tx = 0; tx < TILES; tx++) await source.readTile(tx, tz).catch(() => null);
    };
    const points = Array.from({ length: 400 }, (_, k) => [((k * 0.6180339) % 1 - 0.5) * SIZE, ((k * 0.3247179) % 1 - 0.5) * SIZE] as const);
    const spacing = SIZE / (N - 1);

    it('is the ground one heightmap of the same samples curves, at any point: within a tile, across a seam, at the area\'s edge', async () => {
        const tiled = world(true), field = new FieldSource(whole, params(true), null, null);
        await all(tiled);
        // On a seam and a sample either side, and at the corners.
        const seams = [[-SIZE / 4, 3.3], [-SIZE / 4 + spacing * 0.4, -SIZE / 4 - spacing * 0.7], [0, 0], [-SIZE / 2, -SIZE / 2], [SIZE / 2, SIZE / 2 - 1], [SIZE / 4 - 0.01, 77]] as const;
        for (const [x, z] of [...points, ...seams]) expect(tiled.height(x, z)!).toBeCloseTo(field.height(x, z)!, 3);
        // And it is not the flat ground: between samples the two stand apart somewhere.
        const flat = world(false);
        await all(flat);
        expect(Math.max(...points.map(([x, z]) => Math.abs(tiled.height(x, z)! - flat.height(x, z)!)))).toBeGreaterThan(0.05);
        // On a sample they are the same ground.
        expect(tiled.height(-SIZE / 2 + 5 * spacing, -SIZE / 2 + 11 * spacing)!).toBeCloseTo(flat.height(-SIZE / 2 + 5 * spacing, -SIZE / 2 + 11 * spacing)!, 4);
    });

    it('makes a fine page of the curve and a page at its own samples as it did', async () => {
        const tiled = world(true), flat = world(false), field = new FieldSource(whole, params(true), null, null);
        await all(tiled);
        await all(flat);
        const count = 67;
        const clamp = (v: number) => Math.min(Math.max(v, -SIZE / 2), SIZE / 2);
        for (const [x0, z0, step] of [
            [-40, -40, spacing / 8],
            [-SIZE / 4 - 17.3, -SIZE / 4 - 9.8, spacing / 2.7],
            [SIZE / 2 - 3 * spacing, SIZE / 2 - spacing, spacing / 8],
            [SIZE / 2 + 1, SIZE / 2 + 1, spacing / 8],
            [-SIZE / 2 - 2, -SIZE / 2 - 2, spacing / 8],
        ] as const) {
            const page = await tiled.region(x0, z0, step, count);
            const pointHeights = Float32Array.from(page.heights, (_, k) => {
                const x = clamp(x0 + (k % count) * step), z = clamp(z0 + Math.floor(k / count) * step);
                return tiled.height(x, z)!;
            });
            expect(page.heights).toEqual(pointHeights);
            for (const k of [0, count - 1, count * 33 + 20, count * count - 1]) {
                const x = clamp(x0 + (k % count) * step), z = clamp(z0 + Math.floor(k / count) * step);
                expect(page.heights[k]!).toBeCloseTo(field.height(x, z)!, 3);
            }
        }
        const own = await tiled.region(-SIZE / 2, -SIZE / 2, spacing, N), plain = await flat.region(-SIZE / 2, -SIZE / 2, spacing, N);
        expect([...own.heights]).toEqual([...plain.heights]);
    });

    it.each([1.25, 5.25])('uses the same detailed heights at shared samples with a spacing of %s texels', async stride => {
        const tiled = world(true);
        const x0 = -189.7, z0 = -143.9, step = spacing * stride;
        const count = stride < 2 ? 13 : 7, fineCount = count * 2 - 1;
        const coarse = await tiled.region(x0, z0, step, count);
        const fine = await tiled.region(x0, z0, step / 2, fineCount);
        const shared = Float32Array.from(coarse.heights, (_, k) =>
            fine.heights[2 * Math.floor(k / count) * fineCount + 2 * (k % count)]!);
        expect(coarse.heights).toEqual(shared);
    });

    it.each([false, true])('makes the same curved region when a tile outside the page supplies its slope (overview fallback=%s)', async allowOverview => {
        const cold = world(true), warm = world(true);
        await all(warm);
        const x = -8, z = -85, step = 0.5, count = 9;
        const actual = await cold.region(x, z, step, count, { allowOverview });
        const expected = await warm.region(x, z, step, count);
        expect(actual.heights).toEqual(expected.heights);
        expect(cold.tileAt(2, 1)).toBeDefined();
        expect(cold.tileAt(3, 1)).toBeUndefined();
    });

    it('extrapolates a missing slope dependency while keeping strict reads for the tile under the page', async () => {
        const missing = ['2:1'], tiled = world(true, missing);
        const side = await tiled.region(-8, -85, 0.5, 9);
        const pointHeights = Float32Array.from(side.heights, (_, k) =>
            tiled.height(-8 + (k % 9) * 0.5, -85 + Math.floor(k / 9) * 0.5)!);
        expect(Array.from(side.heights).every(Number.isFinite)).toBe(true);
        expect(side.heights).toEqual(pointHeights);
        await expect(tiled.region(4, -85, 0.5, 9)).rejects.toThrow('could not be read');
        missing.pop();
        tiled.refreshTileImages(ref => ref === 't2_1.png');
        await tiled.readTile(2, 1);
        expect(tiled.takeChangedBounds()).toEqual([[-40, -200, 200, 40]]);
        const recovered = await tiled.region(-8, -85, 0.5, 9);
        expect(recovered.heights).not.toEqual(side.heights);
    });

    it('runs on as the ground was going where the tile beyond is not in memory, and joins flat where the four about a point are not', async () => {
        const tiled = world(true, ['2:1']), flat = world(false, ['2:1']);
        await all(tiled);
        await all(flat);
        // Just inside tile 1:1, beside the missing 2:1: finite, and within the two samples it lies between along x.
        const x = -spacing * 0.5, z = -SIZE / 4 + spacing * 3.5;
        const h = tiled.height(x, z)!;
        expect(Number.isFinite(h)).toBe(true);
        const around = [flat.height(-spacing, z - spacing / 2)!, flat.height(-spacing, z + spacing / 2)!, flat.height(0, z - spacing / 2)!, flat.height(0, z + spacing / 2)!];
        expect(h).toBeGreaterThanOrEqual(Math.min(...around) - 1e-3);
        expect(h).toBeLessThanOrEqual(Math.max(...around) + 1e-3);
        // Inside the missing tile nothing is known, curved or flat.
        expect(tiled.height(spacing * 3, z)).toBe(flat.height(spacing * 3, z));
    });
});
