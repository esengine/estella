// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { Transform } from '../src/ecs/component';
import { createMockModule } from './mocks/wasm';
import { setWorldUnitsPerMeter, REFERENCE_UNITS_PER_METER } from '../src/ecs/worldUnits';
import { Terrain, TerrainExtent, TerrainPlugin, TerrainsRes, paintWeights } from '../src/terrain/terrainPlugin';
import {
    noiseProvider, ProviderSource, registerTerrainProvider, TerrainUnavailable, type TerrainProvider, type TerrainRegion,
} from '../src/terrain/provider';
import { makePage, PAGE_SIDE, PAGE_TEXELS, PATCH_CELLS, type PageImage } from '../src/terrain/pages';
import { flattenModifier, ModifiedSource, type NoiseParams, type TerrainSource } from '../src/terrain/source';
import { terrainNormal } from '../src/terrain/heightfield';
import { TerrainSurface } from '../src/terrain/surface';

// These scenes are written in metres: a project of one unit a metre, so the Terrain's own defaults are metres beside them.
beforeAll(() => setWorldUnitsPerMeter(1));
afterAll(() => setWorldUnitsPerMeter(REFERENCE_UNITS_PER_METER));

const params: NoiseParams = { seed: 7, frequency: 3, octaves: 5, persistence: 0.5, ridged: 0.35, warp: 0.3, erosion: 1, sizeX: 2000, height: 300,
    rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 };
const paint = (h: number, ny: number) => paintWeights(h / 300, ny, params);
const ground = (provider: TerrainProvider, ox = 0, oz = 0, version = 1) => new ProviderSource(provider, 'planet-a', 7, version, ox, oz, 1, paint);

/** A provider of its own, as a game's generator would be: a function of the world position and the version, answering later. */
const terraced: TerrainProvider = {
    id: 'test:terraces',
    versions: [1, 2],
    range: () => [0, 100],
    sample(r: TerrainRegion) {
        const heights = new Float32Array(r.count * r.count);
        for (let j = 0; j < r.count; j++) for (let i = 0; i < r.count; i++) {
            const x = r.x0 + i * r.spacing, z = r.z0 + j * r.spacing;
            heights[j * r.count + i] = r.version === 1 ? 50 + 20 * Math.sin(x * 0.01) * Math.cos(z * 0.013) : 10;
        }
        return Promise.resolve({ heights });
    },
};

const heightOf = (page: PageImage, i: number, j: number): number => {
    const k = (j * PAGE_SIDE + i) * 4;
    return page.heights[k]! * 256 + page.heights[k + 1]!;
};

