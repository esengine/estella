// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Which water a place is: the sea only where it reaches, a lake only over its own ground, the same whatever order bodies come in;
 *        and the basins and drainage a game decides its lakes and rivers by.
 */
import { worldUnitsPerMeter } from '../src/ecs/worldUnits';
import { describe, expect, it, vi } from 'vitest';
import { WaterField, type ZoneExclusion, type ZoneGrid, type ZoneLake, type ZoneOcean, type ZoneRiver } from '../src/water/zone';
import { drainPath, findBasins } from '../src/water/basins';
import type { Point2 } from '../src/water/shore';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { Camera, Transform } from '../src/ecs/component';
import { Assets } from '../src/asset/AssetPlugin';
import { MeshChannel, MeshChannelType, packChannels, type MeshData } from '../src/asset/meshFormat';
import { DEFAULT_EDITOR_VIEW, EditorView } from '../src/camera/EditorView';
import { createMockModule } from './mocks/wasm';
import { UnderwaterLook, WaterBody, WaterForm, WaterPlugin, WatersRes, waterHasSingleView } from '../src/water/waterPlugin';
import { UnderwaterPlugin } from '../src/water/underwater';
import { underwaterAt } from '../src/postprocess/underwater';
import { WaterZone } from '../src/water/zone';
import { warmShaders } from '../src/render/shaderWarmup';
import { bakesOf } from '../src/runtime/bakes';
import { Terrain, TerrainExtent, TerrainPlugin, TerrainsRes } from '../src/terrain/terrainPlugin';
import { registerTerrainProvider } from '../src/terrain/provider';
import { reservePromise } from '../src/util/reservePromise';

const grid: ZoneGrid = { minX: -100, minZ: -100, sizeX: 200, sizeZ: 200, nx: 201, nz: 201 };
const ocean: ZoneOcean = { kind: 'ocean', key: 3, level: 0, waveHeight: 1, shoreWidth: 4 };
const square = (half: number): Point2[] => [{ x: -half, y: -half }, { x: half, y: -half }, { x: half, y: half }, { x: -half, y: half }];
const lakeAt = (cx: number, cz: number, half: number, level: number, key = 1): ZoneLake => ({
    kind: 'lake', key, level, waveHeight: 0.2, shoreWidth: 2, outline: square(half),
    toLocal: (x, z) => [x - cx, z - cz], toWorld: (x, z) => [x + cx, z + cz],
});

it('bakes a lake once against the terrain it carves, and once again when it moves', async () => {
    setDefaultContext(new AppContext());
    setEditorMode(false);
    setPlayMode(false);
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    try {
        app.addPlugin(new TerrainPlugin());
        app.addPlugin(new WaterPlugin());
        const put = (entity: ReturnType<typeof app.world.spawn>, x: number, y: number): void => {
            const position = { x, y, z: 0 };
            app.world.insert(entity, Transform, { position, worldPosition: position });
        };
        const step = async (frames: number): Promise<void> => {
            for (let i = 0; i < frames; i++) { await app.tick(1 / 60); await Promise.resolve(); }
        };
        const ground = app.world.spawn();
        put(ground, 0, 0);
        app.world.insert(ground, Terrain, { extent: TerrainExtent.Infinite, height: 1, sizeX: 600, cellSize: 8 });
        const zone = app.world.spawn();
        put(zone, 0, 0);
        app.world.insert(zone, WaterZone, { sizeX: 200, sizeZ: 200, resolution: 32 });
        await step(15);
        const terrains = app.getResource(TerrainsRes);
        const originalHeight = terrains.heightAt(0, 0);
        expect(originalHeight).not.toBeNull();
        const run = vi.spyOn(bakesOf(app), 'run');
        const waterBakes = () => run.mock.calls.filter(([label]) => label === 'Baking the water').length;
        const lake = app.world.spawn();
        put(lake, 0, 2);
        app.world.insert(lake, WaterBody, { form: WaterForm.Lake, sizeX: 36, sizeZ: 36, shoreWidth: 1, bedDepth: 4, affectsTerrain: true });
        await step(20);
        const waters = app.getResource(WatersRes);
        expect(terrains.heightAt(0, 0)).toBeCloseTo(-2);
        expect(waters.sample(0, 0, 0)?.waterDepth).toBeGreaterThan(3.5);
        expect(waterBakes()).toBe(1);

        put(lake, 50, 2);
        await step(20);
        expect(terrains.heightAt(0, 0)).toBeCloseTo(originalHeight!);
        expect(waters.sample(0, 0, 0)).toBeNull();
        expect(waters.sample(50, 0, 0)?.waterDepth).toBeGreaterThan(3.5);
        expect(waterBakes()).toBe(2);
    } finally { app.quit(); }
});

