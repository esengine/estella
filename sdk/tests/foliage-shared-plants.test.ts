// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { Camera, ProjectionType, Transform, MeshRenderer, getComponent, ensureBuiltinComponentsRegistered, type MeshRendererData } from '../src/ecs/component';
import type { MeshInstancesData } from '../src/ecs/component.generated';
import { MeshInstanceRange } from '../src/wasm/wasm.generated';
import { prepareRenderView } from '../src/camera/RenderViewpoint';
import { Assets } from '../src/asset/AssetPlugin';
import { MeshChannel, type MeshData } from '../src/asset/meshFormat';
import { Foliage, FoliagePlugin } from '../src/foliage/foliagePlugin';
import { foliageCellVersions, type FoliageCellSpec } from '../src/foliage/cellBuild';
import { buildPlacements, buildPlantMesh, plantTint, PLACEMENT_FLOATS, type Plant } from '../src/foliage/builder';
import { WorldStreamingSource } from '../src/residency/components';
import { chunksOf } from '../src/residency/chunks';
import { bakesOf } from '../src/runtime/bakes';
import * as planning from '../src/runtime/planPool';
import * as materials from '../src/render/material';
import { createMockModule } from './mocks/wasm';

const frames = async (app: App, n: number) => { for (let i = 0; i < n; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); } };

const PLANT: MeshData = {
    channels: [{ semantic: 0, components: 3, type: 0, offset: 0 }] as never, vertexStride: 12, vertexCount: 3,
    vertices: new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), indices: new Uint32Array([0, 1, 2]),
    aabbMin: [0, 0, 0], aabbMax: [1, 1, 0],
};

describe('a Foliage whose plant is a mesh', () => {
    it.each([false, true])('shares main-thread starts between fields of different scales (workers available: %s)', async workers => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let next = 1, budget = 0;
        app.insertResource(Assets, {
            createMesh: () => next++, releaseBuiltMesh: () => {},
            onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
            readMeshData: async () => PLANT, pathForHandle: () => 'pine.esmesh',
        } as never);
        const run = vi.fn();
        const pool = vi.spyOn(planning, 'planPool').mockReturnValue(workers ? { size: 1, run } as never : null);
        app.addPlugin(new FoliagePlugin());
        const chunks = chunksOf(app);
        const clock = vi.spyOn(bakesOf(app), 'hasTime').mockImplementation(() => budget-- > 0);
        const source = app.world.spawn();
        app.world.insert(source, Transform); app.world.insert(source, WorldStreamingSource, { ...WorldStreamingSource._default });
        const plant = (side: number) => {
            const entity = app.world.spawn();
            const position = { x: 5 * side, y: 0, z: 0 };
            app.world.insert(entity, Transform, { position, worldPosition: position });
            app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 6 * side, sizeZ: side, cellSize: side,
                count: 2, drawDistance: 900, castShadows: false, mesh: 5 });
            return () => chunks.status('foliage:' + entity)?.ready;
        };
        try {
            const shrubs = plant(10), trees = plant(100);
            await frames(app, 4);
            expect([shrubs(), trees()]).toEqual([0, 0]);
            for (let frame = 0; frame < 2; ++frame) {
                budget = 1;
                await frames(app, 1);
            }
            expect([shrubs(), trees()]).toEqual([1, 1]);
            budget = 20;
            await frames(app, 1);
            expect([shrubs(), trees()]).toEqual([6, 6]);
            expect(run).not.toHaveBeenCalled();
        } finally { clock.mockRestore(); pool.mockRestore(); app.quit(); }
    });

    it('draws every cell from one mesh a version, made once for the field, and lets it go with the field', async () => {
        // Each cell used to hold a copy of the plant for every plant in it: a field of an 800-vertex flower took gigabytes of
        // video memory round a camera standing in it, and the browser took the context away.
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let next = 1;
        const made: MeshData[] = [], released: number[] = [];
        app.insertResource(Assets, {
            createMesh: (mesh: MeshData) => { made.push(mesh); return next++; }, releaseBuiltMesh: (h: number) => { released.push(h); },
            onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
            readMeshData: async () => PLANT, pathForHandle: () => 'bloom.esmesh',
        } as never);
        app.addPlugin(new FoliagePlugin());
        const source = app.world.spawn();
        app.world.insert(source, Transform); app.world.insert(source, WorldStreamingSource, { ...WorldStreamingSource._default });
        const entity = app.world.spawn(); app.world.insert(entity, Transform);
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 80, sizeZ: 80, cellSize: 20, count: 12, drawDistance: 200,
            lodDistance: 50, castShadows: false, mesh: 5 });
        const placements = getComponent('MeshInstances')!;
        try {
            await frames(app, 60);
            const sets = app.world.getEntitiesWithComponents([MeshRenderer, placements]);
            // Sixteen cells, each the plants and their cards.
            expect(sets).toHaveLength(32);
            // The plant and its cards: two meshes, whatever the number of cells or plants.
            expect(made).toHaveLength(2);
            expect(made[0]!.vertexCount).toBe(PLANT.vertexCount);
            const meshes = new Set(sets.map((e) => (app.world.get(e, MeshRenderer) as MeshRendererData).mesh));
            expect([...meshes].sort()).toEqual([1, 2]);
            const near = sets.find((e) => (app.world.get(e, MeshRenderer) as MeshRendererData).mesh === 1)!;
            expect(app.world.get(near, placements)).toMatchObject({ minDistance: 0, drawDistance: 50, distanceRange: MeshInstanceRange.NearBand });
            const cards = sets.find((e) => (app.world.get(e, MeshRenderer) as MeshRendererData).mesh === 2)!;
            expect(app.world.get(cards, placements)).toMatchObject({ minDistance: 50, drawDistance: 200, distanceRange: MeshInstanceRange.FarBand });
            expect(released).toHaveLength(0);
            app.world.remove(entity, Foliage);
            await frames(app, 4);
            expect(app.world.getEntitiesWithComponents([MeshRenderer, placements])).toHaveLength(0);
            expect(released.sort()).toEqual([1, 2]);
        } finally { app.quit(); }
    });
});

