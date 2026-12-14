// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { ensureBuiltinComponentsRegistered, getComponent, MeshRenderer, Transform } from '../src/ecs/component';
import { Assets } from '../src/asset/AssetPlugin';
import type { Assets as AssetsApi } from '../src/asset/Assets';
import { ownedAssetLease } from '../src/asset/AssetLease';
import { MeshChannel, MeshChannelType, packChannels, type MeshData } from '../src/asset/meshFormat';
import { PlacedFoliage, PlacedFoliagePlugin } from '../src/foliage/placedFoliage';
import { PlacedBands } from '../src/foliage/placedBands';
import { buildPlacements, PLACEMENT_FLOATS, type Plant } from '../src/foliage/builder';
import { prepareKinds, releaseKinds, PlantGrowth, type GrownCell } from '../src/foliage/plantGrowth';
import { PLANT_LEVELS, plantLevelDistance } from '../src/foliage/plantLevels';
import { GENERATED_LOD_SIZES, lodSizeAtDistance } from '../src/render/lodDistance';
import type { PlacedKind } from '../src/foliage/plantKind';
import { WorldGen, WorldGenPlugin, WorldGenRes } from '../src/worldgen/worldgenPlugin';
import type { WorldRules } from '../src/worldgen/rules';
import { WorldStreamingSource } from '../src/residency/components';
import { chunksOf } from '../src/residency/chunks';
import { QualityController, type QualityMode } from '../src/render/quality';
import { Quality } from '../src/render/qualityRuntime';
import { q } from '../src/math/quat';
import { createMockModule } from './mocks/wasm';

const kind: PlacedKind = {
    parts: [{ mesh: 'leaf.mesh', lod1Mesh: '', material: 'leaf.material', texture: 'leaf.png', soft: .5, tint: [1,1,1,1], opaque: true }],
    lodDistance: 20, drawDistance: 30, far: [], farDistance: 0,
};
const rules: WorldRules = {
    id: 'test:lifetime', versions: [1], plants: { leaf: kind },
    biomes: [{ id: 'plain', conditions: [], recipes: [{ recipe: 'leaf', layer: 'plants', density: 1 }] }],
    recipes: [{ id: 'leaf', version: 1, anchor: { id: 'leaf', plant: 'leaf', footprint: .1 } }],
    layers: [{ id: 'plants', spacing: 10, drawDistance: 30, chunkSize: 16 }],
};
function triangle(): MeshData {
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
    ]);
    return { channels, vertexStride, vertexCount: 3,
        vertices: new Uint8Array(new Float32Array([0,0,0,0,0,1, 1,0,0,0,0,1, 0,1,0,0,0,1]).buffer),
        indices: new Uint32Array([0,1,2]), aabbMin: [0,0,0], aabbMax: [1,1,0] };
}
function assetFixture(worldRules = rules) {
    let next = 1;
    const receipts = new Set<number>(), generated = new Set<number>(), handles = new Map<string, number>();
    const calls: string[] = [];
    let barrier: Promise<void> | undefined;
    let heldType = '';
    let heldPath = '';
    let fail = '';
    const sourceListeners = new Set<(path: string) => void>();
    const invalidateListeners = new Set<(e: { ref: string; type: string }) => void>();
    const acquire = async (type: string, path: string) => {
        calls.push(`${type}:${path}`);
        if (barrier && (!heldType || heldType === type) && (!heldPath || heldPath === path)) await barrier;
        if (type === fail) throw new Error('test failed ' + type);
        const id = next++; receipts.add(id);
        const key = `${type}:${path}`;
        if (!handles.has(key)) handles.set(key, next++);
        const value = type === 'world-rules' ? worldRules : { handle: handles.get(key)! };
        return ownedAssetLease(key, 1, value, () => { receipts.delete(id); });
    };
    const api = {
        acquireTyped: acquire, acquireTexture: (path: string) => acquire('texture', path),
        noteMeshSurface: (surface: { material?: string; texture?: string }) => {
            calls.push(`surface:${surface.material ?? ''}|${surface.texture ?? ''}`);
        },
        readMeshData: async () => triangle(),
        createMesh: () => { const h = next++; generated.add(h); return h; },
        releaseBuiltMesh: (h: number) => { generated.delete(h); },
        onInvalidate: (listener: (e: { ref: string; type: string }) => void) => { invalidateListeners.add(listener); return () => { invalidateListeners.delete(listener); }; }, sourceIdentity: (path: string) => path,
        onSourceChanged: (listener: (path: string) => void) => { sourceListeners.add(listener); return () => { sourceListeners.delete(listener); }; },
    } as unknown as AssetsApi;
    return { api, receipts, generated, calls, hold: (p: Promise<void> | undefined, type = '', path = '') => {
        barrier = p; heldType = type; heldPath = path;
    }, fail: (type: string) => { fail = type; },
    changeSource: (path: string) => { for (const listener of sourceListeners) listener(path); },
    invalidate: (ref: string, type: string) => { for (const listener of invalidateListeners) listener({ ref, type }); } };
}
function boot(assets: AssetsApi) {
    setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
    const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
    app.insertResource(Assets, assets);
    const source = app.world.spawn(); app.world.insert(source, Transform, {}); app.world.insert(source, WorldStreamingSource, {});
    return app;
}
const tick = async (app: App, count = 20) => { for (let n=0;n<count;n++) { await app.tick(1/60); await Promise.resolve(); } };