it('bakes lake dilation beyond the original implicit grid', async () => {
    setDefaultContext(new AppContext());
    setEditorMode(false);
    setPlayMode(false);
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    try {
        app.addPlugin(new WaterPlugin());
        const lake = app.world.spawn();
        const position = { x: 0, y: 4, z: 0 };
        app.world.insert(lake, Transform, { position, worldPosition: position });
        const body = { form: WaterForm.Lake, sizeX: 20, sizeZ: 20, waveHeight: 0, shoreWidth: 0, affectsTerrain: false };
        app.world.insert(lake, WaterBody, body);
        const exclusion = app.world.spawn();
        const exclusionPosition = { x: -20, y: 4, z: 0 };
        app.world.insert(exclusion, Transform, { position: exclusionPosition, worldPosition: exclusionPosition });
        app.world.insert(exclusion, WaterBody, { form: WaterForm.Exclusion, sizeX: 4, sizeZ: 4 });
        const step = async () => {
            for (let i = 0; i < 30; i++) await app.tick(1 / 60);
        };
        await step();
        const waters = app.getResource(WatersRes);
        expect(waters.depthAt(0, 0, 0)).toBe(4);
        expect(waters.depthAt(20, 0, 0)).toBeNull();
        expect(waters.influencesOf(lake).exclusions).toEqual([]);

        app.world.insert(lake, WaterBody, { ...body, shapeDilation: 14 });
        await step();
        expect(waters.depthAt(20, 0, 0)).toBe(4);
        expect(waters.depthAt(28, 0, 0)).toBeNull();
        expect(waters.influencesOf(lake).exclusions).toEqual([exclusion]);
    } finally { app.quit(); }
});

it('publishes the dry shoreline once and ignores late bakes after reverting or removing a lake', async () => {
    setDefaultContext(new AppContext());
    setEditorMode(false);
    setPlayMode(false);
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    try {
        app.addPlugin(new WaterPlugin());
        const lake = app.world.spawn();
        const place = (x: number) => {
            const position = { x, y: 4, z: 0 };
            app.world.insert(lake, Transform, { position, worldPosition: position });
        };
        place(0);
        app.world.insert(lake, WaterBody, { form: WaterForm.Lake, sizeX: 20, sizeZ: 20, shoreWidth: 0, affectsTerrain: false });
        const step = async (frames: number) => {
            for (let i = 0; i < frames; i++) await app.tick(1 / 60);
        };
        await step(30);
        const waters = app.getResource(WatersRes);
        const field = waters.queryData(), revision = waters.revision_;
        expect(waters.depthAt(0, 0, 0)).toBe(4);
        expect(revision).toBeGreaterThan(0);

        const bakes = bakesOf(app), run = bakes.run.bind(bakes);
        const responses: (() => void)[] = [];
        vi.spyOn(bakes, 'run').mockImplementation((label, work) => {
            const job = run(label, work);
            if (label !== 'Baking the water') return job;
            // Finish the work but hold its response until after a newer choice of shoreline.
            job.finish();
            const release = reservePromise<void>();
            responses.push(() => release.resolve());
            return { ...job, done: job.done.then(value => release.promise.then(() => value)) };
        });
        place(50);
        await step(2);
        expect(responses).toHaveLength(1);
        expect(waters.baking).toBe(true);
        place(0);
        await step(2);
        responses[0]!();
        await step(3);
        expect(waters.queryData()).toBe(field);
        expect(waters.revision_).toBe(revision);
        expect(waters.baking).toBe(false);

        app.world.setEntitySelfActive(lake, false);
        await step(3);
        expect(waters.queryData()).toBeNull();
        expect(waters.revision_).toBe(revision + 1);
        app.world.setEntitySelfActive(lake, true);
        await step(2);
        expect(responses).toHaveLength(2);
        app.world.setEntitySelfActive(lake, false);
        await step(2);
        responses[1]!();
        await step(3);
        expect(waters.queryData()).toBeNull();
        expect(waters.depthAt(0, 0, 0)).toBeNull();
        expect(waters.revision_).toBe(revision + 1);
    } finally { app.quit(); }
});