describe('the versions of a mesh field\'s cell', () => {
    const spec = (far: FoliageCellSpec['far']): FoliageCellSpec => ({
        centerX: 0, centerZ: 0, size: 40, count: 60, seed: 3, cellKey: 0, minScale: 1, maxScale: 1, minUp: 0,
        heightMin: -1e5, heightMax: 1e5, waterDepth: 0, zonePadding: 0, tags: [], baseY: 0, paint: null, far,
        look: { kind: 'mesh', card: { u0: 0, v0: 0, u1: 1, v1: 1 }, tent: false },
    });
    const around = { ground: null, flatY: 0, water: null, zones: null };

    it('are the plants each far version keeps, fewer and larger, and none past the last that keeps any', () => {
        const versions = foliageCellVersions(spec({ levels: 2, keep: 0.5, grow: 2, cards: false }), around);
        expect(versions.map((v) => v.level)).toEqual([0, 1, 2]);
        expect(versions[1]!.plants.length).toBeLessThan(versions[0]!.plants.length);
        expect(versions[2]!.plants.length).toBeLessThan(versions[1]!.plants.length);
        expect(versions[1]!.plants[0]!.spread).toBeGreaterThan(1);
    });

    it('are one band alone where each is a layer of its own', () => {
        const versions = foliageCellVersions(spec({ levels: 2, keep: 0.5, grow: 2, cards: false, only: 1 }), around);
        expect(versions).toHaveLength(1);
        expect(versions[0]!.level).toBe(1);
    });
});