describe('ground from a provider', () => {
    it.each([
        { infinite: false, bulk: false }, { infinite: false, bulk: true },
        { infinite: true, bulk: false }, { infinite: true, bulk: true },
    ])('preserves plane normals and slope paint through the page border (infinite: $infinite, region: $bulk)', async ({ infinite, bulk }) => {
        const lo = infinite ? -33 : -31.75, hi = -lo;
        const clamp = (p: number) => Math.max(lo, Math.min(hi, p));
        const height = (x: number, z: number) => clamp(x) + clamp(z) - 2 * lo;
        const source: TerrainSource = {
            infinite, bounds: infinite ? null : [lo, lo, hi, hi], minHeight: 0, maxHeight: 2 * (hi - lo), height,
            normal: () => null, paint: (_x, _z, _h, ny) => ny < 0.6 ? [0, 0, 0, 1] : [1, 0, 0, 0],
            region: bulk ? (x, z, step, side) => ({
                heights: Float32Array.from({ length: side * side }, (_, i) => height(x + i % side * step, z + Math.floor(i / side) * step)),
            }) : undefined,
        };
        const page = await makePage(source, -32, -32, 64);
        const normal = 128 - Math.round(127 / Math.sqrt(3));
        for (const j of [0, 1, 2, PAGE_SIDE >> 1, PAGE_SIDE - 2, PAGE_SIDE - 1]) {
            for (const i of [0, 1, 2, PAGE_SIDE >> 1, PAGE_SIDE - 2, PAGE_SIDE - 1]) {
                const offset = (j * PAGE_SIDE + i) * 4;
                expect([...page.heights.subarray(offset + 2, offset + 4)]).toEqual([normal, normal]);
                expect([...page.paint.subarray(offset, offset + 4)]).toEqual([0, 0, 0, 255]);
            }
        }
    });

    it('reports the slope of a linear heightmap all the way to its borders', () => {
        const field = { width: 2, height: 2, data: Float32Array.of(0, 0.5, 0.5, 1) };
        const up = 1 / Math.sqrt(3);
        const slope = [-up, up, -up];
        for (const u of [0, 0.125, 1]) for (const v of [0, 0.875, 1]) {
            expect(terrainNormal(field, u, v, 16, 16, 32)).toEqual(slope);
        }
    });

    it('is the same for the same world, seed, version and position', () => {
        const a = ground(noiseProvider(() => params)), b = ground(noiseProvider(() => params));
        for (const [x, z] of [[0, 0], [12345.5, -9876.25], [-77777, 31415]] as const) expect(a.height(x, z)).toBe(b.height(x, z));
    });

    it('is the same ground under two terrains placed apart: positions are the world\'s, not the terrain\'s', () => {
        const here = ground(noiseProvider(() => params), 0, 0), there = ground(noiseProvider(() => params), 5000, -3000);
        expect(there.height(100, 200)).toBe(here.height(5100, -2800));
    });

    it('fails, rather than growing other ground, for a version its provider does not have', () => {
        expect(() => ground(noiseProvider(() => params), 0, 0, 2)).toThrow(TerrainUnavailable);
    });

    it('shares every sample of an edge between two neighbouring pages, whichever is made first', () => {
        const src = ground(noiseProvider(() => params));
        const size = 64;
        const west = makePage(src, 0, 0, size) as PageImage, east = makePage(src, size, 0, size) as PageImage;
        const eastFirst = makePage(src, size, 0, size) as PageImage, westAfter = makePage(src, 0, 0, size) as PageImage;
        for (let j = 0; j < PAGE_SIDE; j++) {
            // The west page's far edge (its sample PAGE_TEXELS past the border) is the east page's near edge (its first past the border).
            expect(heightOf(west, PAGE_TEXELS + 1, j)).toBe(heightOf(east, 1, j));
            // The normals there are made from the same samples on both sides.
            const kw = (j * PAGE_SIDE + PAGE_TEXELS + 1) * 4, ke = (j * PAGE_SIDE + 1) * 4;
            expect(west.heights[kw + 2]).toBe(east.heights[ke + 2]);
            expect(west.heights[kw + 3]).toBe(east.heights[ke + 3]);
        }
        expect(Array.from(eastFirst.heights)).toEqual(Array.from(east.heights));
        expect(Array.from(westAfter.heights)).toEqual(Array.from(west.heights));
    });

    it('agrees between a coarse page and a fine one where their samples meet', () => {
        const src = ground(noiseProvider(() => params));
        const coarse = makePage(src, 0, 0, 128) as PageImage, fine = makePage(src, 0, 0, 64) as PageImage;
        // Every second sample of the fine page is a sample of the coarse one.
        for (let k = 0; k <= PAGE_TEXELS; k += 2) expect(heightOf(fine, 1 + k, 1)).toBe(heightOf(coarse, 1 + k / 2, 1));
    });

    it('encodes upper layers from a provider that supplies only the second paint bank', async () => {
        const source = ground({ ...terraced, async sample({ count }) {
            const heights = new Float32Array(count * count).fill(50);
            const paint2 = new Float32Array(count * count * 4);
            for (let i = 0; i < paint2.length; i += 4) paint2[i] = 0.75;
            return { heights, paint2 };
        } });
        const seen: number[][] = [];
        const page = await makePage(source, 0, 0, 64, (_x, _z, _h, _ny, weights) => {
            if (seen.length === 0) seen.push([...weights]);
            return weights;
        });
        expect(seen[0]).toEqual([0, 0, 0, 0, 0.75, 0, 0, 0]);
        expect([...page.paint.slice(0, 4)]).toEqual([0, 0, 0, 0]);
        expect([...page.paint2.slice(0, 4)]).toEqual([191, 0, 0, 0]);
    });

    it.each(['first', 'second', 'both'] as const)('encodes %s paint banks identically with or without a repaint', async banks => {
        const source = ground({ ...terraced, sample({ count }) {
            const heights = Float32Array.from({ length: count * count }, (_, i) => i % 100);
            const paint = Float32Array.from({ length: heights.length * 4 }, (_, i) => (i % 9 - 1) / 6);
            const paint2 = Float32Array.from({ length: heights.length * 4 }, (_, i) => (i % 7 - 1) / 4);
            return { heights, paint: banks === 'second' ? undefined : paint, paint2: banks === 'first' ? undefined : paint2 };
        } });
        const direct = await makePage(source, 0, 0, 64);
        const repainted = await makePage(source, 0, 0, 64, (_x, _z, _h, _ny, weights) => weights);
        expect(direct).toEqual(repainted);
    });

    it('takes a game\'s own provider, which may answer later, and keeps its versions apart', async () => {
        registerTerrainProvider(terraced);
        const v1 = new ProviderSource(terraced, 'planet-b', 1, 1, 0, 0, 1, paint);
        const v2 = new ProviderSource(terraced, 'planet-b', 1, 2, 0, 0, 1, paint);
        const p1 = makePage(v1, 0, 0, 64), p2 = makePage(v2, 0, 0, 64);
        expect(p1).toBeInstanceOf(Promise);
        const [a, b] = await Promise.all([p1, p2]);
        expect(a.max).toBeGreaterThan(b.max);
        // A point is answered once its tile has come in.
        expect(v1.height(10, 10)).toBeNull();
        await new Promise((r) => setTimeout(r, 0));
        expect(v1.height(10, 10)).toBeCloseTo(50 + 20 * Math.sin(0.1) * Math.cos(0.13), 3);
    });
});

