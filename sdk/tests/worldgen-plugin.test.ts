// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A generated world in a running app with no renderer (a server): interactive placements are entities with stable ids, a
 *        player's change outlives its chunk, zones keep their ground clear, and unknown rules fail loudly.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setWorldUnitsPerMeter, REFERENCE_UNITS_PER_METER } from '../src/ecs/worldUnits';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { MeshRenderer, Parent, SceneOwner, Transform, type TransformData } from '../src/ecs/component';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetRealm } from '../src/asset/Assets';
import { builtinMeshTemplate } from '../src/asset/builtinMeshes';
import { MeshChannel, type MeshData } from '../src/asset/meshFormat';
import { createMockModule } from './mocks/wasm';
import { WorldStreamingSource } from '../src/residency/components';
import { chunksOf } from '../src/residency/chunks';
import { q } from '../src/math/quat';
import {
    PlacedObject, WorldGen, WorldGenPlugin, WorldGenRes, WorldSurface, WorldZone, ZoneShapeKind, type PlacedObjectData,
    layerChunkSize, CHUNKS_PER_REACH,
} from '../src/worldgen/worldgenPlugin';
import { registerWorldRules, type WorldRules } from '../src/worldgen/rules';
import { WorldRulesAssetLoader } from '../src/worldgen/rulesAsset';
import type { Entity } from '../src/types';
import { isGroundLoadingIn, Terrain, TerrainExtent, TerrainPlugin, TerrainsRes } from '../src/terrain/terrainPlugin';
import { recordSceneOrigins, sceneOriginsEnabled } from '../src/scene/sceneOrigins';
import { registerTerrainProvider } from '../src/terrain/provider';
import { PlanetRegistry, PlanetRegistryRes } from '../src/terrain/planetQuery';
import { reservePromise } from '../src/util/reservePromise';
import { warmShaders } from '../src/render/shaderWarmup';
import { setRenderOriginStep } from '../src/render/renderOrigin';
import { renderWorldPosition } from '../src/render/renderWorldPosition';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

// These worlds are written in metres: a project of one unit a metre, so the Terrain's own defaults are metres beside them.
beforeAll(() => setWorldUnitsPerMeter(1));
afterAll(() => setWorldUnitsPerMeter(REFERENCE_UNITS_PER_METER));

const rules: WorldRules = {
    id: 'test:ores', versions: [1],
    biomes: [{ id: 'plain', conditions: [], recipes: [{ recipe: 'ore', layer: 'ores', density: 0.7 }] }],
    recipes: [{ id: 'ore', version: 1, anchor: { id: 'copper', mesh: 0, footprint: 1, interactive: 'ore' } }],
    layers: [{ id: 'ores', spacing: 10, drawDistance: 60, chunkSize: 32 }],
};
registerWorldRules(rules);

const boot = () => {
    setDefaultContext(new AppContext());
    setEditorMode(false);
    setPlayMode(false);
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    app.addPlugin(new WorldGenPlugin());
    return app;
};
// The mock engine composes no transforms: an entity without a parent is given its world pose as well.
const placed = (x: number, y: number, z: number) => ({ position: { x, y, z }, worldPosition: { x, y, z } });
const tick = async (app: App, n = 1) => { for (let i = 0; i < n; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); } };
const objects = (app: App) => app.world.getEntitiesWithComponents([PlacedObject]).map((e) => (app.world.get(e, PlacedObject) as PlacedObjectData).id);

const world = (app: App, data: Record<string, unknown> = {}): { gen: Entity; source: Entity } => {
    const gen = app.world.spawn();
    app.world.insert(gen, Transform, placed(0, 0, 0));
    app.world.insert(gen, WorldGen, { ...WorldGen._default, rules: 'test:ores', world: 'planet', seed: 3, ...data });
    const source = app.world.spawn();
    app.world.insert(source, Transform, placed(0, 0, 0));
    app.world.insert(source, WorldStreamingSource, { ...WorldStreamingSource._default });
    return { gen, source };
};