it.each([
    { terrainX: 0, overlaps: true },
    { terrainX: 500, overlaps: false },
])('waits only for ground overlapping the first water bake ($overlaps)', async ({ terrainX, overlaps }) => {
    setDefaultContext(new AppContext());
    setEditorMode(false);
    setPlayMode(false);
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    const load = reservePromise<void>();
    const provider = `test:water-bake-ground-${terrainX}`;
    registerTerrainProvider({
        id: provider, versions: [1], range: () => [0, 10],
        sample: async ({ count }) => { await load.promise; return { heights: new Float32Array(count * count).fill(3) }; },
    });
    const step = async () => {
        for (let i = 0; i < 24; i++) { await app.tick(1 / 60); await Promise.resolve(); }
    };
    try {
        app.addPlugin(new TerrainPlugin());
        app.addPlugin(new WaterPlugin());
        const run = vi.spyOn(bakesOf(app), 'run');
        const waterBakes = () => run.mock.calls.filter(([label]) => label === 'Baking the water').length;
        const ground = app.world.spawn();
        const position = { x: terrainX, y: 0, z: 0 };
        app.world.insert(ground, Transform, { position, worldPosition: position });
        app.world.insert(ground, Terrain, { provider, sizeX: 120, sizeZ: 120, resolution: 17, cellSize: 8 });
        const zone = app.world.spawn();
        app.world.insert(zone, Transform, {});
        app.world.insert(zone, WaterZone, { sizeX: 60, sizeZ: 60, resolution: 32 });
        const lake = app.world.spawn();
        const level = { x: 0, y: 6, z: 0 };
        app.world.insert(lake, Transform, { position: level, worldPosition: level });
        app.world.insert(lake, WaterBody, { form: WaterForm.Lake, sizeX: 40, sizeZ: 40, shoreWidth: 1 });
        await step();
        expect(app.getResource(TerrainsRes).loading).toBe(true);
        const waters = app.getResource(WatersRes);
        expect(waterBakes()).toBe(overlaps ? 0 : 1);
        expect(waters.baking).toBe(overlaps);

        if (overlaps) {
            expect(waters.sample(0, 0, 0)).toBeNull();
            load.resolve();
            await step();
            expect(waterBakes()).toBe(1);
            expect(waters.baking).toBe(false);
            expect(waters.sample(0, 0, 0)?.waterDepth).toBeCloseTo(3);
        }
    } finally {
        load.resolve();
        app.quit();
    }
});

/**
 * An island rising from the sea, with two hollows in it below the sea's level: one walled off (a dry basin), one with a channel cut
 * through the island's rim out to the sea.
 */
function island(x: number, z: number): number {
    const r = Math.hypot(x, z);
    let h = 20 - r * 0.3;                                       // a cone, its shore about 67 out
    const pit = (cx: number, cz: number, depth: number, radius: number) => depth * Math.max(0, 1 - Math.hypot(x - cx, z - cz) / radius);
    h -= pit(-25, 0, 40, 15);                                   // walled off: its bottom about 6 below the sea
    h -= pit(30, 0, 42, 15);                                    // the second hollow
    if (x > 30 && Math.abs(z) < 4) h = Math.min(h, -3);        // and its channel out to the sea
    return h;
}

describe('the sea', () => {
    const field = WaterField.bake(grid, [ocean], island);

    it('fills low ground joined to it, and leaves a basin below its level that nothing joins to it dry', () => {
        expect(island(-25, 0)).toBeLessThan(0);
        expect(field.sample(-25, 0)).toBeNull();
        expect(field.sample(30, 0)?.key).toBe(3);
        expect(field.sample(90, 90)?.key).toBe(3);
        expect(field.sample(0, 0)).toBeNull();
    });
});