it('keeps a placed proxy visible until all of the near parts are ready', async () => {
    const assets = assetFixture();
    const app = boot(assets.api);
    const { world } = app;
    const kinds = [{ ...kind, far: kind.parts, farDistance: 90 }];
    const ready = await prepareKinds(assets.api, kinds);
    const bands = new PlacedBands(world);
    const near: GrownCell = { entity: world.spawn(), handles: [], dead: false };
    const far: GrownCell = { entity: world.spawn(), handles: [], dead: false };
    bands.setView(20, kinds, 1);
    bands.prepare(far, 0, kinds, ready);
    const farGroup = far.drawBand!.parentOf(0);
    far.drawBand!.ready(0);
    bands.publish(far, 0, 'far');
    bands.prepare(near, 0, kinds, ready);
    bands.publish(near, 0, 'near');
    const nearGroup = near.drawBand!.parentOf(0);
    expect(world.isEntitySelfActive(farGroup)).toBe(true);
    expect(world.isEntitySelfActive(nearGroup)).toBe(false);

    near.drawBand!.ready(0);
    expect(world.isEntitySelfActive(farGroup)).toBe(false);
    expect(world.isEntitySelfActive(nearGroup)).toBe(true);
    bands.setView(40, kinds, 1);
    expect(world.isEntitySelfActive(farGroup)).toBe(true);
    expect(world.isEntitySelfActive(nearGroup)).toBe(false);
    bands.release(far, 0, 'far');
    expect(world.isEntitySelfActive(nearGroup)).toBe(true);
    releaseKinds(ready);
});