describe('a generated world with no renderer', () => {
    it('keeps different far shapes and atlas regions separate when decorations share a mesh and material', async () => {
        const app = boot();
        const cube = builtinMeshTemplate('cube')!.build();
        const left = { u0: 0, u1: 0.5, v0: 0, v1: 1 };
        const right = { ...left, u0: 0.5, u1: 1 };
        const id = 'test:decor-far-cards';
        registerWorldRules({
            ...rules, id, layers: [{ ...rules.layers[0]!, lodDistance: 20 }],
            recipes: [{ ...rules.recipes[0]!, anchor: { id: 'tree', mesh: 1, footprint: 0.2, far: left },
                members: [right, { ...right, tent: true }, undefined].map((far, i) => ({
                    id: 'tree' + i, mesh: 1, footprint: 0.1, ring: [i + 1, i + 1] as const, far,
                })),
            }],
        });
        const made: MeshData[] = [];
        app.insertResource(Assets, {
            readMeshData: async () => cube,
            createMesh: (m: MeshData) => made.push(m), releaseBuiltMesh: () => {},
        } as unknown as AssetRealm);
        try {
            world(app, { rules: id });
            await tick(app, 12);
            const cards = new Set<string>();
            for (const mesh of made) {
                const uv = mesh.channels.find(c => c.semantic === MeshChannel.TexCoord0)!;
                const data = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset);
                const u = Array.from({ length: mesh.vertexCount }, (_, i) => data.getFloat32(i * mesh.vertexStride + uv.offset, true));
                const min = Math.min(...u);
                if (Math.max(...u) - min === 0.5) cards.add(min + (mesh.vertexCount === mesh.indices.length ? ':tent' : ':rect'));
            }
            expect(cards).toEqual(new Set(['0:rect', '0.5:rect', '0.5:tent']));
        } finally { app.quit(); }
    });

    it.skipIf(!HAS_WASM)('keeps planar placements in the ground frame as a distant generator moves and turns', async () => {
        const core = await loadWasmModule();
        const app = App.new().connectCpp(new core.Registry(), core, { ownedRegistry: true });
        const far = 2 ** 28;
        const recipe = rules.recipes[0]!;
        const withDecor: WorldRules = {
            ...rules, id: 'test:rebased-placements', recipes: [{ ...recipe, members: [
                { id: 'decor', mesh: 1, footprint: 0.25, ring: [2, 2], scale: [0.03, 0.03] },
            ] }],
        };
        registerWorldRules(withDecor);
        const geometry = new Map<number, MeshData>();
        const cube = builtinMeshTemplate('cube')!.build();
        let nextMesh = 2;
        app.insertResource(Assets, {
            readMeshData: async () => cube,
            createMesh: (mesh: MeshData) => { const handle = nextMesh++; geometry.set(handle, mesh); return handle; },
            releaseBuiltMesh: (handle: number) => { geometry.delete(handle); },
        } as unknown as AssetRealm);
        try {
            setRenderOriginStep(16);
            app.addPlugin(new WorldGenPlugin());
            const { gen, source } = world(app, { rules: withDecor.id });
            const { world: ecs } = app;
            const rig = ecs.spawn();
            ecs.insert(rig, Transform, { position: { x: far, y: far, z: 0 } });
            ecs.setParent(gen, rig);
            ecs.update(source, Transform, t => { t.position = { x: far, y: far, z: 0 }; });
            ecs.update(gen, Transform, t => { t.position = { x: 10, y: 6, z: 0 }; });
            const gens = app.getResource(WorldGenRes);
            const check = (y: number) => {
                const placed = new Map(gens.plan(gen)!.placementsIn(far - 128, -128, far + 128, 128).map(p => [p.id, p]));
                const entities = ecs.getEntitiesWithComponents([PlacedObject, Transform]);
                expect(entities.length).toBeGreaterThan(0);
                ecs.ensureTransformsComposed();
                for (const e of entities) {
                    const planned = placed.get(ecs.get(e, PlacedObject).id)!;
                    const at = renderWorldPosition(ecs, e, ecs.get(e, Transform));
                    expect(planned.y).toBe(y);
                    expect(at.x - far).toBeCloseTo(planned.x - far, 4);
                    expect(at.y - far).toBeCloseTo(y - far, 4);
                    expect(at.z).toBeCloseTo(planned.z, 4);
                }
                const decor = ecs.getEntitiesWithComponents([MeshRenderer, Transform]);
                expect(decor.length).toBeGreaterThan(0);
                for (const e of decor) {
                    const transform = ecs.get(e, Transform);
                    const at = renderWorldPosition(ecs, e, transform);
                    expect(at.y - far).toBeCloseTo(y - far, 4);
                    expect(transform.worldScale).toEqual({ x: 1, y: 1, z: 1 });
                    expect(transform.worldRotation.w).toBeCloseTo(1);
                    const mesh = geometry.get(ecs.get(e, MeshRenderer).mesh)!;
                    expect(mesh.aabbMin[1]).toBeCloseTo(-1.5, 4);
                    expect(mesh.aabbMax[1]).toBeCloseTo(1.5, 4);
                }
            };
            for (let i = 0; i < 18; i++) await app.tick(1 / 60);
            check(far + 6);
            const live = ecs.getEntitiesWithComponents([PlacedObject])[0]!;
            expect(ecs.get(live, Parent).entity).toBe(gen);
            ecs.update(gen, Transform, t => { t.position.x += 14; });
            await app.tick(1 / 60);
            check(far + 6);
            expect(ecs.valid(live)).toBe(true);
            ecs.update(gen, Transform, t => { t.position.x -= 14; });
            await app.tick(1 / 60);
            expect(ecs.get(live, Parent).entity).toBe(gen);
            ecs.update(gen, Transform, t => { t.rotation = q.axis('y', Math.PI / 2); });
            await app.tick(1 / 60);
            check(far + 6);
            expect(ecs.valid(live)).toBe(true);
            ecs.update(gen, Transform, t => { t.rotation = { x: 0, y: 0, z: 0, w: 1 }; });
            await app.tick(1 / 60);
            expect(ecs.get(live, Parent).entity).toBe(gen);
            const resident = new Set(ecs.getEntitiesWithComponents([PlacedObject]));
            ecs.update(gen, Transform, t => { t.position.x += 14; });
            ecs.update(source, Transform, t => { t.position.x += 32; });
            for (let i = 0; i < 18; i++) await app.tick(1 / 60);
            expect(ecs.getEntitiesWithComponents([PlacedObject]).some(e => !resident.has(e))).toBe(true);
            check(far + 6);
            ecs.update(gen, Transform, t => { t.position.y = 9; });
            for (let i = 0; i < 18; i++) await app.tick(1 / 60);
            check(far + 9);
            ecs.update(rig, Transform, t => {
                t.rotation = q.axis('z', Math.PI / 4);
                t.scale = { x: 0, y: 2, z: 0.75 };
            });
            for (let i = 0; i < 18; i++) await app.tick(1 / 60);
            const at = renderWorldPosition(ecs, gen, ecs.get(gen, Transform));
            check(at.y);
            const existing = ecs.getEntitiesWithComponents([PlacedObject])[0]!;
            expect(ecs.isEntityActive(existing)).toBe(true);
            ecs.setEntitySelfActive(rig, false);
            await app.tick(1 / 60);
            expect(ecs.isEntityActive(existing)).toBe(false);
            ecs.setEntitySelfActive(rig, true);
            await app.tick(1 / 60);
            expect(ecs.isEntityActive(existing)).toBe(true);
            ecs.despawn(rig);
            expect(ecs.valid(existing)).toBe(false);
            await app.tick(1 / 60);
            expect(geometry.size).toBe(0);
        } finally {
            setRenderOriginStep(0);
            app.quit({ keepRenderer: true });
        }
    });

    it('keeps shader warm-up open while the world rules are still loading', async () => {
        const app = boot();
        app.wasmModule!.renderer_getPendingShaders = () => 0;
        const source = reservePromise<string>();
        const assets = AssetRealm.create({ module: app.wasmModule, backend: {
            resolveUrl: path => path, fetchText: () => source.promise, fetchBinary: async () => new ArrayBuffer(0),
        } });
        assets.register(new WorldRulesAssetLoader());
        app.insertResource(Assets, assets);
        const { gen } = world(app, { rules: 'assets/ore.esworld' });
        const progress: number[] = [];
        try {
            const result = await warmShaders(app, {
                timeoutMs: 2500,
                onProgress: (_pending, making) => {
                    progress.push(making);
                    if (progress.length === 5) source.resolve(JSON.stringify(rules));
                },
            });
            expect(result.timedOut).toBe(false);
            expect(progress.slice(0, 5)).toEqual([1, 1, 1, 1, 1]);
            expect(app.getResource(WorldGenRes).plan(gen)).not.toBeNull();
        } finally {
            source.resolve(JSON.stringify(rules));
            app.quit();
            assets.releaseAll();
        }
    });

    it.each(['remove', 'replace', 'fail'] as const)('can %s a world with an unfinished rules load without leaving its old chunks', async action => {
        const app = boot();
        const pending = reservePromise<string>();
        const assets = AssetRealm.create({ module: app.wasmModule, backend: {
            resolveUrl: path => path, fetchText: () => pending.promise, fetchBinary: async () => new ArrayBuffer(0),
        } });
        assets.register(new WorldRulesAssetLoader());
        app.insertResource(Assets, assets);
        const replacement = {
            ...rules, id: 'test:replacement-ores', biomes: [{ ...rules.biomes[0]!,
                recipes: [{ recipe: 'ore', layer: 'new-ores', density: 0.7 }] }],
            layers: [{ ...rules.layers[0]!, id: 'new-ores' }],
        };
        registerWorldRules(replacement);
        const { gen } = world(app);
        const gens = app.getResource(WorldGenRes);
        const layer = `worldgen:${gen}:ores`;
        const newLayer = `worldgen:${gen}:new-ores`;
        const chunks = chunksOf(app);
        try {
            await tick(app, 20);
            const first = app.world.getEntitiesWithComponents([PlacedObject]);
            expect(first.length).toBeGreaterThan(0);
            app.world.update(gen, WorldGen, data => { data.rules = 'assets/pending.esworld'; });
            await tick(app, 3);
            expect(gens.status(gen)?.state).toBe('loading');
            expect(app.world.getEntitiesWithComponents([PlacedObject])).toEqual(first);

            if (action === 'remove') app.world.remove(gen, WorldGen);
            else if (action === 'replace') app.world.update(gen, WorldGen, data => { data.rules = replacement.id; });
            else pending.reject(new Error('rules file unavailable'));
            await tick(app, 20);
            expect(chunks.has(layer)).toBe(false);
            expect(first.every(entity => !app.world.valid(entity))).toBe(true);
            expect(chunks.has(newLayer)).toBe(action === 'replace');
            expect(objects(app).length > 0).toBe(action === 'replace');
            if (action === 'fail') expect(gens.status(gen)?.state).toBe('failed');

            pending.resolve(JSON.stringify(rules));
            await tick(app, 4);
            expect(chunks.has(layer)).toBe(false);
            expect(objects(app).length > 0).toBe(action === 'replace');
        } finally {
            pending.resolve(JSON.stringify(rules));
            app.quit();
            assets.releaseAll();
        }
    });

    it('waits for running chunks and leaves unavailable ground out of shader warm-up', async () => {
        const app = boot();
        app.wasmModule!.renderer_getPendingShaders = () => 0;
        const chunk = reservePromise<number>();
        const publish = vi.fn();
        const chunks = chunksOf(app);
        chunks.sources_ = () => [{ x: 0, z: 0 }];
        chunks.set('startup', {
            label: 'Startup', sizeX: 10, sizeZ: 10, originX: 0, originZ: 0, extent: null,
            loadRadius: 20, unloadRadius: 24, generation: 1,
            make: (x, z) => x === 0 && z === 0 ? chunk.promise : null,
            publish, release: () => {},
        });
        let frames = 0;
        try {
            const result = await warmShaders(app, {
                timeoutMs: 2500,
                onProgress: () => { if (++frames === 5) chunk.resolve(7); },
            });
            expect(result.timedOut).toBe(false);
            expect(publish).toHaveBeenCalledWith(0, 0, 7);
            expect(chunks.pending).toBeGreaterThan(0);
        } finally {
            chunk.resolve(7);
            app.quit();
        }
    });

    it('removes and restores a resident placement on its planet face without moving the source', async () => {
        const app = boot();
        const radius = 1e9;
        const registry = new PlanetRegistry();
        app.insertResource(PlanetRegistryRes, registry);
        const { gen, source } = world(app, { surface: WorldSurface.Planet, paintGround: false });
        registry.planets.set(gen, {
            radius, centre: [0, 0, 0], gravity: 0, height: () => 0, paint: null, layers: [], fieldNames: [], fieldsAt: null,
            sampleMany: (_directions, count) => ({ heights: new Float32Array(count) }),
        });
        app.world.insert(source, Transform, placed(0, -radius, 0));
        try {
            await tick(app, 30);
            const before = objects(app).sort();
            expect(before.length).toBeGreaterThan(5);
            const id = before[0]!;
            expect(id).toMatch(/^f3:/);
            const diffs = app.getResource(WorldGenRes).diffs('planet');
            diffs.remove(id);
            await tick(app, 10);
            expect(objects(app).sort()).toEqual(before.slice(1));
            diffs.restore(id);
            await tick(app, 10);
            expect(objects(app).sort()).toEqual(before);
        } finally { app.quit(); }
    });

    it('turns interactive placements outward at the south pole', async () => {
        const app = boot();
        const radius = 1e9;
        const registry = new PlanetRegistry();
        app.insertResource(PlanetRegistryRes, registry);
        const { gen, source } = world(app, { surface: WorldSurface.Planet, paintGround: false });
        registry.planets.set(gen, {
            radius, centre: [0, 0, 0], gravity: 0, height: () => 0, paint: null, layers: [], fieldNames: [], fieldsAt: null,
            sampleMany: (_directions, count) => ({ heights: new Float32Array(count) }),
        });
        app.world.insert(source, Transform, placed(0, -radius, 0));
        try {
            await tick(app, 30);
            const objects = app.world.getEntitiesWithComponents([PlacedObject, Transform]);
            expect(objects.length).toBeGreaterThan(5);
            for (const entity of objects) {
                const transform = app.world.get(entity, Transform);
                expect(q.rotate(transform.rotation, { x: 0, y: 1, z: 0 }).y).toBeCloseTo(-1, 6);
            }
        } finally { app.quit(); }
    });

    it('waits again for a planet that is taken down and built again, rather than failing its chunks', async () => {
        const app = boot();
        const radius = 1e9;
        const registry = new PlanetRegistry();
        app.insertResource(PlanetRegistryRes, registry);
        const { gen, source } = world(app, { surface: WorldSurface.Planet, paintGround: false });
        const facts = {
            radius, centre: [0, 0, 0] as [number, number, number], gravity: 0, height: () => 0, paint: null, layers: [], fieldNames: [], fieldsAt: null,
            sampleMany: (_directions: Float32Array, count: number) => ({ heights: new Float32Array(count) }),
        };
        registry.planets.set(gen, facts);
        app.world.insert(source, Transform, placed(0, -radius, 0));
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await tick(app, 5);
            registry.planets.delete(gen);
            await tick(app, 10);
            expect(app.getResource(WorldGenRes).built_.get(gen)!.faces).toBeNull();
            registry.planets.set(gen, facts);
            await tick(app, 30);
            expect(app.world.getEntitiesWithComponents([PlacedObject, Transform]).length).toBeGreaterThan(5);
            expect(errors.mock.calls.filter((c) => String(c.join(' ')).includes('failed'))).toEqual([]);
        } finally { errors.mockRestore(); app.quit(); }
    });

    it('retires biome paint when disabling planetary WorldGen paint and keeps a newer painter', async () => {
        const app = boot();
        const registry = new PlanetRegistry();
        app.insertResource(PlanetRegistryRes, registry);
        const { gen } = world(app, { surface: WorldSurface.Planet });
        const data = app.world.get(gen, WorldGen);
        registry.planets.set(gen, {
            groundGeneration: 1, radius: 1024, centre: [0, 0, 0], gravity: 0, height: () => 0, paint: null,
            layers: [], fieldNames: [], fieldsAt: null,
            sampleMany: (_directions, count) => ({ heights: new Float32Array(count) }),
        });
        try {
            await tick(app);
            const biome = registry.paintOf(gen);
            expect(biome).not.toBeNull();
            expect(registry.paintRevisionOf(gen)).toBeGreaterThan(0);

            const gens = app.getResource(WorldGenRes);
            const face = gens.built_.get(gen)!.faces![2]!.face;
            expect(face.ground(0, 0)?.y).toBe(0);
            registry.planets.set(gen, {
                ...registry.planets.get(gen)!, groundGeneration: 2,
                sampleMany: (_directions, count) => ({ heights: new Float32Array(count).fill(12) }),
            });
            await tick(app);
            const updatedFace = gens.built_.get(gen)!.faces![2]!.face;
            expect(updatedFace).not.toBe(face);
            expect(updatedFace.ground(0, 0)?.y).toBe(12);
            expect(registry.paintOf(gen)).not.toBe(biome);

            app.world.insert(gen, WorldGen, { ...data, paintGround: false });
            await tick(app);
            expect(registry.paintOf(gen)).toBeNull();
            expect(registry.paintRevisionOf(gen)).toBe(0);
            expect(app.getResource(WorldGenRes).status(gen)?.state).toBe('ready');

            app.world.insert(gen, WorldGen, { ...data, paintGround: true });
            await tick(app);
            expect(registry.paintOf(gen)).toBeTypeOf('function');
            expect(registry.paintOf(gen)).not.toBe(biome);
            const customPaint = () => [0, 1, 0, 0];
            registry.setPaint(gen, customPaint);
            app.world.remove(gen, WorldGen);
            await tick(app);
            expect(registry.paintOf(gen)).toBe(customPaint);
        } finally { app.quit(); }
    });

    it('places objects on ready ground while a separate terrain area is loading', async () => {
        const app = boot();
        const load = reservePromise<void>();
        const provider = 'test:separate-terrain-load';
        registerTerrainProvider({
            id: provider, versions: [1], range: () => [0, 10],
            sample: async ({ world: name, count }) => {
                if (name === 'far') await load.promise;
                return { heights: new Float32Array(count * count).fill(name === 'far' ? 8 : 3) };
            },
        });
        try {
            app.addPlugin(new TerrainPlugin());
            const area = (x: number, name: string) => {
                const entity = app.world.spawn();
                app.world.insert(entity, Transform, placed(x, 0, 0));
                app.world.insert(entity, Terrain, { provider, world: name, sizeX: 128, sizeZ: 128, resolution: 17, cellSize: 2 });
                return entity;
            };
            const near = area(0, 'near'), far = area(256, 'far');
            const { source } = world(app);
            const terrains = app.getResource(TerrainsRes);
            await tick(app, 20);
            expect(terrains.status(near)?.state).toBe('ready');
            expect(terrains.status(far)?.state).toBe('loading');
            expect(objects(app).length).toBeGreaterThan(5);
            expect(terrains.groundKnownAt(0, 0)).toBe(true);
            expect(terrains.groundKnownAt(256, 0)).toBe(false);
            expect(terrains.groundKnownAt(128, 0)).toBe(true);
            expect(isGroundLoadingIn(app, [-32, -32, 32, 32])).toBe(false);
            expect(isGroundLoadingIn(app, [180, -80, 330, 80])).toBe(true);

            app.world.set(source, Transform, { ...(app.world.get(source, Transform) as TransformData), ...placed(256, 0, 0) });
            await tick(app, 10);
            expect(objects(app)).toHaveLength(0);
            load.resolve();
            await tick(app, 20);
            expect(terrains.groundKnownAt(256, 0)).toBe(true);
            expect(terrains.heightAt(256, 0)).toBeCloseTo(8);
            expect(objects(app).length).toBeGreaterThan(5);
        } finally {
            load.resolve();
            app.quit({ keepRenderer: true });
        }
    });

    it.each(['code', 'file'] as const)('replaces live placement meshes after a model referenced by %s rules changes', async mode => {
        const app = boot();
        const mesh = 'assets/ore.esmesh', alias = '@uuid:5ddc7f66-987c-4423-8355-f27df4a0cc4c';
        let changedRules: WorldRules = { ...rules, id: 'test:changing-ore', recipes: [{
            ...rules.recipes[0]!, anchor: { ...rules.recipes[0]!.anchor, mesh: alias },
        }] };
        let handle = 11;
        const load = vi.fn(async () => ({ handle }));
        const unload = vi.fn();
        const assets = AssetRealm.create({ module: app.wasmModule, backend: {
            resolveUrl: path => path, fetchText: async () => JSON.stringify(changedRules), fetchBinary: async () => new ArrayBuffer(0),
        } });
        assets.setAssetRefResolver(path => path === alias ? mesh : path);
        assets.register({ type: 'mesh', extensions: ['.esmesh'], load, unload });
        assets.register(new WorldRulesAssetLoader());
        app.insertResource(Assets, assets);
        if (mode === 'code') registerWorldRules(changedRules);
        const file = 'assets/ore.esworld';
        world(app, { rules: mode === 'file' ? file : changedRules.id });
        const handles = () => new Set(app.world.getEntitiesWithComponents([PlacedObject, MeshRenderer])
            .map(entity => app.world.get(entity, MeshRenderer).mesh));
        try {
            await tick(app, 30);
            expect(handles()).toEqual(new Set([11]));
            const ids = objects(app).sort();
            assets.invalidate('assets/unrelated.esmesh');
            await tick(app, 5);
            expect(load).toHaveBeenCalledTimes(1);

            handle = 22;
            expect(assets.invalidate(mesh)).toBe(true);
            await tick(app, 30);
            expect(handles()).toEqual(new Set([22]));
            expect(objects(app).sort()).toEqual(ids);
            expect(load).toHaveBeenCalledTimes(2);
            expect(unload).toHaveBeenCalledWith({ handle: 11 });
            if (mode === 'file') {
                changedRules = { ...changedRules, recipes: [{
                    ...changedRules.recipes[0]!, anchor: { ...changedRules.recipes[0]!.anchor, interactive: 'silver' },
                }] };
                assets.invalidate(file);
                await tick(app, 30);
                const kinds = app.world.getEntitiesWithComponents([PlacedObject]).map(entity => app.world.get(entity, PlacedObject).kind);
                expect(new Set(kinds)).toEqual(new Set(['silver']));
            }
        } finally { app.quit(); assets.releaseAll(); }
    });

    it('stands its interactive placements as entities with the plan\'s ids, round the source and no further', async () => {
        const app = boot();
        const { gen } = world(app);
        await tick(app, 30);
        const gens = app.getResource(WorldGenRes);
        expect(gens.status(gen)!.state).toBe('ready');
        const ids = objects(app);
        expect(ids.length).toBeGreaterThan(5);
        expect(new Set(ids).size).toBe(ids.length);
        const plan = gens.plan(gen)!;
        const near = plan.placementsIn(-30, -30, 30, 30).map((p) => p.id);
        for (const id of near) expect(ids).toContain(id);
        for (const id of ids) expect(gens.objectOf(id)).not.toBeNull();
    });

    it('keeps a felled placement felled when its chunk is let go and made again, and forgets nothing else', async () => {
        const app = boot();
        const { source } = world(app);
        await tick(app, 30);
        const gens = app.getResource(WorldGenRes);
        const before = objects(app);
        const felled = before[0]!;
        gens.diffs('planet').remove(felled);
        await tick(app, 5);
        expect(objects(app)).not.toContain(felled);
        expect(objects(app).length).toBe(before.length - 1);
        // Walk away until it is let go, and come back.
        app.world.insert(source, Transform, placed(5000, 0, 0));
        await tick(app, 30);
        expect(objects(app)).not.toContain(before[1]);
        app.world.insert(source, Transform, placed(0, 0, 0));
        await tick(app, 30);
        expect(objects(app).sort()).toEqual(before.filter((id) => id !== felled).sort());
        // And from a save read back into a fresh world.
        const saved = JSON.parse(JSON.stringify(gens.diffs('planet').toJSON()));
        const again = boot();
        world(again);
        again.getResource(WorldGenRes).diffs('planet').load(saved);
        await tick(again, 30);
        expect(objects(again).sort()).toEqual(objects(app).sort());
    });

    it('keeps a zone clear of what it excludes, and only the chunks it reaches change', async () => {
        const app = boot();
        world(app);
        await tick(app, 30);
        const plan = app.getResource(WorldGenRes).plan()!;
        const before = objects(app);
        const home = app.world.spawn();
        app.world.insert(home, Transform, placed(0, 0, 0));
        app.world.insert(home, WorldZone, { ...WorldZone._default, kind: 'home', shape: ZoneShapeKind.Circle, radius: 12, falloff: 0, excludes: '*' });
        await tick(app, 10);
        const after = objects(app);
        expect(after.length).toBeLessThan(before.length);
        for (const id of after) {
            const p = plan.placementsIn(-100, -100, 100, 100).find((q) => q.id === id)!;
            expect(Math.hypot(p.x, p.z)).toBeGreaterThan(12);
        }
        // What stood well away from the home stands there still, under the same id.
        const far = (ids: string[]) => ids.filter((id) => { const p = plan.placementsIn(-100, -100, 100, 100).find((q) => q.id === id); return p && Math.hypot(p.x, p.z) > 50; });
        expect(far(after).sort()).toEqual(far(before).sort());
    });

    it('fails, and places nothing, for rules it does not know or a version they do not have', async () => {
        const app = boot();
        const { gen } = world(app, { rules: 'test:nowhere' });
        const old = world(app, { version: 7 }).gen;
        await tick(app, 10);
        const gens = app.getResource(WorldGenRes);
        expect(gens.status(gen)).toMatchObject({ state: 'failed' });
        expect(gens.status(old)!.reason).toMatch(/version 7/);
        expect(objects(app)).toHaveLength(0);
    });
});