describe('a Terrain with no renderer (a server)', () => {
    const boot = (): App => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.addPlugin(new TerrainPlugin());
        return app;
    };
    const settle = async (app: App) => { for (let i = 0; i < 4; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); } };

    it('answers the height of ground without end, the same as the provider', async () => {
        const app = boot();
        const e = app.world.spawn();
        app.world.insert(e, Transform, {});
        app.world.insert(e, Terrain, { ...Terrain._default, extent: TerrainExtent.Infinite, ...params });
        await settle(app);
        const terrains = app.getResource(TerrainsRes);
        expect(terrains.status(e)).toEqual({ state: 'ready' });
        // On a lattice node the surface is the provider's sample itself.
        expect(terrains.heightAt(322, -654)).toBeCloseTo(ground(noiseProvider(() => params)).height(322, -654)!, 6);
    });

    it('samples many points as heightAt answers each, the terrains read once', async () => {
        const app = boot();
        const area = (x: number) => {
            const e = app.world.spawn();
            app.world.insert(e, Transform, { position: { x, y: 20, z: 0 }, worldPosition: { x, y: 20, z: 0 } });
            app.world.insert(e, Terrain, { ...Terrain._default, ...params, erosion: 0, sizeX: 1000, sizeZ: 1000, resolution: 257, cellSize: 2 });
            return e;
        };
        const near = area(0);
        area(2000);
        await settle(app);
        const terrains = app.getResource(TerrainsRes);
        const sample = terrains.heightSampler();
        let hits = 0, misses = 0;
        for (let x = -700; x <= 2700; x += 37) {
            for (let z = -600; z <= 600; z += 41) {
                const want = terrains.heightAt(x, z);
                expect(sample(x, z)).toBe(want);
                expect(terrains.sampleAt(x, z)).toEqual(want === null ? null : { height: want, normal: terrains.normalAt(x, z) });
                if (want === null) misses++; else hits++;
            }
        }
        // Both terrains and the ground between and round them were sampled, not one of them alone.
        expect(hits).toBeGreaterThan(200);
        expect(misses).toBeGreaterThan(200);
        expect(terrains.heightSampler(near)(2000, 0)).toBeNull();
    });

    it('fails, and answers nothing, when its provider is not registered or its version is gone', async () => {
        const app = boot();
        const missing = app.world.spawn(), old = app.world.spawn();
        for (const e of [missing, old]) app.world.insert(e, Transform, {});
        app.world.insert(missing, Terrain, { ...Terrain._default, extent: TerrainExtent.Infinite, provider: 'test:nowhere' });
        app.world.insert(old, Terrain, { ...Terrain._default, extent: TerrainExtent.Infinite, generatorVersion: 9 });
        await settle(app);
        const terrains = app.getResource(TerrainsRes);
        expect(terrains.status(missing)!.state).toBe('failed');
        expect(terrains.status(old)!.state).toBe('failed');
        expect(terrains.status(old)!.reason).toMatch(/version 9/);
        expect(terrains.heightAt(0, 0)).toBeNull();
    });

    it('reads an area with no heightmap from its provider where it stands, so areas side by side are one ground', async () => {
        const app = boot();
        const area = (x: number) => {
            const e = app.world.spawn();
            app.world.insert(e, Transform, { position: { x, y: 0, z: 0 }, worldPosition: { x, y: 0, z: 0 } });
            app.world.insert(e, Terrain, { ...Terrain._default, ...params, erosion: 0, sizeX: 1000, sizeZ: 1000, resolution: 257, cellSize: 2 });
            return e;
        };
        const west = area(-500), east = area(500);
        const endless = app.world.spawn();
        app.world.insert(endless, Transform, { position: { x: 0, y: 0, z: 9000 }, worldPosition: { x: 0, y: 0, z: 9000 } });
        await settle(app);
        const terrains = app.getResource(TerrainsRes);
        expect(terrains.status(west)!.state).toBe('ready');
        expect(terrains.status(east)!.state).toBe('ready');
        // Either side of the seam, and the same ground the provider gives there without end (its hills spread over the areas' size).
        const noise = ground(noiseProvider(() => ({ ...params, erosion: 0, sizeX: 1000 })));
        for (const z of [-300, 0, 220]) {
            const a = terrains.heightAt(-0.001, z)!, b = terrains.heightAt(0.001, z)!;
            expect(Math.abs(a - b)).toBeLessThan(0.5);
            expect(a).toBeCloseTo(noise.height(0, z)!, -1);
        }
    });

    it('stands on the same world ground when it is moved', async () => {
        const app = boot();
        const e = app.world.spawn();
        app.world.insert(e, Transform, { position: { x: 0, y: 0, z: 0 }, worldPosition: { x: 0, y: 0, z: 0 } });
        app.world.insert(e, Terrain, { ...Terrain._default, extent: TerrainExtent.Infinite, ...params });
        await settle(app);
        const terrains = app.getResource(TerrainsRes);
        const before = terrains.heightAt(1234, -566)!;
        app.world.insert(e, Transform, { position: { x: 700, y: 0, z: -300 }, worldPosition: { x: 700, y: 0, z: -300 } });
        await settle(app);
        expect(terrains.heightAt(1234, -566)).toBeCloseTo(before, 6);
    });

    it('fails an area with no heightmap whose provider has not the version asked for', async () => {
        const app = boot();
        const e = app.world.spawn();
        app.world.insert(e, Transform, {});
        app.world.insert(e, Terrain, { ...Terrain._default, generatorVersion: 4 });
        await settle(app);
        expect(app.getResource(TerrainsRes).status(e)!.reason).toMatch(/version 4/);
    });

    it('fails when its heightmap cannot be read, instead of growing noise in its place', async () => {
        const app = boot();
        const e = app.world.spawn();
        app.world.insert(e, Transform, {});
        app.world.insert(e, Terrain, { ...Terrain._default, heightmap: 'assets/missing.png' });
        await settle(app);
        const terrains = app.getResource(TerrainsRes);
        expect(terrains.status(e)!.state).toBe('failed');
        expect(terrains.status(e)!.reason).toMatch(/heightmap/);
        expect(terrains.heightAt(0, 0)).toBeNull();
    });
});