describe('a lake', () => {
    it('is water only where its surface is over its ground: a hill inside its outline is land', () => {
        const ground = (x: number, z: number) => (Math.hypot(x, z) < 6 ? 5 : -4);
        const field = WaterField.bake(grid, [lakeAt(0, 0, 30, 0)], ground);
        expect(field.sample(15, 15)?.key).toBe(1);
        expect(field.sample(0, 0)).toBeNull();
    });

    it('above the sea keeps its own water, and the bodies\' order changes nothing', () => {
        // A lake held up in the island's walled-off hollow, at 2 over the sea.
        const high = lakeAt(-25, 0, 12, 2, 7);
        const a = WaterField.bake(grid, [ocean, high], island), b = WaterField.bake(grid, [high, ocean], island);
        expect(a.sample(-25, 0)?.key).toBe(7);
        expect(a.sample(-25, 0)!.height).toBeCloseTo(2, 3);
        for (const name of ['height', 'shore', 'owner', 'depth'] as const) {
            const x = a[name], y = b[name];
            for (let k = 0; k < x.length; k += 97) {
                if (Number.isNaN(x[k]!)) expect(Number.isNaN(y[k]!)).toBe(true);
                else expect(y[k]).toBe(x[k]);
            }
        }
    });
});

describe('how deep the water is', () => {
    it('is the surface at rest down to the ground under it, which a sample in a running app hands on as waterDepth', () => {
        // A bowl: 8 under the lake's surface at its middle, rising to the shore.
        const bowl = (x: number, z: number): number => -6 + Math.hypot(x, z) * 0.1;
        const field = WaterField.bake(grid, [lakeAt(0, 0, 60, 2)], bowl);
        expect(field.sample(0, 0)!.depth).toBeCloseTo(8, 1);
        expect(field.sample(30, 0)!.depth).toBeCloseTo(5, 1);
        expect(field.sample(30, 0)!.depth).toBeLessThan(field.sample(0, 0)!.depth);
    });
});

describe('a place kept out of the water', () => {
    const box = (bottom: number, top: number): ZoneExclusion => ({
        key: 9, outline: square(15), toLocal: (x, z) => [x, z], toWorld: (x, z) => [x, z], scale: 1, bottom, top,
    });
    const deep = (): number => -20;

    it('takes the surface away over its outline where the surface lies between its bottom and top, and nowhere else', () => {
        const field = WaterField.bake(grid, [ocean], deep, 0, [box(-5, 5)]);
        expect(field.sample(0, 0)).toBeNull();
        expect(field.sample(10, 10)).toBeNull();
        expect(field.sample(30, 0)?.key).toBe(3);
        expect(field.sample(-60, 40)?.key).toBe(3);
    });

    it('leaves the surface above it where it lies wholly under the water: a room under the sea', () => {
        const field = WaterField.bake(grid, [ocean], deep, 0, [box(-15, -5)]);
        expect(field.sample(0, 0)?.key).toBe(3);
    });
});

describe('each body’s own colour', () => {
    it('is baked where the body is, runs into its neighbour’s across their junction, and is no share where a body has none', () => {
        const red = { ...lakeAt(30, 0, 25, 0, 1), color: [1, 0, 0] as const };
        const plain = lakeAt(-60, 60, 15, 0, 3);
        const river: ZoneRiver = { kind: 'river', key: 2, waveHeight: 0, shoreWidth: 0, color: [0, 1, 0],
            stations: Array.from({ length: 21 }, (_, i) => ({ x: -60 + i * 4, z: 0, y: 0, half: 4, dx: 1, dz: 0, speed: 1 })) };
        const field = WaterField.bake(grid, [red, river, plain], () => -5);
        const at = (x: number, z: number): { rgb: number[]; share: number } => {
            const i = Math.round((x - grid.minX) / grid.sizeX * (grid.nx - 1)), j = Math.round((z - grid.minZ) / grid.sizeZ * (grid.nz - 1));
            const k = j * grid.nx + i;
            return { rgb: [field.look[k * 3]!, field.look[k * 3 + 1]!, field.look[k * 3 + 2]!], share: field.lookShare[k]! };
        };
        expect(at(40, 0)).toEqual({ rgb: [1, 0, 0], share: 1 });
        expect(at(-40, 0).rgb).toEqual([0, 1, 0]);
        expect(at(-60, 60).share).toBe(0);
        // The river's mouth: part river green, part lake red.
        const mouth = at(5, 0);
        expect(mouth.rgb[0]).toBeGreaterThan(0.05);
        expect(mouth.rgb[1]).toBeGreaterThan(0.05);
        const encoded = field.encode(field.ranges()).look;
        const k = Math.round((-60 - grid.minZ) / grid.sizeZ * (grid.nz - 1)) * grid.nx + Math.round((-60 - grid.minX) / grid.sizeX * (grid.nx - 1));
        expect(encoded[k * 4 + 3]).toBe(255);
    });
});