describe('a zone that levels its ground', () => {
    it.skipIf(!HAS_WASM)('levels and releases the ground under a moving zone parented far from the origin', async () => {
        const core = await loadWasmModule();
        const app = App.new().connectCpp(new core.Registry(), core, { ownedRegistry: true });
        const far = 2 ** 28, provider = 'test:rebased-zone-ground';
        const height = (x: number) => 12 + Math.min(20, Math.max(-20, x - far)) / 2;
        registerTerrainProvider({
            id: provider, versions: [1], range: () => [2, 22],
            heightAt: (_world, _seed, _version, x) => height(x),
            sample: ({ x0, spacing, count }) => ({
                heights: Float32Array.from({ length: count * count }, (_, i) => height(x0 + (i % count) * spacing)),
            }),
        });
        try {
            setRenderOriginStep(16);
            app.addPlugin(new TerrainPlugin());
            app.addPlugin(new WorldGenPlugin());
            const ground = app.world.spawn(), plot = app.world.spawn();
            app.world.insert(ground, Transform, placed(far, 0, 0));
            app.world.insert(ground, Terrain, { extent: TerrainExtent.Infinite, provider, cellSize: 1, collision: false });
            const { source } = world(app);
            app.world.update(source, Transform, t => { t.position.x = far; });
            app.world.insert(plot, Transform, placed(10, 0, 0));
            app.world.setParent(plot, ground);
            app.world.insert(plot, WorldZone, { radius: 4, falloff: 1, flatten: true });
            for (let i = 0; i < 20; i++) await app.tick(1 / 60);

            const terrains = app.getResource(TerrainsRes), zones = app.getResource(WorldGenRes).zones('planet');
            expect.soft([...zones.all()][0]?.shape).toMatchObject({ x: far + 10, z: 0 });
            expect.soft(terrains.heightAt(far + 12, 0)).toBeCloseTo(height(far + 10), 5);
            app.world.update(plot, Transform, t => { t.position.x = -10; });
            for (let i = 0; i < 6; i++) await app.tick(1 / 60);
            expect.soft(terrains.heightAt(far + 12, 0)).toBeCloseTo(height(far + 12), 5);
            expect(terrains.heightAt(far - 12, 0)).toBeCloseTo(height(far - 10), 5);
        } finally {
            setRenderOriginStep(0);
            app.quit({ keepRenderer: true });
        }
    });

    it('levels to the unmodified triangle under a centre between grid points', async () => {
        const app = boot();
        try {
            app.addPlugin(new TerrainPlugin());
            const ground = app.world.spawn();
            app.world.insert(ground, Transform, placed(4, 12, -2));
            app.world.insert(ground, Terrain, {
                ...Terrain._default, extent: TerrainExtent.Infinite, height: 80, sizeX: 600, cellSize: 8,
            });
            world(app);
            await tick(app, 20);
            const terrains = app.getResource(TerrainsRes);
            const x = 31, z = -19;
            const before = terrains.heightAt(x, z)!;
            expect(before).toBeGreaterThan(12);
            expect(terrains.heightBeneathAt(x, z)).toBeCloseTo(before, 9);

            const plot = app.world.spawn();
            app.world.insert(plot, Transform, placed(x, 0, z));
            app.world.insert(plot, WorldZone, { radius: 16, falloff: 8, flatten: true });
            await tick(app, 10);
            expect(terrains.heightAt(x, z)).toBeCloseTo(before, 9);
            expect(terrains.heightAt(28, -18)).toBeCloseTo(before, 9);
            expect(terrains.heightBeneathAt(x, z)).toBeCloseTo(before, 9);
        } finally {
            app.quit({ keepRenderer: true });
        }
    });

    it('lays the terrain flat under it at the height the ground had at its centre, and gives it back when it goes', async () => {
        const app = boot();
        app.addPlugin(new TerrainPlugin());
        const ground = app.world.spawn();
        app.world.insert(ground, Transform, placed(0, 0, 0));
        app.world.insert(ground, Terrain, { ...Terrain._default, extent: TerrainExtent.Infinite, height: 80, sizeX: 600 });
        world(app);
        const plot = app.world.spawn();
        app.world.insert(plot, Transform, placed(30, 0, -20));
        app.world.insert(plot, WorldZone, { ...WorldZone._default, kind: 'building', shape: ZoneShapeKind.Box, sizeX: 30, sizeZ: 20, falloff: 10, flatten: true });
        await tick(app, 20);
        const terrains = app.getResource(TerrainsRes);
        const level = terrains.heightBeneathAt(30, -20)!;
        for (const [x, z] of [[30, -20], [20, -15], [44, -27]] as const) expect(terrains.heightAt(x, z)).toBeCloseTo(level, 6);
        app.world.despawn(plot);
        await tick(app, 5);
        // On a lattice node the surface is the ground's own sample.
        expect(terrains.heightAt(20, -16)).toBeCloseTo(terrains.heightBeneathAt(20, -16)!, 9);
    });
});