describe('modifiers on the ground', () => {
    it('extends modified edge heights into bounded page padding for both regional and point sampling', async () => {
        const clamp = (value: number) => Math.max(0, Math.min(8, value));
        const base: TerrainSource = {
            infinite: false, bounds: [0, 0, 8, 8], minHeight: 0, maxHeight: 8,
            height: (x, z) => x >= 0 && z >= 0 && x <= 8 && z <= 8 ? x : null,
            normal: () => null, paint: (_x, _z, _h, ny) => ny > 0.99 ? [1, 0, 0, 0] : [0, 0, 0, 1],
        };
        const origin = { x: 100, y: 20, z: -30 };
        const flatten = () => [flattenModifier('plot', { type: 'circle', x: 104, z: -26, radius: 6 }, 34, 0)];
        const point = new ModifiedSource(base, flatten, origin, 1);
        const region = new ModifiedSource({
            ...base,
            async region(x, _z, step, side) {
                return { heights: Float32Array.from({ length: side * side }, (_, i) => clamp(x + (i % side) * step)) };
            },
        }, flatten, origin, 1);
        const surface = new TerrainSurface(region, 1);
        expect(surface.height(0, 4)).toBe(14);
        expect(surface.raycast(0, 20, 4, 0, -1, 0, 20)?.point).toEqual([0, 14, 4]);
        const actual = await makePage(region, 0, 0, 8);
        const expected = await makePage(point, 0, 0, 8);
        for (const image of ['heights', 'paint', 'paint2'] as const) {
            expect(actual[image].findIndex((value, i) => value !== expected[image][i]), image).toBe(-1);
        }
        expect([actual.min, actual.max]).toEqual([14, 14]);
        // This request is outside the modifier's bounds until its samples are clamped to the terrain.
        const padded = await region.region!(-3, 2, 1, 3);
        expect([...padded.heights]).toEqual(new Array(9).fill(14));
    });

    it('applies intersecting modifiers in order in a region and uses the full height range', async () => {
        const base: TerrainSource = {
            infinite: true, bounds: null, minHeight: 0, maxHeight: 40,
            height: () => 10, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
            region: async (_x, _z, _step, count) => ({ heights: new Float32Array(count * count).fill(10) }),
        };
        const source = new ModifiedSource(base, () => [
            { id: 'raise', bounds: [100, -15, 101, -13], apply: (_x, _z, h) => h + 6 },
            { id: 'steepen', bounds: [101, -15, 102, -13], apply: (_x, _z, h) => 130 + (h - 130) * 3 },
            { id: 'elsewhere', bounds: [1000, 1000, 1001, 1001], heights: [150, 175], apply: () => 175 },
        ], { x: 100, y: 130, z: -15 }, 1);
        const sampled = await source.region!(0, 0, 1, 3);
        expect([...sampled.heights]).toEqual([16, 45, 30, 16, 45, 30, 16, 45, 30]);
        for (let i = 0; i < sampled.heights.length; i++) expect(sampled.heights[i]).toBe(source.height(i % 3, Math.floor(i / 3)));
    });

    const boot = (): App => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.addPlugin(new TerrainPlugin());
        return app;
    };
    const settle = async (app: App) => { for (let i = 0; i < 4; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); } };

    it.each([0, 1])('refreshes the level %i page when a modifier touches its edge sample outside the patch', async level => {
        const app = boot();
        const entity = app.world.spawn();
        const origin = { x: 200, y: 0, z: -37 };
        app.world.insert(entity, Transform, { position: origin, worldPosition: origin });
        app.world.insert(entity, Terrain, { ...Terrain._default, ...params, extent: TerrainExtent.Infinite, cellSize: 2 });
        await settle(app);
        const terrains = app.getResource(TerrainsRes);
        const { source, table } = terrains.built_.get(entity)!;
        const key = `${level}:-1:0`, far = `${level}:-2:0`;
        const size = PATCH_CELLS * 2 * 2 ** level, step = size / PAGE_TEXELS;
        const before = await makePage(source!, -size, 0, size);
        table.claim(key, before.min, before.max);
        table.claim(far, before.min, before.max);
        if (level === 1) table.claim('0:-1:0', before.min, before.max);
        const z = step * 10;
        const xWorld = origin.x + step, zWorld = origin.z + z;
        terrains.setModifier({ id: 'berm', bounds: [xWorld, zWorld, xWorld, zWorld], apply: () => 280 });
        const after = await makePage(source!, -size, 0, size);
        const seam = (11 * PAGE_SIDE + PAGE_TEXELS + 1) * 4;
        expect(after.heights[seam + 2]).not.toBe(before.heights[seam + 2]);
        expect(table.isStale(key)).toBe(true);
        expect(table.isStale(far)).toBe(false);
        if (level === 1) expect(table.isStale('0:-1:0')).toBe(false);
    });

    it('level a plot for every reader, blend back at its edge, and leave the ground as it was when taken off', async () => {
        const app = boot();
        const e = app.world.spawn();
        app.world.insert(e, Transform, { position: { x: 0, y: 0, z: 0 }, worldPosition: { x: 0, y: 0, z: 0 } });
        app.world.insert(e, Terrain, { ...Terrain._default, extent: TerrainExtent.Infinite, ...params });
        await settle(app);
        const terrains = app.getResource(TerrainsRes);
        const before = [terrains.heightAt(0, 0)!, terrains.heightAt(60, 0)!, terrains.heightAt(200, 0)!];
        const revision = terrains.revision_;
        terrains.setModifier(flattenModifier('plot', { type: 'circle', x: 0, z: 0, radius: 40 }, 123, 30));
        expect(terrains.heightAt(0, 0)).toBeCloseTo(123, 6);
        expect(terrains.heightAt(20, -20)).toBeCloseTo(123, 6);
        expect(terrains.normalAt(10, 10)![1]).toBeCloseTo(1, 6);
        // Halfway through its edge, between the plot and the ground; past it, the ground untouched.
        const mid = terrains.heightAt(55, 0)!;
        expect(Math.min(123, terrains.heightBeneathAt(55, 0)!) - 1e-6).toBeLessThanOrEqual(mid);
        expect(terrains.heightAt(200, 0)).toBeCloseTo(before[2]!, 9);
        expect(terrains.heightBeneathAt(0, 0)).toBeCloseTo(before[0]!, 9);
        expect(terrains.revision_).toBeGreaterThan(revision);
        terrains.deleteModifier('plot');
        expect(terrains.heightAt(0, 0)).toBeCloseTo(before[0]!, 9);
        expect(terrains.heightAt(60, 0)).toBeCloseTo(before[1]!, 9);
    });
});