describe('a river that runs into a lake', () => {
    it('is the lake\'s water inside the lake, at the lake\'s level, and its own outside it', () => {
        const stations = [];
        for (let x = -90; x <= 10; x += 1) stations.push({ x, z: 0, y: -3, half: 3, dx: 1, dz: 0, speed: 2 });
        const river = { kind: 'river' as const, key: 2, waveHeight: 0.2, shoreWidth: 1, stations };
        const field = WaterField.bake(grid, [river, lakeAt(20, 0, 30, 0)]);
        // Well inside the lake, on the river's course: no trench where the river's lower surface would be.
        expect(field.sample(20, 0)!.key).toBe(1);
        expect(field.sample(20, 0)!.height).toBeCloseTo(0, 3);
        expect(Math.hypot(field.sample(20, 0)!.flowX, field.sample(20, 0)!.flowZ)).toBeLessThan(1e-3);
        expect(field.sample(-60, 0)!.key).toBe(2);
        expect(field.sample(-60, 0)!.height).toBeCloseTo(-3, 3);
    });
});

describe('basins and drainage', () => {
    it('finds each hollow, filled to where it runs over, and where that is', () => {
        const map = findBasins(grid, island, { minDepth: 0.5 });
        const walled = map.basins.find((b) => Math.hypot(b.deepest.x + 25, b.deepest.z) < 3)!;
        expect(walled).toBeDefined();
        expect(walled.deepest.y).toBeLessThan(0);
        // It fills to the lowest point of its rim, and runs over there.
        expect(walled.level).toBeGreaterThan(walled.deepest.y + 10);
        expect(walled.outlet.y).toBeCloseTo(walled.level, 0);
        expect(Math.hypot(walled.outlet.x + 25, walled.outlet.z)).toBeLessThan(20);
    });

    it('with a sea level, takes the hollow the sea reaches for sea, and keeps the walled-off one a basin', () => {
        const map = findBasins(grid, island, { seaLevel: 0, minDepth: 0.5 });
        const k = (x: number, z: number) => (z + 100) * grid.nx + (x + 100);
        expect(map.sea[k(30, 0)]).toBe(1);
        expect(map.sea[k(-25, 0)]).toBe(0);
        expect(map.basin[k(-25, 0)]).toBeGreaterThanOrEqual(0);
        expect(map.basin[k(30, 0)]).toBe(-1);
    });

    it('drains every place to the edge, gathering as it goes', () => {
        const map = findBasins(grid, island);
        const path = drainPath(map, 10, 10);
        expect(path.length).toBeGreaterThan(2);
        const last = path[path.length - 1]!;
        expect(Math.max(Math.abs(last.x), Math.abs(last.z))).toBeCloseTo(100, 6);
        // Water only goes down (or level, across a filled basin) along its course.
        for (let i = 1; i < path.length; i++) expect(path[i]!.y).toBeLessThanOrEqual(path[i - 1]!.y + 1e-4);
        const total = map.accumulation.reduce((s, v, k) => (map.downstream[k] === -1 ? s + v : s), 0);
        expect(total).toBe(grid.nx * grid.nz);
    });
});