describe('the handoff between the instanced meshes in a field', () => {
    it('leaves the density fade on the shader but selects independently streamed meshes once in the renderer', async () => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        const world = app.world, source = world.spawn(), entity = world.spawn();
        let next = 1;
        app.insertResource(Assets, {
            createMesh: () => next++, releaseBuiltMesh: () => {},
            onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
            readMeshData: async () => PLANT, pathForHandle: () => 'flower.esmesh',
        } as never);
        app.addPlugin(new FoliagePlugin());
        world.insert(source, Transform); world.insert(source, WorldStreamingSource, { ...WorldStreamingSource._default });
        const shader = vi.spyOn(materials, 'materialDeclaresUniform').mockImplementation((_m, name) => name === 'u_plantNumberFromInstance');
        const material = materials.Material.create({ shader: 1 });
        world.insert(entity, Transform);
        world.insert(entity, Foliage, { ...Foliage._default, sizeX: 10, sizeZ: 10, cellSize: 10, count: 100,
            drawDistance: 150, lodDistance: 50, farLevels: 3, farKeep: 0.8, farStep: 2, farCards: false, mesh: 5, material });
        try {
            await frames(app, 10);
            const placements = getComponent('MeshInstances')!;
            const sets = world.getEntitiesWithComponents([MeshRenderer, placements]);
            const ranges = sets.map(e => world.get(e, placements) as MeshInstancesData).sort((a, b) => a.minDistance - b.minDistance);
            expect(ranges.map(r => [r.minDistance, r.drawDistance, r.distanceRange])).toEqual([
                [0, 50, MeshInstanceRange.NearBand], [50, 100, MeshInstanceRange.MiddleBand], [100, 150, MeshInstanceRange.FarBand],
            ]);
            const instance = world.get(sets[0]!, MeshRenderer).material;
            expect(materials.Material.getUniform(instance, 'u_thinLevels')).toBe(0);
            expect(materials.Material.getUniform(instance, 'u_thinDistance')).toBe(50);
            expect(materials.Material.getUniform(instance, 'u_thinEnd')).toBe(150);
        } finally { shader.mockRestore(); app.quit(); materials.Material.release(material); }
    });

    it.each([true, false])('selects one version by orthographic scale and restores per-plant distances in perspective (cards: %s)', async farCards => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        const world = app.world;
        let next = 1;
        app.insertResource(Assets, {
            createMesh: () => next++, releaseBuiltMesh: () => {},
            onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
            readMeshData: async () => PLANT, pathForHandle: () => 'pine.esmesh',
        } as never);
        app.addPlugin(new FoliagePlugin());
        const eye = world.spawn(), entity = world.spawn();
        world.insert(eye, Transform);
        world.insert(eye, Camera, { projectionType: ProjectionType.Orthographic, orthoSize: 10, isActive: true });
        world.insert(entity, Transform);
        world.insert(entity, Foliage, { ...Foliage._default, sizeX: 10, sizeZ: 10, cellSize: 10,
            count: 120, drawDistance: 300, lodDistance: 50, farLevels: 3, farKeep: 0.8, farStep: 2, farCards, mesh: 5 });
        const placements = getComponent('MeshInstances')!;
        const version = (e: typeof entity) => world.get(e, placements) as MeshInstancesData;
        try {
            await frames(app, 10);
            // Active-only queries omit the versions held in reserve for a different projection.
            const sets = [...world.getStoredComponentEntities(placements)].sort((a, b) => version(a).minDistance - version(b).minDistance);
            const active = () => sets.filter(e => world.isEntitySelfActive(e)).map(e => version(e).minDistance);
            const { NearBand, MiddleBand, FarBand } = MeshInstanceRange;
            expect(sets.map(e => version(e).distanceRange)).toEqual(farCards ? [NearBand, FarBand] : [NearBand, MiddleBand, MiddleBand, FarBand]);
            expect(active()).toEqual([0]);
            const view = { position: { x: 0, y: 0, z: 400 }, forward: { x: 0, y: 0, z: -1 } };
            const zoom = (half: number) => prepareRenderView(app, { ...view, perspective: false, orthoHalfHeight: half });
            zoom(40);
            expect(active()).toEqual([50]);
            zoom(80);
            expect(active()).toEqual([farCards ? 50 : 100]);
            zoom(220);
            expect(active()).toEqual([farCards ? 50 : 200]);
            prepareRenderView(app, { ...view, perspective: true });
            expect(active()).toEqual(farCards ? [0, 50] : [0, 50, 100, 200]);
            zoom(10);
            expect(active()).toEqual([0]);
            expect([...world.getStoredComponentEntities(placements)].sort()).toEqual([...sets].sort());
            world.set(entity, Foliage, { ...world.get(entity, Foliage), drawDistance: 50 });
            await frames(app, 8);
            const remaining = [...world.getStoredComponentEntities(placements)];
            expect(remaining).toHaveLength(1);
            expect(version(remaining[0]!)).toMatchObject({ minDistance: 0, drawDistance: 50, distanceRange: MeshInstanceRange.MeshBounds });
            zoom(220);
            expect(world.isEntitySelfActive(remaining[0]!)).toBe(true);
        } finally { app.quit(); }
    });
});