describe('authored zone lifetime', () => {
    const terrain = (app: App) => {
        app.addPlugin(new TerrainPlugin());
        const e = app.world.spawn();
        app.world.insert(e, Transform, placed(0, 0, 0));
        app.world.insert(e, Terrain, { ...Terrain._default, extent: TerrainExtent.Infinite, height: 80, sizeX: 600 });
        return app.getResource(TerrainsRes);
    };
    const plot = (app: App, scene = 'forest', id = 7) => {
        const e = app.world.spawn();
        app.world.insert(e, Transform, placed(30, 0, -20));
        app.world.insert(e, WorldZone, { radius: 12, falloff: 30, flatten: true });
        app.world.insert(e, SceneOwner, { scene, persistent: false });
        recordSceneOrigins(app, new Map([[id, e]]));
        return e;
    };
    const children = (app: App, gen: Entity) => app.world.getEntitiesWithComponents([PlacedObject])
        .filter(e => app.world.tryGet(e, Parent)?.entity === gen)
        .map(e => app.world.get(e, PlacedObject).id).sort();

    it('repeats the same falloff placements after reload and releases every authored zone and modifier', async () => {
        const app = boot();
        const terrains = terrain(app);
        const gens = app.getResource(WorldGenRes);
        expect(sceneOriginsEnabled(app)).toBe(true);
        let expected: unknown;
        for (let i = 0; i < 4; i++) {
            const { gen, source } = world(app);
            const zone = plot(app);
            await tick(app, 20);
            const placements = gens.plan(gen)!.placementsIn(-80, -80, 80, 80);
            expect(placements.length).toBeGreaterThan(10);
            if (i === 0) expected = placements;
            else expect(placements).toEqual(expected);
            expect([...gens.zones('planet').all()]).toHaveLength(1);
            expect(terrains.modifiers_.size).toBe(1);
            app.world.despawn(zone);
            app.world.despawn(gen);
            app.world.despawn(source);
            await tick(app, 2);
            expect([...gens.zones('planet').all()]).toHaveLength(0);
            expect(terrains.modifiers_.size).toBe(0);
            expect(terrains.heightAt(20, -16)).toBeCloseTo(terrains.heightBeneathAt(20, -16)!, 9);
        }
    });

    it('namespaces authored ids across additive scenes', async () => {
        const app = boot();
        world(app);
        plot(app, 'village', 7);
        plot(app, 'forest', 7);
        await tick(app);
        expect([...app.getResource(WorldGenRes).zones('planet').all()]).toHaveLength(2);
    });

    it('moves the authored projection when the world name changes, preserving game zones and saved changes', async () => {
        const app = boot();
        const terrains = terrain(app);
        const { gen } = world(app);
        plot(app);
        const gens = app.getResource(WorldGenRes);
        const savedZone = { id: 'built-home', kind: 'home', shape: { type: 'circle' as const, x: 200, z: 200, radius: 10 }, falloff: 5, priority: 0, excludes: ['*'], flatten: 10 };
        gens.zones('planet').set(savedZone);
        gens.diffs('planet').remove('saved-placement');
        await tick(app, 5);
        expect(terrains.modifiers_.size).toBe(2);
        app.world.insert(gen, WorldGen, { ...app.world.get(gen, WorldGen), world: 'new-world' });
        await tick(app, 5);
        expect([...gens.zones('planet').all()]).toEqual([savedZone]);
        expect(gens.diffs('planet').isRemoved('saved-placement')).toBe(true);
        expect([...gens.zones('new-world').all()]).toHaveLength(1);
        expect(terrains.modifiers_.size).toBe(1);
        app.world.remove(gen, WorldGen);
        await tick(app, 2);
        expect([...gens.zones('new-world').all()]).toHaveLength(0);
        expect(terrains.modifiers_.size).toBe(0);
        gens.zones('planet').set({ ...savedZone, flatten: 20 });
        expect(terrains.modifiers_.size).toBe(0);
        world(app);
        await tick(app, 5);
        expect(terrains.modifiers_.size).toBe(2);
    });

    it('updates all live generators without replacing game listeners, and keeps terrain effects until the last one leaves', async () => {
        const app = boot();
        const terrains = terrain(app);
        const a = world(app).gen, b = world(app).gen;
        const gens = app.getResource(WorldGenRes);
        const zoneChanged = vi.fn(), diffChanged = vi.fn();
        gens.zones('planet').onChange = zoneChanged;
        gens.diffs('planet').onChange = diffChanged;
        await tick(app, 30);
        const before = children(app, a);
        expect(before.length).toBeGreaterThan(5);
        expect(children(app, b)).toEqual(before);
        const zone = plot(app);
        await tick(app, 20);
        const after = children(app, a);
        expect(after.length).toBeLessThan(before.length);
        expect(children(app, b)).toEqual(after);
        expect(zoneChanged).toHaveBeenCalled();
        gens.diffs('planet').remove(after[0]!);
        await tick(app, 10);
        expect(children(app, a)).toEqual(after.slice(1));
        expect(children(app, b)).toEqual(after.slice(1));
        expect(diffChanged).toHaveBeenCalledWith(after[0]);
        app.world.despawn(b);
        await tick(app, 2);
        expect(terrains.modifiers_.size).toBe(1);
        expect(terrains.paint_).not.toBeNull();
        expect([...gens.zones('planet').all()]).toHaveLength(1);
        app.world.despawn(zone);
        await tick(app, 20);
        expect(children(app, a)).toEqual(before.filter(id => id !== after[0]));
        app.world.despawn(a);
        await tick(app, 2);
        expect(terrains.modifiers_.size).toBe(0);
        expect(terrains.paint_).toBeNull();
    });

    it('detaches retired plans on seed rebuild and plugin cleanup', async () => {
        const app = boot();
        const terrains = terrain(app);
        const { gen } = world(app);
        plot(app);
        await tick(app, 5);
        const gens = app.getResource(WorldGenRes);
        const retired = vi.spyOn(gens.plan(gen)!, 'invalidate');
        app.world.insert(gen, WorldGen, { ...app.world.get(gen, WorldGen), seed: 4 });
        await tick(app, 5);
        retired.mockClear();
        gens.zones('planet').set({ id: 'new', kind: 'home', shape: { type: 'circle', x: 0, z: 0, radius: 10 }, falloff: 2, priority: 0, excludes: ['*'], flatten: 20 });
        expect(retired).not.toHaveBeenCalled();
        expect(terrains.modifiers_.size).toBe(2);
        // cleanup owns all generated effects even if the authored entities still exist.
        new WorldGenPlugin().cleanup(app);
        expect([...gens.zones('planet').all()].map(z => z.id)).toEqual(['new']);
        expect(terrains.modifiers_.size).toBe(0);
        expect(terrains.paint_).toBeNull();
        gens.zones('planet').delete('new');
        expect(retired).not.toHaveBeenCalled();
    });
});

describe('the chunks a layer is drawn in', () => {
    it('keep the authored side where it is at least a sixth of the draw distance', () => {
        expect(layerChunkSize({ chunkSize: 32, drawDistance: 60 })).toBe(32);
        expect(layerChunkSize({ drawDistance: 120 })).toBe(64);
    });

    it('grow to a sixth of a far-reaching draw distance, so a frame looks at a few dozen of them and not hundreds', () => {
        expect(layerChunkSize({ chunkSize: 8000, drawDistance: 100000 })).toBe(Math.ceil(100000 / CHUNKS_PER_REACH));
        const side = layerChunkSize({ chunkSize: 8000, drawDistance: 100000 });
        expect(Math.ceil((2 * 100000) / side) ** 2).toBeLessThanOrEqual((2 * CHUNKS_PER_REACH + 1) ** 2);
    });
});