describe('owned asset receipts', () => {
    it('disposes once after the last holder and never resurrects a spent receipt', () => {
        const dispose = vi.fn(), owner = ownedAssetLease('mesh', 7, {}, dispose), child = owner.retain()!;
        owner.release(); owner.release(); expect(owner.retain()).toBeNull(); expect(dispose).not.toHaveBeenCalled();
        const last = child.retain()!; child.release(); expect(dispose).not.toHaveBeenCalled();
        last.release(); last.release(); expect(last.retain()).toBeNull(); expect(dispose).toHaveBeenCalledTimes(1);
    });
});
describe('foliage resource lifetime', () => {
    it.each([
        { mode: 'high' as QualityMode, layerReach: 18, handoff: 18 },
        { mode: 'low' as QualityMode, layerReach: 18, handoff: 15 },
        { mode: 'high' as QualityMode, layerReach: 65, handoff: 30 },
    ])('matches generated near and far vegetation at $handoff ($mode quality, $layerReach streaming)', async ({ mode, layerReach, handoff }) => {
        ensureBuiltinComponentsRegistered();
        const fixture = assetFixture({
            ...rules,
            plants: { leaf: { ...kind, far: [{ ...kind.parts[0]!, mesh: 'cards.mesh' }], farDistance: 60 } },
            layers: [{ ...rules.layers[0]!, drawDistance: layerReach }],
        });
        const app = boot(fixture.api), world = app.world;
        try {
            app.insertResource(Quality, new QualityController({ mode }));
            app.addPlugin(new WorldGenPlugin());
            const forest = world.spawn();
            world.insert(forest, Transform, {});
            world.insert(forest, WorldGen, { rules: 'forest.esworld', world: 'handoff' });
            await tick(app, 80);
            const instances = getComponent('MeshInstances')!;
            const sets = world.getEntitiesWithComponents([instances]).map(entity => world.get(entity, instances) as { minDistance: number; drawDistance: number });
            expect(new Set(sets.filter(set => set.minDistance === 0).map(set => set.drawDistance))).toEqual(new Set([handoff]));
            expect(new Set(sets.filter(set => set.drawDistance === 60).map(set => set.minDistance))).toEqual(new Set([handoff]));
        } finally { app.quit(); }
    });

    it('uploads one set of filtered placements for all LODs of a mesh part', async () => {
        ensureBuiltinComponentsRegistered();
        const fixture = assetFixture();
        const app = boot(fixture.api);
        const tree = { ...kind, lod2Distance: 25, parts: [{ ...kind.parts[0]!, lod2Mesh: 'leaf-low.mesh' }] };
        const ready = await prepareKinds(fixture.api, [tree]);
        const growth = new PlantGrowth();
        const parent = app.world.spawn();
        app.world.insert(parent, Transform, {});
        const cell: GrownCell = { entity: parent, handles: [], dead: false, sets: [] };
        const plants: Plant[] = [
            { x: 3, y: 2, z: 1, yaw: 0.2, scale: 0.8, phase: 0, shade: 1 },
            { x: 8, y: 7, z: 6, yaw: 0.4, scale: 1, phase: 0, shade: 1, up: [0.3, 0.9, 0.1] },
        ];
        const heap = new Uint8Array(256);
        const uploads: { entity: number; data: Float32Array }[] = [];
        Object.assign(app.wasmModule!, { HEAPU8: heap, _malloc: () => 16, _free: () => {},
            meshInstances_set: (_registry: unknown, entity: number, ptr: number, count: number) => {
                uploads.push({ entity, data: new Float32Array(heap.buffer, ptr, count * PLACEMENT_FLOATS).slice() });
            },
        });
        growth.observer_ = { placementsOf: () => plants.slice(1), removeCell: () => {} };
        growth.growCell(app, cell, [tree], ready, new Map([[0, plants]]));
        growth.step(app);
        expect(cell.sets).toHaveLength(1);
        const placement = app.world.get(cell.sets![0]!.entity, getComponent('MeshInstances')!);
        expect(placement).toMatchObject({ lod2Mesh: ready.kinds[0]![0]!.lod2, lod2Distance: 25, drawDistance: 30 });
        expect(uploads).toEqual(cell.sets!.map(({ entity }) => ({ entity, data: buildPlacements(plants.slice(1)) })));
        growth.release(app, cell);
        releaseKinds(ready);
    });
    describe('a world plant that names no cheaper mesh', () => {
        const rock: PlacedKind = {
            parts: [{ mesh: 'rock.mesh', lod1Mesh: '', material: 'rock.material', texture: '', tint: [1, 1, 1, 1], opaque: true }],
            lodDistance: 0, drawDistance: 600, far: [], farDistance: 0,
        };
        const grow = (app: App, kinds: PlacedKind[], ready: Awaited<ReturnType<typeof prepareKinds>>) => {
            const growth = new PlantGrowth();
            const parent = app.world.spawn();
            app.world.insert(parent, Transform, {});
            const cell: GrownCell = { entity: parent, handles: [], dead: false, sets: [] };
            growth.observer_ = { placementsOf: () => [], removeCell: () => {} };
            growth.growCell(app, cell, kinds, ready, new Map([[0, [{ x: 0, y: 0, z: 0, yaw: 0, scale: 1, phase: 0, shade: 1 }]]]));
            growth.step(app);
            return app.world.get(cell.sets![0]!.entity, getComponent('MeshInstances')!);
        };
        const radius = Math.hypot(1, 1, 0) / 2;

        it('draws the levels a build baked for it, from where its size says, and casts shadows as its kind says', async () => {
            ensureBuiltinComponentsRegistered();
            const f = assetFixture(), app = boot(f.api);
            const [nearLevel, farLevel] = PLANT_LEVELS;
            const builtLevels = [{ mesh: 'rock.level1.esmesh', level: nearLevel }, { mesh: 'rock.level3.esmesh', level: farLevel }];
            const baked = [{ ...rock, parts: [{ ...rock.parts[0]!, builtLevels }] }];
            const ready = await prepareKinds(f.api, baked);
            const part = ready.kinds[0]![0]!;
            expect(f.calls).toContain('mesh:rock.level1.esmesh');
            expect(f.calls).toContain('mesh:rock.level3.esmesh');
            const near = plantLevelDistance(radius, nearLevel), far = plantLevelDistance(radius, farLevel);
            expect(part.levelsAt).toEqual([near, far]);
            expect(near).toBeLessThan(far);
            expect(lodSizeAtDistance(radius, near)).toBeCloseTo(GENERATED_LOD_SIZES[nearLevel]!);
            expect(lodSizeAtDistance(radius, far)).toBeCloseTo(GENERATED_LOD_SIZES[farLevel]!);
            expect(grow(app, baked, ready)).toMatchObject({ lod1Mesh: part.lod1, lodDistance: near, lod2Mesh: part.lod2, lod2Distance: far, shadowDistance: 0 });
            releaseKinds(ready);
        });

        it('takes over from where the level it has says, when only the far one was worth making', async () => {
            const f = assetFixture();
            const farLevel = PLANT_LEVELS[1];
            const ready = await prepareKinds(f.api, [rock], async () => [{ mesh: triangle(), level: farLevel }]);
            expect(ready.kinds[0]![0]!.levelsAt).toEqual([plantLevelDistance(radius, farLevel), 0]);
            expect(ready.kinds[0]![0]!.lod2).toBeUndefined();
            releaseKinds(ready);
        });

        it('makes them with the maker a host lends, once for every kind that shares the mesh, and gives them back', async () => {
            const f = assetFixture();
            const make = vi.fn(async () => PLANT_LEVELS.map(level => ({ mesh: triangle(), level })));
            const ready = await prepareKinds(f.api, [rock, rock], make);
            expect(make).toHaveBeenCalledTimes(1);
            const part = ready.kinds[0]![0]!;
            expect(part.lod1).not.toBe(0);
            expect(part.lod2).not.toBe(part.lod1);
            expect(ready.kinds[1]![0]!.lod1).toBe(part.lod1);
            expect(ready.kinds[1]![0]!.lod2).toBe(part.lod2);
            expect(part.levelsAt).toEqual(PLANT_LEVELS.map(level => plantLevelDistance(radius, level)));
            expect(f.generated.size).toBe(2);
            releaseKinds(ready);
            expect(f.generated.size).toBe(0);
        });

        it('keeps the distance its kind gives, and the cheaper mesh a part names', async () => {
            ensureBuiltinComponentsRegistered();
            const f = assetFixture(), app = boot(f.api);
            const make = vi.fn(async () => [{ mesh: triangle(), level: PLANT_LEVELS[0] }]);
            const near = [{ ...rock, lodDistance: 15 }];
            const ready = await prepareKinds(f.api, near, make);
            expect(grow(app, near, ready)).toMatchObject({ lodDistance: 15, lod2Mesh: 0, shadowDistance: 30 });
            releaseKinds(ready);
            await prepareKinds(f.api, [{ ...rock, parts: [{ ...rock.parts[0]!, lod1Mesh: 'rock-low.mesh' }] }], make);
            expect(make).toHaveBeenCalledTimes(1);
        });

        it('draws it whole where nothing made or baked its levels', async () => {
            const f = assetFixture();
            const ready = await prepareKinds(f.api, [rock]);
            expect(ready.kinds[0]![0]).toMatchObject({ lod1: 0 });
            expect(ready.kinds[0]![0]!.levelsAt).toBeUndefined();
            releaseKinds(ready);
        });
    });
    it('thins a kind out over the end of its reach when asked, and not where a far version takes over there', async () => {
        ensureBuiltinComponentsRegistered();
        const f = assetFixture(), app = boot(f.api);
        const cover = { ...kind, fadeShare: 0.3 };
        const ready = await prepareKinds(f.api, [cover]);
        const growth = new PlantGrowth();
        const parent = app.world.spawn();
        app.world.insert(parent, Transform, {});
        const cell: GrownCell = { entity: parent, handles: [], dead: false, sets: [] };
        growth.observer_ = { placementsOf: () => [], removeCell: () => {} };
        const plants: Plant[] = [{ x: 0, y: 0, z: 0, yaw: 0, scale: 1, phase: 0, shade: 1 }];
        growth.growCell(app, cell, [cover], ready, new Map([[0, plants]]));
        growth.step(app);
        expect(app.world.get(cell.sets![0]!.entity, getComponent('MeshInstances')!)).toMatchObject({ fadeShare: 0.3, drawDistance: 30 });
        growth.growFar(app, cell, [{ ...cover, far: cover.parts, farDistance: 90 }], { ...ready, far: ready.kinds }, new Map([[0, plants]]));
        const farSet = cell.sets!.at(-1)!.entity;
        expect(app.world.get(farSet, getComponent('MeshInstances')!)?.fadeShare ?? 0).toBe(0);
        releaseKinds(ready);
    });

    it("reads a plant's fade from the rules and keeps it through every colouring", async () => {
        const { parseWorldRules } = await import('../src/worldgen/rulesAsset');
        const { expandPlants } = await import('../src/worldgen/plants');
        const parsed = parseWorldRules({ ...rules, plants: { leaf: { ...kind, fadeShare: 0.4, tints: [[1, 1, 1], [0.9, 0.8, 0.7]] } } });
        expect(parsed.plants!.leaf!.fadeShare).toBe(0.4);
        expect(expandPlants(parsed.plants!).kinds.map(k => k.fadeShare)).toEqual([0.4, 0.4]);
    });

    it('shares assets and softened geometry across tint variants, then returns every acquisition', async () => {
        const f=assetFixture(), ready=await prepareKinds(f.api,[kind,kind]);
        expect(f.calls).toEqual(['surface:leaf.material|leaf.png','mesh:leaf.mesh','material:leaf.material','texture:leaf.png']);
        expect(ready.kinds[0]![0]!.mesh).toBe(ready.kinds[1]![0]!.mesh);
        expect(f.generated.size).toBe(1); releaseKinds(ready);
        expect(f.receipts.size).toBe(0); expect(f.generated.size).toBe(0);
    });
    it('says the material and texture of a part are drawn on meshes before it loads them, so streaming starts them small', async () => {
        const f=assetFixture(); await prepareKinds(f.api,[kind]);
        const noted = f.calls.indexOf('surface:leaf.material|leaf.png');
        expect(noted).toBeGreaterThanOrEqual(0);
        expect(noted).toBeLessThan(f.calls.indexOf('material:leaf.material'));
        expect(noted).toBeLessThan(f.calls.indexOf('texture:leaf.png'));
    });
    it('rolls back partial preparation, including composed meshes, if a material fails', async () => {
        const f=assetFixture(); f.fail('material');
        await expect(prepareKinds(f.api,[kind])).rejects.toThrow('test failed');
        expect(f.receipts.size).toBe(0); expect(f.generated.size).toBe(0);
    });
    it('starts independent foliage parts together and publishes them in authored order', async () => {
        const f = assetFixture();
        let resume!: () => void;
        const first = kind.parts[0]!, second = { ...first, mesh: 'branch.mesh' };
        f.hold(new Promise<void>(resolve => { resume = resolve; }), 'mesh', first.mesh);
        const loading = prepareKinds(f.api, [{ ...kind, parts: [first, second] }]);
        await vi.waitFor(() => expect(f.calls).toContain('texture:leaf.png'));
        resume();
        const ready = await loading;
        expect(ready.kinds[0]!.map(({ part }) => part.mesh)).toEqual([first.mesh, second.mesh]);
        expect(f.calls.filter(call => call === 'material:leaf.material')).toHaveLength(1);
        releaseKinds(ready);
        expect(f.receipts.size).toBe(0);
    });
    it('waits for active foliage acquisitions before rolling a failed preparation back', async () => {
        const f = assetFixture();
        let resume!: () => void;
        const late = { ...kind.parts[0]!, mesh: 'branch.mesh', material: '', texture: 'branch.png' };
        f.hold(new Promise<void>(resolve => { resume = resolve; }), 'texture');
        f.fail('material');
        let rejected = false;
        const failure = expect(prepareKinds(f.api, [{ ...kind, parts: [...kind.parts, late] }]).catch(error => {
            rejected = true;
            throw error;
        })).rejects.toThrow('test failed material');
        await vi.waitFor(() => expect(f.calls).toContain('texture:branch.png'));
        expect(rejected).toBe(false);
        resume();
        await failure;
        expect(f.receipts.size).toBe(0);
        expect(f.generated.size).toBe(0);
    });
    it('keeps a retiring generation alive for a published cell and cancels its queued growth on release', async () => {
        const f=assetFixture(),app=boot(f.api),ready=await prepareKinds(f.api,[kind]),growth=new PlantGrowth();
        const e=app.world.spawn();app.world.insert(e,Transform,{});
        const cell:GrownCell={entity:e,handles:[],dead:false};
        growth.growCell(app,cell,[kind],ready,new Map([[0,[{x:0,y:0,z:0,yaw:0,scale:1,phase:0,shade:1}]]]));
        releaseKinds(ready);expect(f.generated.size).toBe(1);expect(f.receipts.size).toBe(3);
        growth.release(app,cell);growth.step(app);expect(growth.made).toBe(0);
        expect(f.generated.size).toBe(0);expect(f.receipts.size).toBe(0);
    });
    it('releases late preparation after a placed field has disappeared', async () => {
        const f=assetFixture();let resume!:()=>void;f.hold(new Promise<void>(r=>{resume=r;}));
        const app=boot(f.api);app.addPlugin(new PlacedFoliagePlugin());const e=app.world.spawn();
        app.world.insert(e,Transform,{});app.world.insert(e,PlacedFoliage,{kinds:[kind],records:[0,0,0,0,0,1]});
        await tick(app,1);app.world.despawn(e);await tick(app,1);f.hold(undefined);resume();await tick(app);
        expect(f.receipts.size).toBe(0);expect(f.generated.size).toBe(0);
    });
    it('bounds resources across generated-world seed changes and releases them after removal', async () => {
        const f=assetFixture(),app=boot(f.api);app.addPlugin(new WorldGenPlugin());const e=app.world.spawn();
        app.world.insert(e,Transform,{});app.world.insert(e,WorldGen,{rules:'forest.esworld',world:'lifetime',seed:1});
        await tick(app,60);expect(app.getResource(WorldGenRes).status(e)?.state).toBe('ready');
        const baseline=f.receipts.size;expect(baseline).toBe(4);expect(f.generated.size).toBe(1);
        for(let seed=2;seed<6;seed++){
            app.world.insert(e,WorldGen,{rules:'forest.esworld',world:'lifetime',seed});await tick(app,60);
            expect(f.receipts.size).toBe(baseline);expect(f.generated.size).toBe(1);
        }
        app.world.despawn(e);await tick(app);expect(f.receipts.size).toBe(0);expect(f.generated.size).toBe(0);
        expect(chunksOf(app).pending).toBe(0);
    });
    it('releases a late world-rules acquisition after the generator was removed', async () => {
        const f=assetFixture();let resume!:()=>void;f.hold(new Promise<void>(r=>{resume=r;}));
        const app=boot(f.api);app.addPlugin(new WorldGenPlugin());const e=app.world.spawn();
        app.world.insert(e,Transform,{});app.world.insert(e,WorldGen,{rules:'forest.esworld',world:'late'});
        await tick(app,1);app.world.despawn(e);await tick(app,1);f.hold(undefined);resume();await tick(app);
        expect(f.receipts.size).toBe(0);expect(f.generated.size).toBe(0);
    });
    it('releases late plant preparation after a generated world was removed', async () => {
        const f=assetFixture();let resume!:()=>void;f.hold(new Promise<void>(r=>{resume=r;}),'mesh');
        const app=boot(f.api);app.addPlugin(new WorldGenPlugin());const e=app.world.spawn();
        app.world.insert(e,Transform,{});app.world.insert(e,WorldGen,{rules:'forest.esworld',world:'late-plants'});
        await tick(app,4);expect(f.calls).toContain('mesh:leaf.mesh');app.world.despawn(e);await tick(app,1);
        f.hold(undefined);resume();await tick(app);
        expect(f.receipts.size).toBe(0);expect(f.generated.size).toBe(0);
    });
    it('streams hand-placed plants at their rotated and mirrored position', async () => {
        const fixture = assetFixture(), app = boot(fixture.api), world = app.world;
        app.addPlugin(new PlacedFoliagePlugin());
        const field = world.spawn();
        world.insert(field, Transform);
        world.insert(field, PlacedFoliage, {
            sizeX: 160, sizeZ: 20, cellSize: 10,
            kinds: [{ ...kind, drawDistance: 8, lodDistance: 4, far: kind.parts, farDistance: 16 }],
            records: [0, 72, 0, 0, 0, 1],
        });
        const meshCount = () => world.getEntitiesWithComponents([MeshRenderer]).length;
        const source = world.getEntitiesWithComponents([WorldStreamingSource])[0]!;
        world.insert(source, Transform, { worldPosition: { x: 0, y: 0, z: -72 } });
        await tick(app);
        expect(meshCount()).toBe(0);

        const turn = q.axis('y', Math.PI / 2);
        world.insert(field, Transform, { worldRotation: turn, worldScale: { x: 1, y: 1, z: 1 } });
        await tick(app);
        expect(meshCount()).toBe(2);

        world.insert(field, Transform, { worldRotation: turn, worldScale: { x: -1, y: 1, z: 1 } });
        await tick(app);
        expect(meshCount()).toBe(0);
        world.insert(source, Transform, { worldPosition: { x: 0, y: 0, z: 72 } });
        await tick(app);
        expect(meshCount()).toBe(2);
    });

    it('reads a placed plant again when one of its files changes on disk, and not when another file does', async () => {
        const f=assetFixture(),app=boot(f.api);app.addPlugin(new PlacedFoliagePlugin());const e=app.world.spawn();
        app.world.insert(e,Transform,{});
        app.world.insert(e,PlacedFoliage,{sizeX:32,sizeZ:32,cellSize:16,kinds:[kind],records:[0,0,0,0,0,1]});
        await tick(app,30);
        const reads=()=>f.calls.filter(c=>c==='texture:leaf.png').length;
        expect(reads()).toBe(1);
        f.changeSource('rock.png');await tick(app,30);expect(reads()).toBe(1);
        f.changeSource('leaf.png');await tick(app,30);expect(reads()).toBe(2);
        // A material made again because a texture it reads changed: its own file did not.
        const materials=()=>f.calls.filter(c=>c==='material:leaf.material').length;
        const before=materials();f.invalidate('leaf.material','material');await tick(app,30);expect(materials()).toBe(before+1);
        expect(f.receipts.size).toBe(3);expect(f.generated.size).toBe(1);
        app.world.despawn(e);await tick(app);expect(f.receipts.size).toBe(0);expect(f.generated.size).toBe(0);
    });

    it('releases replaced placed-foliage generations after their cells have changed', async () => {
        const f=assetFixture(),app=boot(f.api);app.addPlugin(new PlacedFoliagePlugin());const e=app.world.spawn();
        app.world.insert(e,Transform,{});
        for(let x=0;x<4;x++) {
            app.world.insert(e,PlacedFoliage,{sizeX:32,sizeZ:32,cellSize:16,kinds:[kind],records:[0,x,0,0,0,1]});
            await tick(app,30);expect(f.receipts.size).toBe(3);expect(f.generated.size).toBe(1);
        }
        app.world.despawn(e);await tick(app);expect(f.receipts.size).toBe(0);expect(f.generated.size).toBe(0);
    });
});