describe('a Foliage whose plant has a far mesh', () => {
    it('draws its far versions from the far mesh, and its near one from the plant', async () => {
        // Most of a field's plants are far off: a flower of five hundred triangles drawn there as it is drawn at the eye was a
        // third of a meadow scene's triangles.
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        const FAR: MeshData = { ...PLANT, vertexCount: 3 };
        const NEAR: MeshData = {
            ...PLANT, vertexCount: 6, vertices: new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer),
            indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
        };
        let next = 1;
        const made: MeshData[] = [];
        app.insertResource(Assets, {
            createMesh: (mesh: MeshData) => { made.push(mesh); return next++; }, releaseBuiltMesh: () => {},
            onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
            readMeshData: async (h: number) => (h === 6 ? FAR : NEAR), pathForHandle: () => 'x.esmesh',
        } as never);
        app.addPlugin(new FoliagePlugin());
        const source = app.world.spawn();
        app.world.insert(source, Transform); app.world.insert(source, WorldStreamingSource, { ...WorldStreamingSource._default });
        const entity = app.world.spawn(); app.world.insert(entity, Transform);
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 80, sizeZ: 80, cellSize: 20, count: 12, drawDistance: 200,
            lodDistance: 50, farLevels: 1, farCards: false, castShadows: false, mesh: 5, farMesh: 6 });
        try {
            await frames(app, 60);
            expect(made.map((m) => m.vertexCount).sort()).toEqual([3, 6]);
        } finally { app.quit(); }
    });
});

describe('a plant drawn as an instance', () => {
    it('carries its number and shade in its tint where the colour is the wind\'s data, and only its shade where it is painted', () => {
        const plant: Plant = { x: 1, y: 2, z: 3, yaw: 0, scale: 2, spread: 1.5, phase: 0.25, shade: 0.8 };
        const wind = buildPlacements([plant], (p) => plantTint(p, false));
        expect([...wind.slice(12, 16)].map((v) => +v.toFixed(3))).toEqual([1, 0.25, 0.8, 1]);
        const painted = buildPlacements([plant], (p) => plantTint(p, true));
        expect([...painted.slice(12, 16)].map((v) => +v.toFixed(3))).toEqual([0.8, 0.8, 0.8, 1]);
        // Wider across the ground (x and z) by its spread, its height by its scale alone.
        expect(wind[0]).toBeCloseTo(3);
        expect(wind[5]).toBeCloseTo(2);
        expect(wind[10]).toBeCloseTo(3);
        expect(wind.length).toBe(PLACEMENT_FLOATS);
    });

    it('is drawn from a mesh whose green is 1, so the tint gives the plant its number', () => {
        const mesh = buildPlantMesh(PLANT);
        expect(mesh.vertexCount).toBe(PLANT.vertexCount);
        const colour = mesh.channels.find((c) => c.semantic === MeshChannel.Color);
        expect(colour).toBeDefined();
        const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset);
        const green = (v: number) => view.getUint8(v * mesh.vertexStride + colour!.offset + 1) / 255;
        for (let v = 0; v < mesh.vertexCount; v++) expect(green(v)).toBeCloseTo(1);
    });
});