describe('the water in a running app with no renderer', () => {
    it('culls a lone editor view and keeps the mesh shared with a camera preview or second game view', () => {
        setDefaultContext(new AppContext());
        const app = App.new(), module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        const view = { ...DEFAULT_EDITOR_VIEW, active: true };
        app.insertResource(EditorView, view);
        expect(waterHasSingleView(app)).toBe(true);
        const camera = app.world.spawn();
        app.world.insert(camera, Camera, { isActive: false });
        expect(waterHasSingleView(app)).toBe(false);
        view.active = false;
        app.world.update(camera, Camera, data => { data.isActive = true; });
        expect(waterHasSingleView(app)).toBe(true);
        const other = app.world.spawn();
        app.world.insert(other, Camera, { isActive: true });
        expect(waterHasSingleView(app)).toBe(false);
        app.world.despawn(camera);
        app.world.despawn(other);
        view.active = true;
        expect(waterHasSingleView(app)).toBe(true);
    });

    it('keeps scene warm-up open until a budgeted water bake can answer a surface query', async () => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const app = App.new();
        const module = Object.assign(createMockModule(), { renderer_getPendingShaders: () => 0 });
        app.connectCpp(module.getRegistry(), module);
        app.addPlugin(new WaterPlugin());
        const sea = app.world.spawn();
        app.world.insert(sea, Transform);
        app.world.insert(sea, WaterBody, { ...WaterBody._default, form: WaterForm.Ocean, waveHeight: 0 });
        const bakes = bakesOf(app);
        bakes.budgetMs = 0;
        const pendingByFrame: number[] = [];
        const warmed = await warmShaders(app, {
            onProgress: (_pending, making) => {
                pendingByFrame.push(making);
                if (pendingByFrame.length === 4) bakes.budgetMs = 100;
            },
        });
        expect(warmed.timedOut).toBe(false);
        expect(pendingByFrame.slice(0, 4)).toEqual([1, 1, 1, 1]);
        expect(app.getResource(WatersRes).sample(0, 0, 0)?.entity).toBe(sea);
    });

    it('keeps a custom shoreline through failed reads and uses the outline of each mesh handle', async () => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const app = App.new(), module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        const plugin = new WaterPlugin();
        // The field and its queries use the normal plugin update. This test needs no GPU surface.
        vi.spyOn(plugin as unknown as { surface(): object }, 'surface').mockReturnValue({ instance: 0 });
        const meshAt = (x: number): MeshData => {
            const { channels, vertexStride } = packChannels([{ semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 }]);
            return {
                channels, vertexStride, vertexCount: 4,
                vertices: new Uint8Array(new Float32Array([x - 10, 1, -10, x + 10, 1, -10, x + 10, 1, 10, x - 10, 1, 10]).buffer),
                indices: new Uint32Array([0, 2, 1, 0, 3, 2]), aabbMin: [x - 10, 1, -10], aabbMax: [x + 10, 1, 10],
            };
        };
        const reads: ((mesh: MeshData | null) => void)[] = [];
        const readMeshData = vi.fn((_handle: number) => new Promise<MeshData | null>(resolve => reads.push(resolve)));
        let changed: ((path: string) => void) | undefined;
        const stop = vi.fn();
        let retired = false;
        app.insertResource(Assets, {
            readMeshData, pathForHandle: (_kind: string, handle: number) => retired && handle === 23 ? null : 'pool.esmesh',
            sourceIdentity: (path: string) => path,
            onSourceChanged: (listener: typeof changed) => { changed = listener; return stop; },
        } as never);
        app.addPlugin(plugin);
        const zone = app.world.spawn();
        app.world.insert(zone, Transform);
        app.world.insert(zone, WaterZone, { ...WaterZone._default, sizeX: 160, sizeZ: 160, resolution: 64, ripples: 0 });
        const pool = app.world.spawn();
        app.world.insert(pool, Transform);
        app.world.insert(pool, WaterBody, { ...WaterBody._default, form: WaterForm.Custom, shapeMesh: 23, waveHeight: 0, shoreWidth: 0 });
        const tick = async (frames: number) => { for (let f = 0; f < frames; f++) await app.tick(1 / 60); };
        const waters = app.getResource(WatersRes);
        const hasWater = (x: number) => waters.sample(x, 0, 0)?.entity === pool;

        await tick(8);
        expect(readMeshData).toHaveBeenCalledOnce();
        reads[0]!(meshAt(0));
        await tick(24);
        expect(hasWater(0)).toBe(true);

        changed?.('pool.esmesh');
        await tick(2);
        expect(readMeshData).toHaveBeenCalledTimes(2);
        expect(hasWater(0)).toBe(true);

        changed?.('pool.esmesh');
        retired = true;
        await tick(2);
        expect(readMeshData).toHaveBeenCalledTimes(2);
        expect(hasWater(0)).toBe(true);

        app.world.update(pool, WaterBody, body => { body.shapeMesh = 29; });
        await tick(2);
        expect(readMeshData).toHaveBeenCalledTimes(3);
        expect(hasWater(0)).toBe(true);

        reads[2]!(meshAt(50));
        await tick(24);
        expect(hasWater(0)).toBe(false);
        expect(hasWater(50)).toBe(true);
        expect(waters.bodiesAt(50, 0).map(body => body.entity)).toEqual([pool]);
        reads[1]!(meshAt(25));
        await tick(24);
        expect(hasWater(25)).toBe(false);
        expect(hasWater(50)).toBe(true);

        const held = waters.queryData();
        const revision = waters.revision_;
        changed?.('pool.esmesh');
        await tick(2);
        expect(readMeshData).toHaveBeenCalledTimes(4);
        reads[3]!(null);
        await tick(24);
        expect(hasWater(50)).toBe(true);
        expect(waters.queryData()).toBe(held);
        expect(waters.revision_).toBe(revision);
        expect(readMeshData).toHaveBeenCalledTimes(4);

        const second = app.world.spawn();
        app.world.insert(second, Transform);
        app.world.insert(second, WaterBody, { ...WaterBody._default, form: WaterForm.Custom, shapeMesh: 31, waveHeight: 0, shoreWidth: 0 });
        await tick(2);
        expect(readMeshData).toHaveBeenLastCalledWith(31);
        reads[4]!(meshAt(-50));
        await tick(24);
        expect(waters.bodyAt(-50, 0)?.entity).toBe(second);
        expect(waters.bodyAt(50, 0)?.entity).toBe(pool);
        expect(readMeshData).toHaveBeenCalledTimes(5);

        plugin.cleanup(app);
        expect(stop).toHaveBeenCalledOnce();
    });

    it('names the body a place belongs to by the id the game gave it, the same in every session', async () => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.addPlugin(new WaterPlugin());
        app.addPlugin(new UnderwaterPlugin());
        const zone = app.world.spawn();
        app.world.insert(zone, Transform, { position: { x: 0, y: 0, z: 0 }, worldPosition: { x: 0, y: 0, z: 0 } });
        app.world.insert(zone, WaterZone, { ...WaterZone._default, sizeX: 200, sizeZ: 200 });
        const lake = app.world.spawn();
        app.world.insert(lake, Transform, { position: { x: 0, y: 2, z: 0 }, worldPosition: { x: 0, y: 2, z: 0 } });
        app.world.insert(lake, WaterBody, { ...WaterBody._default, form: WaterForm.Lake, bodyId: 'mirror-lake', sizeX: 60, sizeZ: 60 });
        for (let i = 0; i < 40; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); }
        const waters = app.getResource(WatersRes);
        expect(waters.bodyAt(0, 0)).toMatchObject({ entity: lake, bodyId: 'mirror-lake', form: WaterForm.Lake });
        expect(waters.bodyAt(0, 0)!.level).toBeCloseTo(2, 3);
        expect(waters.sample(0, 0, 0)?.bodyId).toBe('mirror-lake');
        // No terrain under it: the depth of water nothing is known of.
        expect(waters.sample(0, 0, 0)!.waterDepth).toBeGreaterThan(1e5);
        // A room kept out of the lake under its surface: dry inside, water above it and beside it.
        const room = app.world.spawn();
        app.world.insert(room, Transform, { position: { x: 0, y: -3, z: 0 }, worldPosition: { x: 0, y: -3, z: 0 } });
        app.world.insert(room, WaterBody, { ...WaterBody._default, form: WaterForm.Exclusion, sizeX: 10, sizeZ: 10, sizeY: 4 });
        for (let i = 0; i < 10; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); }
        expect(waters.sample(0, -3, 0)).toBeNull();
        expect(waters.sample(0, 0, 0)?.bodyId).toBe('mirror-lake');
        expect(waters.sample(8, -3, 0)?.bodyId).toBe('mirror-lake');
        // Seen from under the lake: the zone material's look, until the lake has its own.
        const eye = app.world.spawn();
        app.world.insert(eye, Transform, { position: { x: 20, y: 0, z: 0 }, worldPosition: { x: 20, y: 0, z: 0 } });
        app.world.insert(eye, Camera, { isActive: true, nearPlane: 0.1 });
        const currentOptics = () => underwaterAt(app.world, app.world.get(eye, Transform).worldPosition, 0.1);
        const step = async (): Promise<void> => { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); };
        await step();
        expect(currentOptics()?.absorption).toEqual([0.45, 0.09, 0.05]);
        app.world.insert(lake, WaterBody, { ...app.world.get(lake, WaterBody), underwaterLook: UnderwaterLook.Own,
            underwaterColor: { r: 0.4, g: 0.3, b: 0.1, a: 1 }, underwaterAbsorption: { r: 0.1, g: 0.2, b: 0.9, a: 1 }, underwaterDensity: 2, underwaterCaustics: 0 });
        await step();
        const own = currentOptics()!;
        expect(own.absorption).toEqual([0.1, 0.2, 0.9]);
        // The body's density is per metre; the effect takes it per world unit (100 a metre here).
        expect(own.density).toBeCloseTo(2 / worldUnitsPerMeter(), 9);
        expect(own.causticStrength).toBe(0);
        expect(own.scatter[0]).toBeGreaterThan(own.scatter[2]);
        app.world.despawn(eye);
        expect(waters.bodyAt(90, 90)).toBeNull();
        // How far from the water's edge: across the dry ground beside it, and in from the shore on it.
        expect(waters.shoreAt(45, 0)).toBeCloseTo(15, -0.5);
        expect(waters.shoreAt(0, 0)).toBeLessThan(-20);
    });

    it('keeps a targeted exclusion out of the underwater look while other water remains', async () => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.addPlugin(new WaterPlugin());
        app.addPlugin(new UnderwaterPlugin());
        const spawn = (x: number, y: number) => {
            const entity = app.world.spawn();
            const position = { x, y, z: 0 };
            app.world.insert(entity, Transform, { position, worldPosition: position });
            return entity;
        };
        app.world.insert(spawn(0, 0), WaterZone, { ...WaterZone._default, sizeX: 100, sizeZ: 100, resolution: 32 });
        const lake = spawn(0, 2);
        const top = spawn(0, 2);
        const body = { ...WaterBody._default, form: WaterForm.Lake, waveHeight: 0, underwaterLook: UnderwaterLook.Own };
        app.world.insert(lake, WaterBody, { ...body, sizeX: 60, sizeZ: 60, underwaterAbsorption: { r: 0.125, g: 0.25, b: 0.75, a: 1 } });
        app.world.insert(top, WaterBody, { ...body, sizeX: 40, sizeZ: 40, underwaterPriority: 10, underwaterAbsorption: { r: 0.75, g: 0.25, b: 0.125, a: 1 } });
        app.world.insert(spawn(0, 0), WaterBody, { ...WaterBody._default, form: WaterForm.Exclusion,
            sizeX: 8, sizeY: 1, sizeZ: 8, excludeAllOverlapping: false, excludeBodies: [top] });
        for (let i = 0; i < 40; i++) { app.tick(1 / 60); await new Promise(resolve => setTimeout(resolve, 0)); }
        const optics = (x: number, y: number) => underwaterAt(app.world, { x, y, z: 0 }, 0.1)?.absorption;
        expect(app.getResource(WatersRes).sample(0, 0, 0)?.entity).toBe(lake);
        expect(optics(6, 0)).toEqual([0.75, 0.25, 0.125]);
        expect(optics(0, 1)).toEqual([0.75, 0.25, 0.125]);
        expect(optics(0, 0)).toEqual([0.125, 0.25, 0.75]);
    });
});
