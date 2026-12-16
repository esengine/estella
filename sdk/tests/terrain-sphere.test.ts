// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { PAGE_SHARE } from '../src/terrain/pageFit';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { RuntimeConfig } from '../src/defaults';
import { MeshRenderer, Transform } from '../src/ecs/component';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { defineSystem, Schedule } from '../src/ecs/system';
import { DeviceStatus } from '../src/render/renderer';
import { pendingScenePreparation } from '../src/render/shaderWarmup';
import { Material } from '../src/render/material';
import type { Entity } from '../src/types';
import { initResourceManager, shutdownResourceManager, textureRefill } from '../src/wasm/resourceManager';
import type { CppResourceManager } from '../src/wasm';
import { PageTable, PAGE_SIDE, PAGE_TEXELS, PATCH_CELLS, type PageImage } from '../src/terrain/pages';
import { resolvePlanetPageCut } from '../src/terrain/planetPageCut';
import { Planet, PlanetPlugin, Planets } from '../src/terrain/planetPlugin';
import { sphereEdgeMorph } from '../src/terrain/planetEdgeStitch';
import { planetPageJoin, PlanetPageJoins } from '../src/terrain/planetPageJoins';
import { registerPlanetProvider, type PlanetSamples } from '../src/terrain/planetProvider';
import { samplePlanetPoint } from '../src/terrain/planetPointSamples';
import { PlanetRegistry, PlanetRegistryRes } from '../src/terrain/planetQuery';
import { RigidBody3D } from '../src/physics3d/Physics3DComponents';
import { CollisionGeometryRes } from '../src/runtime/collisionGeometry';
import { createMockModule } from './mocks/wasm';
import { makePlanetPage, preparePlanetPage, type PlanetPageSource } from '../src/terrain/planetPages';
import {
    FACES, direction, faceOf, fitSphereRange, levelsFor, nodeAt, nodeBound, nodeDirections, nodeDistance, nodeHeightBox, nodePoint, nodeRect, orthographicSphereEye, perspectiveSphereTarget, selectSphereNodes, sphereNodeKey, type SphereNode, type SphereTreeParams,
} from '../src/terrain/sphere';
import { setDeviceGenerationReader } from '../src/render/deviceSource';

const device = vi.hoisted(() => ({ generation: 0, status: 0 }));
vi.mock('../src/render/renderer', async importOriginal => ({
    ...await importOriginal<typeof import('../src/render/renderer')>(),
    deviceGeneration: () => device.generation,
    getDeviceStatus: () => device.status,
}));

const planet: SphereTreeParams = { radius: 4000, minHeight: -30, maxHeight: 200, leafSize: 48, range0: 180 };
const levels = levelsFor(planet.radius, planet.leafSize);

/** A reproducible stream of directions all over the sphere. */
function* directions(count: number): Generator<[number, number, number]> {
    let a = 12345;
    const next = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
    for (let i = 0; i < count; i++) {
        const z = next() * 2 - 1, t = next() * Math.PI * 2, r = Math.sqrt(1 - z * z);
        yield [r * Math.cos(t), r * Math.sin(t), z];
    }
}

describe('a planet as a cube', () => {
    it('maps both endpoints of fine edges into the coarse atlas across all cube faces', () => {
        const levels = 7;
        for (let face = 0; face < FACES.length; face++) for (let edge = 0; edge < 4; edge++) {
            const xEdge = edge < 2, high = edge % 2 === 1;
            const line = high ? 63 : 0;
            const fine = { face, level: 0, ix: xEdge ? line : 15, iz: xEdge ? 15 : line };
            const { u0, v0, span } = nodeRect(levels, fine);
            const outside = high ? 1.0001 : -1.0001;
            const over = xEdge ? direction(face, outside, v0 + span / 2) : direction(face, u0 + span / 2, outside);
            const across = faceOf(...over);
            const coarse = nodeAt(levels, across.face, 5, across.u, across.v);
            expect(coarse.face).not.toBe(face);
            const [slotLow, slotHigh, flags, faceSegment] = planetPageJoin(levels, fine, edge, coarse, 467);
            expect(slotLow | (slotHigh << 8)).toBe(467);
            expect(faceSegment >> 5).toBe(coarse.face);
            const side = flags & 3;
            const rect = nodeRect(levels, coarse);
            for (const end of [0, 1]) {
                const tangent = ((faceSegment & 31) + ((flags & 4) ? 1 - end : end)) / 2 ** (flags >> 3);
                const [u, v] = side < 2 ? [side, tangent] : [tangent, side - 2];
                const decoded = direction(coarse.face, rect.u0 + u * rect.span, rect.v0 + v * rect.span);
                const expected = xEdge ? direction(face, high ? 1 : -1, v0 + end * span)
                    : direction(face, u0 + end * span, high ? 1 : -1);
                decoded.forEach((axis, i) => expect(axis).toBeCloseTo(expected[i]!, 10));
            }
        }
    });

    it.each([false, true])('continues a fine material edge across matching coarse pages (reversed face: %s)', reversed => {
        const table = new PageTable(512);
        const joins = PlanetPageJoins.create(table)!;
        const lower = { face: reversed ? 3 : 4, level: 0, ix: reversed ? 3 : 1, iz: 1 };
        const upper = { ...lower, iz: 2 };
        const neighbour = (fine: SphereNode): SphereNode => {
            const rect = nodeRect(3, fine);
            const at = faceOf(...direction(fine.face, rect.u0 + rect.span + 0.001, rect.v0 + rect.span / 2));
            return nodeAt(3, at.face, 1, at.u, at.v);
        };
        const lowerCoarse = neighbour(lower), upperCoarse = neighbour(upper);
        expect(sphereNodeKey(lowerCoarse)).not.toBe(sphereNodeKey(upperCoarse));
        const nodes = [lower, upper, lowerCoarse, upperCoarse];
        const drawn = new Map(nodes.map(node => [sphereNodeKey(node), node]));
        for (const key of drawn.keys()) table.claim(key, 0, 1);
        const upload = vi.fn();
        const flags = (fine: SphereNode): number => {
            const data = upload.mock.lastCall![2] as Uint8Array;
            const slot = table.get(sphereNodeKey(fine))!.slot;
            return data[(slot * 4 + 1) * 4 + 2]! & 192;
        };

        joins.sync(drawn, 3, upload);
        expect(flags(lower)).toBe(128);
        expect(flags(upper)).toBe(64);

        drawn.delete(sphereNodeKey(upperCoarse));
        table.forget(key => key === sphereNodeKey(upperCoarse));
        joins.sync(drawn, 3, upload);
        expect(flags(lower)).toBe(0);
    });

    it('pins coarse edges and snaps fine edges across both tiles and cube faces', () => {
        const parents = FACES.map((_, face) => ({ face, level: 2, ix: 0, iz: 0 }));
        const left = { face: 0, level: 1, ix: 0, iz: 0 };
        const fine = { face: 0, level: 0, ix: 3, iz: 0 };
        const nodes = [
            ...parents.slice(1), left, { ...left, iz: 1 }, { ...left, ix: 1, iz: 1 },
            fine, { ...fine, iz: 1 }, { ...fine, ix: 2 }, { ...fine, ix: 2, iz: 1 },
        ];
        const cut = new Map(nodes.map(node => [sphereNodeKey(node), node]));
        const edge = (node: SphereNode, index: number) => Math.floor(sphereEdgeMorph(3, node, cut) / 8 ** index) % 8;
        expect(edge(fine, 0)).toBe(0); // same level
        expect(edge(fine, 1)).toBe(3); // two levels coarser, across the cube boundary
        expect(edge(parents[5]!, 0)).toBe(1);
        expect(edge({ ...fine, ix: 2 }, 0)).toBe(2); // one level coarser, on the same face
        expect(edge(left, 1)).toBe(1);
    });

    it('aims perspective sea detail at the near hit and follows the centre ray past the limb', () => {
        const eye = { x: 0, y: 0, z: 10 };
        const ray = (x: number) => ({ x, y: 0, z: -Math.sqrt(1 - x * x) });
        const hit = perspectiveSphereTarget(eye, ray(0.3), 5);
        expect(Math.hypot(hit.x, hit.y, hit.z)).toBeCloseTo(5, 12);
        expect(hit.z).toBeGreaterThan(5 * 0.6);
        expect(hit.x / (eye.z - hit.z)).toBeCloseTo(0.3 / Math.sqrt(1 - 0.3 ** 2), 12);
        const tangent = perspectiveSphereTarget(eye, ray(0.5), 5);
        const justPast = perspectiveSphereTarget(eye, ray(0.50001), 5);
        expect(justPast.x).toBeCloseTo(tangent.x, 3);
        expect(justPast.z).toBeCloseTo(tangent.z, 3);
        expect(perspectiveSphereTarget(eye, { x: 0, y: 0, z: 1 }, 5)).toEqual(eye);
    });

    it('selects orthographic detail on the facing shell even when the centre ray is offset', () => {
        const forward = { x: 0, y: -1, z: 0 };
        const near = orthographicSphereEye({ x: 3, y: 20, z: 0 }, forward, 5, 10);
        expect(near).toEqual({ x: 9, y: 12, z: 0 });
        expect(orthographicSphereEye({ x: 3, y: 2e6, z: 0 }, forward, 5, 10)).toEqual(near);
        expect(orthographicSphereEye({ x: 20, y: 20, z: 0 }, forward, 5, 10)).toEqual({ x: 15, y: 0, z: 0 });
    });

    it('anchors orthographic detail to the visible ray segment when the near hemisphere is clipped', () => {
        const forward = { x: 0, y: -1, z: 0 };
        const eye = { x: 31, y: 2, z: 0 };
        const nearLimb = orthographicSphereEye(eye, forward, 32, 2, 1.8);
        expect(nearLimb.y / nearLimb.x).toBeCloseTo(3.8 / 31, 10);
        expect(Math.hypot(nearLimb.x, nearLimb.y, nearLimb.z)).toBeCloseTo(34, 10);
        expect(orthographicSphereEye(eye, forward, 32, 2, 100)).toEqual(orthographicSphereEye(eye, forward, 32, 2));
    });

    it('prepares seas independently and includes each pending sea in scene warm-up', async () => {
        setDefaultContext(new AppContext());
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.insertResource(Assets, {} as never);
        const plugin = new PlanetPlugin();
        plugin['prepare'] = async (_app, built) => { built.pending = true; };
        const completions = new Map<Entity, { resolve: () => void; reject: (reason: Error) => void }>();
        const makeSea = vi.fn((_app: App, entity: Entity) => new Promise<void>((resolve, reject) => {
            completions.set(entity, { resolve, reject });
        }));
        plugin['makeSea'] = makeSea;
        const provider = 'independent-sea-preparation';
        registerPlanetProvider({ id: provider, versions: [1], range: () => [0, 1],
            sample: ({ count }) => ({ heights: new Float32Array(count) }) });
        app.addPlugin(plugin);
        const addPlanet = (): Entity => {
            const entity = app.world.spawn();
            app.world.insert(entity, Transform, {});
            app.world.insert(entity, Planet, { provider, sea: true, collision: false });
            return entity;
        };
        const first = addPlanet(), second = addPlanet();
        const oldStatus = device.status;
        device.status = DeviceStatus.Live;
        try {
            await app.tick(1 / 60);
            expect([...completions.keys()]).toEqual([first, second]);
            expect(pendingScenePreparation(app)).toBe(4);

            completions.get(first)!.reject(new Error('sea source failed'));
            await plugin['planets_']!.built_.get(first)!.seaLoading;
            expect(pendingScenePreparation(app)).toBe(3);
            await app.tick(1 / 60);
            expect(makeSea).toHaveBeenCalledTimes(2);

            const previous = completions.get(second)!;
            const previousLoad = plugin['planets_']!.built_.get(second)!.seaLoading;
            app.world.update(second, Planet, planet => { planet.sea = false; });
            await app.tick(1 / 60);
            expect(pendingScenePreparation(app)).toBe(2);
            app.world.update(second, Planet, planet => { planet.sea = true; });
            await app.tick(1 / 60);
            expect(makeSea).toHaveBeenCalledTimes(3);
            previous.resolve();
            await previousLoad;
            expect(pendingScenePreparation(app)).toBe(3);

            app.world.despawn(second);
            expect(pendingScenePreparation(app)).toBe(1);
            completions.get(second)!.resolve();
        } finally {
            app.quit();
            device.status = oldStatus;
        }
        expect(pendingScenePreparation(app)).toBe(0);
    });

    it('shares sea geometry by mesh resolution and releases each mesh after its last sea', () => {
        const plugin = new PlanetPlugin();
        const createMesh = vi.fn().mockReturnValueOnce(8).mockReturnValueOnce(9);
        const releaseBuiltMesh = vi.fn();
        const assets = { createMesh, releaseBuiltMesh } as never;
        const uniform = plugin['acquireSeaMesh'](assets, false)!;
        const cap = plugin['acquireSeaMesh'](assets, true)!;
        const otherUniform = plugin['acquireSeaMesh'](assets, false)!;
        expect(otherUniform.handle).toBe(uniform.handle);
        expect(cap.handle).not.toBe(uniform.handle);
        expect(createMesh).toHaveBeenCalledTimes(2);
        uniform.release();
        expect(releaseBuiltMesh).not.toHaveBeenCalled();
        cap.release();
        otherUniform.release();
        expect(releaseBuiltMesh.mock.calls).toEqual([[9], [8]]);
    });

    it('updates detail distance without rebuilding the sampled ground or its resident pages', async () => {
        setDefaultContext(new AppContext());
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.insertResource(Assets, {} as never);
        const plugin = new PlanetPlugin();
        plugin['prepare'] = async (_app, built) => { built.pending = true; };
        app.addPlugin(plugin);

        const provider = 'detail-distance-test';
        const range = vi.fn((): [number, number] => [0, 1]);
        registerPlanetProvider({ id: provider, versions: [1], range, sample: ({ count }) => ({ heights: new Float32Array(count) }) });
        const entity = app.world.spawn();
        app.world.insert(entity, Transform, {});
        app.world.insert(entity, Planet, { provider, detail: 1, collision: false });
        await app.tick(1 / 60);

        const built = plugin['planets_']!.built_.get(entity)!;
        const range0 = built.tree!.range0;
        const key = sphereNodeKey({ face: 0, level: built.source!.levels - 1, ix: 0, iz: 0 });
        const page = built.table.claim(key, 0, 1);
        expect(page).toBeTruthy();
        app.world.insert(entity, Planet, { ...built.data, detail: 2 });
        await app.tick(1 / 60);

        expect(plugin['planets_']!.built_.get(entity)).toBe(built);
        expect(built.table.get(key)).toBe(page);
        expect(built.tree!.range0).toBe(range0 * 2);
        expect(range).toHaveBeenCalledTimes(1);

        app.world.insert(entity, Planet, { ...built.data, seed: 2 });
        await app.tick(1 / 60);
        expect(plugin['planets_']!.built_.get(entity)).not.toBe(built);
        expect(range).toHaveBeenCalledTimes(2);
        plugin.cleanup(app);
    });

    it('withdraws queries and collision with an inactive planet and reuses resident pages when it returns', async () => {
        setDefaultContext(new AppContext());
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.insertResource(Assets, {} as never);
        const plugin = new PlanetPlugin();
        plugin['prepare'] = async (_app, built) => { built.pending = true; };
        app.addPlugin(plugin);

        const provider = 'planet-activity-test';
        registerPlanetProvider({ id: provider, versions: [1], range: () => [0, 4],
            sample: ({ count }) => ({ heights: new Float32Array(count).fill(4) }) });
        const group = app.world.spawn(), entity = app.world.spawn(), mover = app.world.spawn();
        app.world.insert(group, Transform, {});
        app.world.insert(entity, Transform, {});
        app.world.setParent(entity, group);
        app.world.insert(entity, Planet, { provider, radius: 64, cellSize: 2, collision: true, collisionDistance: 12 });
        const position = { x: 3, y: 70, z: 4 };
        app.world.insert(mover, Transform, { position, worldPosition: position });
        app.world.insert(mover, RigidBody3D, { bodyType: 2 });
        const step = async (frames = 1) => {
            for (let i = 0; i < frames; i++) {
                await app.tick(1 / 60);
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        };
        await step(10);
        const registry = app.getResource(PlanetRegistryRes);
        const geometry = app.getResource(CollisionGeometryRes);
        expect(registry.groundPoint(entity, 0, 70, 0)).toEqual([0, 68, 0]);
        expect(geometry.size).toBeGreaterThan(0);
        const built = plugin['planets_']!.built_.get(entity)!;
        const key = sphereNodeKey({ face: 0, level: built.source!.levels - 1, ix: 0, iz: 0 });
        const page = built.table.claim(key, 4, 4);
        expect(page).toBeTruthy();

        app.setPaused(true);
        app.world.setEntitySelfActive(group, false);
        await step();
        expect(app.world.isEntityActive(built.drawRoot!)).toBe(false);
        expect(registry.nearest(0, 70, 0)).toBeNull();
        expect(registry.groundPoint(entity, 0, 70, 0)).toBeNull();
        expect(geometry.size).toBe(0);
        expect(built.table.get(key)).toBe(page);

        app.world.setEntitySelfActive(group, true);
        await step();
        expect(app.world.isEntityActive(built.drawRoot!)).toBe(true);
        expect(registry.groundPoint(entity, 0, 70, 0)).toEqual([0, 68, 0]);
        app.setPaused(false);
        await step(10);
        expect(geometry.size).toBeGreaterThan(0);
        expect(plugin['planets_']!.built_.get(entity)).toBe(built);
        expect(built.table.get(key)).toBe(page);

        const observePhysics = vi.fn(() => [registry.nearest(0, 70, 0), geometry.size]);
        app.addSystemToSchedule(Schedule.FixedUpdate, defineSystem([], () => { observePhysics(); }));
        app.world.setEntitySelfActive(group, false);
        await step(2);
        expect(observePhysics.mock.results[0]?.value).toEqual([null, 0]);
        app.world.setEntitySelfActive(group, true);
        await step(10);
        expect(geometry.size).toBeGreaterThan(0);

        app.world.update(entity, Planet, data => { data.provider = 'unavailable-planet-activity-test'; });
        await step();
        expect(registry.nearest(0, 70, 0)).toBeNull();
        expect(geometry.size).toBe(0);
        app.world.update(entity, Planet, data => { data.provider = provider; });
        await step(10);
        expect(registry.groundHeight(entity, 0, 70, 0)).toBe(4);
        expect(geometry.size).toBeGreaterThan(0);
        plugin.cleanup(app);
        expect(registry.planets.size).toBe(0);
        expect(geometry.size).toBe(0);
    });

    it('uses one asynchronous sample for height, paint and fields at a planet point', async () => {
        setDefaultContext(new AppContext());
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.insertResource(Assets, {} as never);
        const plugin = new PlanetPlugin();
        plugin['prepare'] = async (_app, built) => { built.pending = true; };
        app.addPlugin(plugin);
        const pending: ((samples: PlanetSamples) => void)[] = [];
        const sample = vi.fn(() => new Promise<PlanetSamples>(resolve => pending.push(resolve)));
        const provider = 'planet-async-point-test';
        registerPlanetProvider({ id: provider, fields: ['moisture'], versions: [1], range: () => [0, 8], sample });
        const entity = app.world.spawn();
        app.world.insert(entity, Transform, {});
        app.world.insert(entity, Planet, { provider, radius: 64, cellSize: 2, collision: false });
        await app.tick(1 / 60);

        const registry = app.getResource(PlanetRegistryRes);
        const facts = registry.planets.get(entity)!;
        expect(registry.groundPoint(entity, 0, 70, 0)).toBeNull();
        expect(facts.paint!(0, 1, 0)).toBeNull();
        expect(facts.fieldsAt!(0, 1, 0)).toBeNull();
        expect(registry.groundHeight(entity, 70, 0, 0)).toBeNull();
        expect(sample).toHaveBeenCalledTimes(2);
        const heights = Float32Array.of(4);
        pending[0]!({ heights, paint: Float32Array.of(0, 1, 0, 0), fields: Float32Array.of(0.75) });
        pending[1]!({ heights: Float32Array.of(2) });
        await Promise.resolve();
        heights[0] = 6;

        await app.tick(1 / 60);
        expect(registry.groundHeight(entity, 70, 0, 0)).toBe(2);
        expect(registry.groundPoint(entity, 0, 70, 0)).toEqual([0, 68, 0]);
        expect(facts.paint!(0, 1, 0)).toEqual([0, 1, 0, 0]);
        expect(facts.fieldsAt!(0, 1, 0)).toEqual([0.75]);
        expect(sample).toHaveBeenCalledTimes(2);

        app.world.update(entity, Planet, data => { data.seed++; });
        await app.tick(1 / 60);
        expect(registry.groundHeight(entity, 0, 70, 0)).toBeNull();
        pending[2]!({ heights: Float32Array.of(8) });
        await Promise.resolve();
        expect(registry.groundHeight(entity, 0, 70, 0)).toBe(8);
        plugin.cleanup(app);
    });

    it('publishes a re-registered generator only when its new cut is ready', async () => {
        setDefaultContext(new AppContext());
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.insertResource(Assets, {} as never);
        const plugin = new PlanetPlugin();
        plugin['prepare'] = async (_app, built) => { built.instance = 1; };
        let ready = false;
        const generator = (id: string, height: number, versions = [1]) => ({
            id, versions, range: (): [number, number] => [height, height],
            sample: ({ count }: { count: number }) => ({ heights: new Float32Array(count).fill(height) }),
        });
        const id = 'planet-reload-test', first = generator(id, 2);
        const second = generator(id, 9);
        plugin['draw'] = (_app, _entity, built) => {
            const tree = built.tree!, levels = built.source!.levels;
            const nodes = FACES.map((_, face) => ({ face, level: levels - 1, ix: 0, iz: 0 }));
            const eye = [0, 80, 0] as const;
            if ((built.provider === first || ready) && built.table.size === 0) {
                for (const node of nodes) built.table.claim(sphereNodeKey(node), tree.minHeight, tree.maxHeight);
                built.nodes.set('fixture', app.world.spawn());
            }
            const cut = resolvePlanetPageCut(built.table, { tree, eye, levels, nodes, finest: levels - 1, share: 1 }, built.pageCut ??= {});
            built.visibleCut = { nodes: cut.ready, eye, range0: cut.range0, lodRadius: tree.radius };
        };
        app.addPlugin(plugin);
        registerPlanetProvider(first);
        const entity = app.world.spawn();
        app.world.insert(entity, Transform, {});
        app.world.insert(entity, Planet, { provider: id, collision: false, radius: 64, cellSize: 2 });
        await app.tick(1 / 60);
        await app.tick(1 / 60);
        const registry = app.getResource(PlanetRegistryRes);
        const ground = () => registry.groundHeight(entity, 0, 80, 0);
        const built = plugin['planets_']!.built_.get(entity)!;
        const previousRoot = built.drawRoot!;
        const generation = registry.planets.get(entity)!.groundGeneration!;

        registerPlanetProvider(generator('unrelated-planet-reload-test', 5));
        await app.tick(1 / 60);
        expect(plugin['planets_']!.built_.get(entity)).toBe(built);
        expect(built.replacementGround).toBeUndefined();
        registerPlanetProvider(generator(id, 5, [2]));
        await app.tick(1 / 60);
        expect(ground()).toBe(2);
        expect(app.world.isEntityActive(previousRoot)).toBe(true);

        registerPlanetProvider(second);
        await app.tick(1 / 60);
        await app.tick(1 / 60);
        const nextRoot = built.replacementGround!.drawRoot!;
        expect(app.world.isEntityActive(nextRoot)).toBe(false);
        expect(registry.planets.get(entity)?.groundGeneration).toBe(generation);
        expect(ground()).toBe(2);

        ready = true;
        await app.tick(1 / 60);
        expect(app.world.valid(previousRoot)).toBe(false);
        expect(app.world.isEntityActive(nextRoot)).toBe(true);
        expect(registry.planets.get(entity)?.groundGeneration).toBeGreaterThan(generation);
        expect(ground()).toBe(9);
        plugin.cleanup(app);
    });

    it('ranks waiting pages from the new eye while reusing their centres', () => {
        const plugin = new PlanetPlugin();
        const left = { face: 2, level: 0, ix: 2, iz: 2 };
        const right = { ...left, ix: 3 };
        const leftKey = sphereNodeKey(left), rightKey = sphereNodeKey(right);
        const built = {
            tree: planet, source: { levels }, asked: new Set<string>(), table: new PageTable(PAGE_SIDE * 2),
            wanted: new Map([[leftKey, left], [rightKey, right]]),
        } as Parameters<PlanetPlugin['orderPageWork']>[0];
        const order = (eye: [number, number, number]) => [...plugin['orderPageWork'](built, eye)].map(request => request.key);
        const nearLeft = nodePoint(planet, levels, left, 0.5, 0.5, 100);
        const nearRight = nodePoint(planet, levels, right, 0.5, 0.5, 100);
        expect(order(nearLeft)).toEqual([leftKey, rightKey]);
        const saved = built.requestCentres!.points.get(leftKey);

        expect(order(nearRight)).toEqual([rightKey, leftKey]);
        expect(built.requestCentres!.points.get(leftKey)).toBe(saved);
        built.wanted.delete(rightKey);
        expect(order(nearRight)).toEqual([leftKey]);

        built.wanted.set(rightKey, right);
        built.tree = { ...planet, radius: planet.radius * 2 };
        order(nearLeft);
        expect(built.requestCentres!.points.get(leftKey)).toEqual(nodePoint(built.tree, levels, left, 0.5, 0.5, 0));
    });

    it('samples the same directions as point projection, including page borders and collision vertices', () => {
        const point: [number, number, number] = [0, 0, 0];
        for (let face = 0; face < FACES.length; face++) {
            for (const node of [{ face, level: levels - 1, ix: 0, iz: 0 }, { face, level: 0, ix: 3, iz: 5 }]) {
                const { u0, v0, span } = nodeRect(levels, node);
                const step = span / PAGE_TEXELS;
                const scalar = new Float32Array(PAGE_SIDE * PAGE_SIDE * 3);
                for (let j = 0; j < PAGE_SIDE; j++) for (let i = 0; i < PAGE_SIDE; i++) {
                    direction(face, u0 + (i - 1) * step, v0 + (j - 1) * step, point);
                    scalar.set(point, (j * PAGE_SIDE + i) * 3);
                }
                const page = nodeDirections(levels, node, PAGE_TEXELS, 1);
                expect(page).toEqual(scalar);
                const shared = new Float32Array((PATCH_CELLS + 1) ** 2 * 3);
                for (let j = 0; j <= PATCH_CELLS; j++) for (let i = 0; i <= PATCH_CELLS; i++) {
                    const k = ((2 * j + 1) * PAGE_SIDE + 2 * i + 1) * 3;
                    shared.set(page.subarray(k, k + 3), (j * (PATCH_CELLS + 1) + i) * 3);
                }
                expect(nodeDirections(levels, node, PATCH_CELLS)).toEqual(shared);
            }
        }
    });

    it.each([-1, 0, 2])('restores the root cut after device loss with refusal at upload %i', async (refused) => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(PAGE_SIDE * 4);
        const eye: [number, number, number] = [0, 4410, 0];
        const nodes = FACES.map((_, face) => ({ face, level: 1, ix: 0, iz: 0 }));
        const image = { min: 10, max: 20, heights: new Uint8Array(), paint: new Uint8Array() };
        const rootImages = new Map(nodes.map(node => [sphereNodeKey(node), image]));
        const request = vi.fn();
        const app = { wasmModule: null, pipeline: { demand: { request } } };
        const built = {
            table, tree: planet, source: { levels: 2 }, rootImages, draws: 0, asked: new Set(rootImages.keys()),
            wanted: new Map(), instance: 0, data: Planet._default,
        } as Parameters<PlanetPlugin['draw']>[2];
        plugin['eye'] = () => eye;
        plugin['cutOf'] = () => ({ tree: planet, eye, levels: 2, finest: 1, requestedFinest: 1, budget: 16, held: 1, nodes, share: 1 });
        plugin['pack'] = () => {};
        plugin['makePages'] = vi.fn();
        const place = vi.fn<PlanetPlugin['place']>();
        plugin['place'] = place;
        let attempts = 0;
        const upload = vi.fn<PlanetPlugin['uploadPage']>((_app, atlas, key, pixels) =>
            attempts++ !== refused && !!atlas.table.claim(key, pixels.min, pixels.max));
        plugin['uploadPage'] = upload;
        let handle = 10;
        initResourceManager({
            createTextureFromBytes: () => handle++,
            restoreTextureContent: () => {},
        } as unknown as CppResourceManager);
        try {
            const atlas = plugin['createAtlas'](app as never, table, built)!;
            Object.assign(built, atlas);
            for (const key of rootImages.keys()) table.claim(key, image.min, image.max);
            for (const texture of [atlas.heights, atlas.paint]) await textureRefill(texture)!();

            expect(table.size).toBe(0);
            const draw = () => plugin['draw'](app as never, 1 as never, built, { x: 0, y: 0, z: 0 });
            draw();
            if (refused >= 0) {
                expect(table.size).toBe(refused);
                expect(place.mock.lastCall?.[3].size).toBe(0);
                expect(request).toHaveBeenCalledOnce();
                expect(built.wanted.size).toBe(0);
                plugin['resizeAtlas'](app as never, built, 1024);
                expect(built.table).toBe(table);
                draw();
            }
            expect(built.asked.size).toBe(0);
            expect(built.wanted.size).toBe(0);
            expect([...rootImages.keys()].every(key => table.get(key)?.min === image.min)).toBe(true);
            expect([...place.mock.lastCall![3].keys()]).toEqual([...rootImages.keys()]);
            expect(upload).toHaveBeenCalledTimes(refused < 0 ? 6 : 7);
            expect(request).toHaveBeenCalledTimes(refused < 0 ? 1 : 2);
            draw();
            expect(upload).toHaveBeenCalledTimes(refused < 0 ? 6 : 7);
        } finally {
            shutdownResourceManager();
        }
    });

    it('protects the visible page before making another page in the same frame', () => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(PAGE_SIDE);
        const eye: [number, number, number] = [0, 4410, 0];
        const chosen: SphereNode[] = [{ face: 2, level: 1, ix: 0, iz: 0 }];
        const first = sphereNodeKey(chosen[0]!);
        table.claim(first, -30, 200);
        const built = { table, tree: planet, source: { levels: 2 }, wanted: new Map(), instance: 0, data: Planet._default };
        plugin['eye'] = () => eye;
        plugin['cutOf'] = () => ({ tree: planet, eye, levels: 2, finest: 0, requestedFinest: 0, budget: 1, held: 1, nodes: chosen, share: 1 });
        plugin['pack'] = () => {};
        let placed = false;
        const other = sphereNodeKey({ face: 3, level: 1, ix: 0, iz: 0 });
        plugin['makePages'] = () => expect(table.claim(other, -30, 200)).toBeNull();
        plugin['place'] = (_app, _entity, _built, drawn) => {
            expect([...drawn.keys()]).toEqual([first]);
            expect(table.get(first)).toBeDefined();
            placed = true;
        };
        plugin['draw']({} as never, 1 as never, built as never, { x: 0, y: 0, z: 0 });
        expect(placed).toBe(true);
    });

    it('replaces a fallback with its children only once the sibling pages are ready', () => {
        const table = new PageTable(PAGE_SIDE * 4);
        const root = { face: 2, level: 1, ix: 0, iz: 0 };
        const otherRoots = FACES.map((_, face) => ({ ...root, face })).filter(node => node.face !== root.face);
        const children = [0, 1, 2, 3].map(i => ({ face: root.face, level: 0, ix: i % 2, iz: i >> 1 }));
        const chosen = [...otherRoots, ...children];
        const built = { table, tree: planet, source: { levels: 2 }, wanted: new Map(), instance: 0, data: Planet._default };
        const plugin = new PlanetPlugin();
        plugin['eye'] = () => [0, 4410, 0];
        plugin['cutOf'] = () => ({
            tree: planet, eye: [0, 4410, 0], levels: 2, finest: 0, requestedFinest: 0, budget: 13, held: 1, nodes: chosen, share: 1,
        });
        plugin['pack'] = () => {};
        plugin['makePages'] = () => {};
        let drawn: string[] = [];
        plugin['place'] = (_app, _entity, _built, pages) => { drawn = [...pages.keys()]; };
        const draw = () => plugin['draw']({} as never, 1 as never, built as never, { x: 0, y: 0, z: 0 });

        for (const node of [...otherRoots, root]) table.claim(sphereNodeKey(node), -30, 200);
        table.claim(sphereNodeKey(children[0]!), -30, 200);
        draw();
        expect(new Set(drawn)).toEqual(new Set([...otherRoots, root].map(sphereNodeKey)));
        expect([...built.wanted.keys()]).toEqual(children.slice(1).map(sphereNodeKey));

        for (const child of children.slice(1)) table.claim(sphereNodeKey(child), -30, 200);
        draw();
        expect(drawn).toEqual(chosen.map(sphereNodeKey));
        expect(built.wanted.size).toBe(0);
    });

    it('keeps the undisplayed root while loading pages into a full atlas', () => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(PAGE_SIDE * 4);
        const roots = FACES.map((_, face) => ({ face, level: 1, ix: 0, iz: 0 }));
        const children = [0, 1, 2, 3].map(i => ({ face: 0, level: 0, ix: i % 2, iz: i >> 1 }));
        const chosen = [...roots.slice(1), ...children];
        for (const node of [...roots, ...children]) table.claim(sphereNodeKey(node), -30, 200);
        for (let i = roots.length + children.length; i < table.capacity; i++) table.claim(`old:${i}`, -30, 200);

        const built = { table, tree: planet, source: { levels: 2 }, wanted: new Map(), instance: 0, data: Planet._default };
        plugin['eye'] = () => [0, 4410, 0];
        plugin['cutOf'] = () => ({
            tree: planet, eye: [0, 4410, 0], levels: 2, finest: 0, requestedFinest: 0, budget: 13, held: 1, nodes: chosen, share: 1,
        });
        plugin['pack'] = () => {};
        plugin['makePages'] = () => expect(table.claim('new', -30, 200)).toBeDefined();
        plugin['place'] = (_app, _entity, _built, pages) => expect(pages.size).toBe(chosen.length);
        plugin['draw']({} as never, 1 as never, built as never, { x: 0, y: 0, z: 0 });

        for (const root of roots) expect(table.get(sphereNodeKey(root))).toBeDefined();
    });

    it('keeps drawing the current planet until the replacement atlas has the complete target cut and edge joins', () => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(512);
        const eye: [number, number, number] = [0, 4410, 0];
        const roots = FACES.map((_, face) => ({ face, level: 2, ix: 0, iz: 0 }));
        const children = [0, 1, 2, 3].map(i => ({ face: 2, level: 1, ix: i % 2, iz: i >> 1 }));
        const target = [...roots.filter(node => node.face !== 2), ...children];
        const image = { min: 0, max: 1, heights: new Uint8Array(4), paint: new Uint8Array(4) };
        const rootImages = new Map(roots.map(node => [sphereNodeKey(node), image]));
        for (const node of [...roots, ...children]) table.claim(sphereNodeKey(node), 0, 1);
        const visibleCut = { nodes: new Map(roots.map(node => [sphereNodeKey(node), node])), eye, range0: 180, lodRadius: 4200 };
        table.publishDrawn(visibleCut.nodes);
        const built = {
            table, heights: 1, paint: 2, instance: 3, rootImages, visibleCut, tree: planet, source: { levels: 3 },
            wanted: new Map(), data: Planet._default,
        } as unknown as Parameters<PlanetPlugin['draw']>[2];
        const nextTable = new PageTable(1024);
        const joins = PlanetPageJoins.create(nextTable)!;
        const sync = vi.spyOn(joins, 'sync').mockImplementation(() => {});
        const replacement = { table: nextTable, heights: 4, paint: 5, joins };
        plugin['createAtlas'] = vi.fn(() => replacement);
        plugin['uploadPage'] = (_app, atlas, key, page) => !!atlas.table.claim(key, page.min, page.max);
        plugin['bindAtlas'] = vi.fn();
        plugin['releaseAtlas'] = vi.fn();
        plugin['eye'] = () => eye;
        plugin['cutOf'] = () => ({
            tree: planet, eye, levels: 3, finest: 1, requestedFinest: 1, budget: 20, held: 1, nodes: target, share: 1,
        });
        plugin['pack'] = () => {};
        plugin['makePages'] = vi.fn();
        plugin['place'] = vi.fn();
        const request = vi.fn();
        const app = { pipeline: { demand: { request } } } as never;
        const draw = () => plugin['draw'](app, 1 as never, built, { x: 0, y: 0, z: 0 });

        plugin['resizeAtlas'](app, built, 1024);
        draw();
        expect(built.table).toBe(table);
        expect(plugin['bindAtlas']).not.toHaveBeenCalled();
        expect(built.visibleCut).toBe(visibleCut);
        expect(plugin['place']).not.toHaveBeenCalled();
        expect(plugin['releaseAtlas']).not.toHaveBeenCalled();
        expect(plugin['makePages']).toHaveBeenLastCalledWith(app, 1, built, eye, target.length, expect.any(Map), replacement);

        // Changing the setting back before the upload completes releases the
        // unused textures without rebinding or releasing the displayed atlas.
        plugin['resizeAtlas'](app, built, 512);
        expect(built.table).toBe(table);
        expect(plugin['bindAtlas']).not.toHaveBeenCalled();
        expect(plugin['releaseAtlas']).toHaveBeenCalledWith(replacement);
        expect(plugin['releaseAtlas']).toHaveBeenCalledOnce();
        expect(built.replacementAtlas).toBeUndefined();

        plugin['resizeAtlas'](app, built, 1024);
        expect(plugin['createAtlas']).toHaveBeenCalledTimes(2);
        for (const node of children) replacement.table.claim(sphereNodeKey(node), 0, 1);
        sync.mockImplementationOnce(() => { throw new Error('join upload refused'); });
        expect(() => draw()).not.toThrow();
        expect(built.table).toBe(table);
        expect(built.replacementAtlas).toBe(replacement);
        expect(plugin['bindAtlas']).not.toHaveBeenCalled();
        expect(built.visibleCut).toBe(visibleCut);
        expect(plugin['place']).not.toHaveBeenCalled();
        expect(request).toHaveBeenCalledOnce();
        expect(plugin['releaseAtlas']).toHaveBeenCalledTimes(1);

        draw();
        expect(built.table).toBe(replacement.table);
        expect(plugin['bindAtlas']).toHaveBeenCalledWith(built, replacement);
        expect(plugin['releaseAtlas']).toHaveBeenCalledWith({ table, heights: 1, paint: 2 });
        expect([...built.visibleCut!.nodes.keys()]).toEqual(target.map(sphereNodeKey));
        expect(plugin['place']).toHaveBeenCalledOnce();
        expect(plugin['place']).toHaveBeenCalledWith(app, built.drawRoot, built, built.visibleCut!.nodes);
    });

    it('fills all coarse pages before switching the planet to a smaller atlas', () => {
        const plugin = new PlanetPlugin();
        const previous = new PageTable(1024);
        const rootImages = new Map(FACES.map((_, face) => [
            sphereNodeKey({ face, level: 1, ix: 0, iz: 0 }),
            { min: face, max: face + 1, heights: new Uint8Array(4), paint: new Uint8Array(4) },
        ]));
        const oldRequests = new Set(['pending']);
        const built = {
            table: previous, heights: 1, paint: 2, instance: 3, rootImages,
            draws: 5, asked: oldRequests, wanted: new Map(),
        } as Parameters<PlanetPlugin['resizeAtlas']>[1];
        plugin['createAtlas'] = (_app, table) => ({ table, heights: 4, paint: 5 });
        plugin['uploadPage'] = (_app, atlas, key, image) => Boolean(atlas.table.claim(key, image.min, image.max));
        plugin['bindAtlas'] = (active, replacement) => {
            expect((active as unknown as { table: PageTable }).table).toBe(previous);
            for (const [key, image] of rootImages) expect(replacement.table.get(key)?.min).toBe(image.min);
        };
        const release = vi.fn();
        plugin['releaseAtlas'] = release;

        plugin['resizeAtlas']({} as never, built, 512);

        expect(built.table.atlasSize).toBe(512);
        expect(built.instance).toBe(3);
        expect(built.asked).toBe(oldRequests);
        expect(built.draws).toBe(5);
        expect(release).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledWith({ table: previous, heights: 1, paint: 2 });
    });

    it('uploads an outstanding page to the replacement atlas if the new cut still needs it', async () => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(512);
        const current = { face: 2, level: 0, ix: 0, iz: 0 };
        const obsolete = { ...current, ix: 1 };
        const currentKey = sphereNodeKey(current), obsoleteKey = sphereNodeKey(obsolete);
        const image = { min: 1, max: 2, heights: new Uint8Array(4), paint: new Uint8Array(4), paint2: new Uint8Array(4) };
        const rootImages = new Map(FACES.map((_, face) => [sphereNodeKey({ face, level: 1, ix: 0, iz: 0 }), image]));
        const built = {
            table, heights: 1, paint: 2, instance: 3, rootImages, tree: planet, epoch: 1, draws: 0, painted: 0, source: { levels: 2 },
            asked: new Set(), wanted: new Map([[currentKey, current], [obsoleteKey, obsolete]]), pageRequestsInFlight: 0,
        } as unknown as Parameters<PlanetPlugin['makePages']>[2];
        const pending = new Map<string, (image: PageImage) => void>();
        plugin['pagesAway'] = () => true;
        plugin['pageOf'] = vi.fn((_app, _entity, _source, node) =>
            new Promise<PageImage>(resolve => pending.set(sphereNodeKey(node), resolve)));
        plugin['createAtlas'] = (_app, replacement) => ({ table: replacement, heights: 4, paint: 5 });
        plugin['uploadPage'] = (_app, atlas, key, page) => !!atlas.table.claim(key, page.min, page.max);
        plugin['bindAtlas'] = vi.fn();
        plugin['releaseAtlas'] = vi.fn();
        const request = vi.fn();
        const app = {
            hasResource: () => true, getResource: () => ({ mark: () => {}, hasTime: () => false }), pipeline: { demand: { request } },
        } as never;
        const make = () => plugin['makePages'](app, 1 as never, built, [0, 4410, 0], 2);
        make();
        expect(pending.size).toBe(2);

        plugin['resizeAtlas'](app, built, 1024);
        built.wanted.delete(obsoleteKey);
        make();
        expect(plugin['pageOf']).toHaveBeenCalledTimes(2);
        pending.get(obsoleteKey)!(image);
        pending.get(currentKey)!(image);
        await Promise.resolve();
        make();

        expect(table.get(currentKey)).toBeUndefined();
        expect(built.table.get(obsoleteKey)).toBeUndefined();
        expect(built.table.get(currentKey)?.min).toBe(image.min);
        expect(built.pageRequestsInFlight).toBe(0);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('keeps the current atlas when a replacement cannot be allocated', () => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(1024);
        const built = { table, heights: 1, paint: 2, instance: 3, rootImages: new Map() } as Parameters<PlanetPlugin['resizeAtlas']>[1];
        const allocate = vi.fn(() => undefined);
        plugin['createAtlas'] = allocate;
        plugin['releaseAtlas'] = vi.fn();
        plugin['resizeAtlas']({} as never, built, 512);
        expect(allocate).not.toHaveBeenCalled();

        const image = { min: 0, max: 1, heights: new Uint8Array(4), paint: new Uint8Array(4) };
        FACES.forEach((_, face) => built.rootImages!.set(sphereNodeKey({ face, level: 1, ix: 0, iz: 0 }), image));
        const app = {} as never;
        plugin['resizeAtlas'](app, built, 512);
        plugin['resizeAtlas'](app, built, 512);
        expect(allocate).toHaveBeenCalledOnce();
        expect(built.table).toBe(table);
        expect(plugin['releaseAtlas']).not.toHaveBeenCalled();
    });

    it.each(['device recovery', 'atlas resize'])('releases an incomplete initial draw and retries after %s', async (retry) => {
        const plugin = new PlanetPlugin();
        const planets = new Planets();
        const entity = 1 as Entity;
        const table = new PageTable(512);
        const built = { table, epoch: 0, draws: 0, source: { levels }, tree: planet, data: Planet._default, pending: false,
            failure: null, heights: 0, paint: 0, mesh: 0, instance: 0 } as Parameters<PlanetPlugin['prepare']>[1];
        planets.built_.set(entity, built);
        const assets = { createMesh: vi.fn().mockReturnValueOnce(21).mockReturnValue(22), releaseBuiltMesh: vi.fn() };
        const request = vi.fn();
        const app = { getResource: () => assets, pipeline: { demand: { request } } } as unknown as App;
        plugin['stock'] = async () => 10;
        const allocate = vi.fn<PlanetPlugin['createAtlas']>((_app, requestedTable) => ({ table: requestedTable, heights: 31, paint: 32 }))
            .mockReturnValueOnce(undefined);
        plugin['createAtlas'] = allocate;
        plugin['bindAtlas'] = vi.fn();
        const instance = vi.spyOn(Material, 'createInstance').mockReturnValue(40);
        const uniforms = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        try {
            await plugin['prepare'](app, built);
            expect(planets.status(entity)).toMatchObject({ state: 'failed' });
            expect(built.mesh).toBe(0);
            expect(built.instance).toBe(0);
            expect(assets.releaseBuiltMesh).toHaveBeenCalledWith(21);
            expect(instance).not.toHaveBeenCalled();
            await plugin['prepare'](app, built);
            expect(allocate).toHaveBeenCalledOnce();

            if (retry === 'device recovery') device.generation++;
            else plugin['resizeAtlas'](app, built, 1024);
            device.status = DeviceStatus.Recovering;
            await plugin['prepare'](app, built);
            expect(allocate).toHaveBeenCalledOnce();
            expect(planets.status(entity)).toEqual({ state: 'loading' });

            device.status = DeviceStatus.Live;
            await plugin['prepare'](app, built);
            expect(built).toMatchObject({ mesh: 22, instance: 40, heights: 31, paint: 32 });
            expect(built.table.atlasSize).toBe(retry === 'device recovery' ? 512 : 1024);
            expect(planets.status(entity)).toEqual({ state: 'ready' });
            expect(assets.releaseBuiltMesh).toHaveBeenCalledOnce();
            expect(request).toHaveBeenCalledOnce();
        } finally {
            device.generation = 0;
            device.status = DeviceStatus.Live;
            instance.mockRestore();
            uniforms.mockRestore();
        }
    });

    it('retries the requested atlas once the next graphics device is live', () => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(512);
        const image = { min: 0, max: 1, heights: new Uint8Array(4), paint: new Uint8Array(4) };
        const rootImages = new Map(FACES.map((_, face) => [sphereNodeKey({ face, level: 1, ix: 0, iz: 0 }), image]));
        const built = {
            table, heights: 1, paint: 2, instance: 3, rootImages, draws: 0, wanted: new Map(),
        } as Parameters<PlanetPlugin['resizeAtlas']>[1];
        const allocate = vi.fn<PlanetPlugin['createAtlas']>((_app, replacement) => ({ table: replacement, heights: 4, paint: 5 }))
            .mockReturnValueOnce(undefined);
        plugin['createAtlas'] = allocate;
        plugin['uploadPage'] = (_app, atlas, key, pixels) => !!atlas.table.claim(key, pixels.min, pixels.max);
        plugin['bindAtlas'] = vi.fn();
        plugin['releaseAtlas'] = vi.fn();
        const request = vi.fn();
        const app = { pipeline: { demand: { request } } } as never;
        const resize = () => plugin['resizeAtlas'](app, built, 1024);
        try {
            resize();
            resize();
            expect(allocate).toHaveBeenCalledTimes(1);
            expect(built.table).toBe(table);
            expect(request).not.toHaveBeenCalled();

            device.generation++;
            device.status = DeviceStatus.Recovering;
            resize();
            expect(allocate).toHaveBeenCalledTimes(1);
            expect(built.table).toBe(table);
            device.status = DeviceStatus.Live;
            resize();

            expect(allocate).toHaveBeenCalledTimes(2);
            expect(built.table.atlasSize).toBe(1024);
            expect(built.table.size).toBe(6);
            expect(plugin['releaseAtlas']).toHaveBeenCalledOnce();
            expect(plugin['releaseAtlas']).toHaveBeenCalledWith({ table, heights: 1, paint: 2 });
            expect(request).toHaveBeenCalledOnce();
        } finally {
            device.generation = 0;
            device.status = DeviceStatus.Live;
        }
    });

    it('waits for a worker slot before measuring the next page requests', () => {
        const plugin = new PlanetPlugin();
        plugin['pagesAway'] = () => true;
        const far = { face: 3, level: 0, ix: 0, iz: 0 };
        const near = { ...far, face: 2, ix: 15, iz: 15 };
        const coarse = { ...far, level: 1 };
        const wanted = new Map([far, near, coarse].map(node => [sphereNodeKey(node), node]));
        const asked = new Set(Array.from({ length: RuntimeConfig.terrainPagesInFlight }, (_, i) => `pending:${i}`));
        for (const key of asked) wanted.set(key, far);
        let treeReads = 0;
        const built = { wanted, asked, pageRequestsInFlight: asked.size, table: new PageTable(PAGE_SIDE), source: { levels },
            get tree() { treeReads++; return planet; } };
        const requests: string[] = [];
        plugin['pageOf'] = (_app, _entity, _src, node) => {
            requests.push(sphereNodeKey(node));
            return new Promise<PageImage>(() => {});
        };
        const app = { hasResource: () => true, getResource: () => ({ mark: () => {} }) };
        const make = () => plugin['makePages'](app as never, 1 as never, built as never, [0, 4410, 0], wanted.size);

        make();
        expect(treeReads).toBe(0);
        expect(requests).toEqual([]);
        asked.delete('pending:0');
        wanted.delete('pending:0');
        built.pageRequestsInFlight--;
        make();
        expect(treeReads).toBe(0);
        expect(requests).toEqual([sphereNodeKey(coarse)]);
        asked.delete('pending:1');
        wanted.delete('pending:1');
        built.pageRequestsInFlight--;
        make();
        expect(treeReads).toBe(1);
        expect(requests).toEqual([sphereNodeKey(coarse), sphereNodeKey(near)]);
    });

    it('keeps the resident fallback when an old camera request finishes', async () => {
        const plugin = new PlanetPlugin();
        plugin['uploadPage'] = (_app, atlas, key, page) => !!atlas.table.claim(key, page.min, page.max);
        plugin['pagesAway'] = () => true;
        const pending = new Map<string, (image: PageImage) => void>();
        plugin['pageOf'] = (_app, _entity, _src, node) => new Promise(resolve => pending.set(sphereNodeKey(node), resolve));
        const old = { face: 2, level: 0, ix: 0, iz: 0 };
        const current = { ...old, ix: 1 };
        const fallback = sphereNodeKey({ ...current, level: 1, ix: 0 });
        const table = new PageTable(PAGE_SIDE);
        table.claim(fallback, 0, 1);
        table.tick();
        const built = { tree: planet, source: { levels }, table, heights: 1, epoch: 1, draws: 1, painted: 0,
            asked: new Set<string>(), pageRequestsInFlight: 0, wanted: new Map([[sphereNodeKey(old), old]]) };
        const app = { hasResource: () => true, getResource: () => ({ mark: () => {}, hasTime: () => false }) };
        const make = () => plugin['makePages'](app as never, 1 as never, built as never, [0, 4410, 0], built.wanted.size);
        const image = { min: 2, max: 2, heights: new Uint8Array(), paint: new Uint8Array(), paint2: new Uint8Array() };

        make();
        built.wanted = new Map([[sphereNodeKey(current), current]]);
        make();
        pending.get(sphereNodeKey(old))!(image);
        await Promise.resolve();
        expect(table.get(sphereNodeKey(old))).toBeUndefined();
        expect(table.get(fallback)).toBeDefined();
        expect([...built.asked]).toEqual([sphereNodeKey(current)]);

        pending.get(sphereNodeKey(current))!(image);
        await Promise.resolve();
        make();
        expect(table.get(sphereNodeKey(current))?.min).toBe(2);
        expect(built.asked.size).toBe(0);
    });

    it('bounds requests to a planet provider that samples asynchronously without a worker', () => {
        const plugin = new PlanetPlugin();
        plugin['pagesAway'] = () => false;
        const sample = vi.fn(() => new Promise(() => {}));
        const count = RuntimeConfig.terrainPagesInFlight;
        const nodes = Array.from({ length: count + 4 }, (_, ix) => ({ face: 2, level: 0, ix, iz: 0 }));
        const built = { tree: planet, source: { levels, provider: { sample } }, table: new PageTable(PAGE_SIDE),
            asked: new Set<string>(), pageRequestsInFlight: 0, wanted: new Map(nodes.map(node => [sphereNodeKey(node), node])) };
        const app = { hasResource: () => true, getResource: () => ({ mark: () => {}, hasTime: () => true }) };

        plugin['makePages'](app as never, 1 as never, built as never, [0, 4410, 0], nodes.length);
        expect(sample).toHaveBeenCalledTimes(count);
        expect(built.asked.size).toBe(count);
    });

    it('fits the cut and all its fallback pages without leaving gaps on any face', () => {
        const tree = { ...planet, range0: 640, leafSize: 128 };
        const levels = levelsFor(tree.radius, tree.leafSize);
        const eye = [0, 4810, 0] as const;
        const preferred = selectSphereNodes(tree, ...eye, levels, 0);
        expect(fitSphereRange(tree, eye, levels, 0, 4096, 1)).toEqual({ share: 1, nodes: preferred, finest: 0, streamAncestors: true });

        const budget = 166;
        const fit = fitSphereRange(tree, eye, levels, 0, budget, 1);
        expect(fit.share).toBeGreaterThan(0);
        expect(fit.share).toBeLessThan(1);
        const pages = new Set<string>();
        const coverage = FACES.map(() => 0);
        for (const node of fit.nodes) {
            coverage[node.face]! += 4 ** (node.level - (levels - 1));
            let parent = node;
            while (parent.level < levels - 1) {
                parent = { ...parent, level: parent.level + 1, ix: parent.ix >> 1, iz: parent.iz >> 1 };
                pages.add(sphereNodeKey(parent));
            }
        }
        for (const node of fit.nodes) {
            const key = sphereNodeKey(node);
            expect(pages.has(key)).toBe(false);
            pages.add(key);
        }
        expect(coverage).toEqual([1, 1, 1, 1, 1, 1]);
        expect(pages.size).toBeLessThanOrEqual(budget);
    });

    it.each([
        ['face centre', [0, 0, 1]],
        ['cube edge', [Math.SQRT1_2, 0, Math.SQRT1_2]],
        ['cube corner', [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)]],
    ] as const)('keeps the deepest affordable complete cut on a small atlas at the %s', (_where, normal) => {
        const tree = { radius: 2 ** 21, minHeight: 0, maxHeight: 0.12, leafSize: 16, range0: 30 };
        const levels = levelsFor(tree.radius, tree.leafSize);
        const eye = normal.map(n => n * (tree.radius + 8)) as [number, number, number];
        const budget = Math.floor(new PageTable(512).capacity * PAGE_SHARE);
        const fit = fitSphereRange(tree, eye, levels, levels - 12, budget, 1);
        const deepest = Math.min(...fit.nodes.map(node => node.level));
        expect(deepest).toBeLessThan(levels - 1);
        expect(fit.finest).toBe(deepest);

        expect(fit.streamAncestors).toBe(false);
        expect(fitSphereRange(tree, eye, levels, deepest, budget, fit.share).finest).toBe(deepest);
        const coverage = FACES.map(() => 0);
        for (const node of fit.nodes) coverage[node.face]! += 4 ** (node.level - (levels - 1));
        expect(coverage).toEqual([1, 1, 1, 1, 1, 1]);
        const pagesWithRoots = (nodes: readonly SphereNode[]): number =>
            nodes.length + FACES.length - nodes.filter(node => node.level === levels - 1).length;
        expect(pagesWithRoots(fit.nodes)).toBeLessThanOrEqual(budget);
        const nextFiner = selectSphereNodes({ ...tree, range0: tree.range0 * fit.share }, ...eye, levels, deepest - 1);
        expect(pagesWithRoots(nextFiner)).toBeGreaterThan(budget);
    });

    it('ranks each face relative to the current eye, including from the planet centre', () => {
        const root = (face: number) => ({ face, level: levels - 1, ix: 0, iz: 0 });
        for (const [face, { normal }] of FACES.entries()) {
            const eye = normal.map(value => value * (planet.radius + 2)) as [number, number, number];
            const above = nodeDistance(planet, levels, root(face), ...eye);
            const behind = nodeDistance(planet, levels, root(face ^ 1), ...eye);
            expect(above).toBeCloseTo(0);
            expect(behind).toBeGreaterThan(planet.radius);
        }
        const fromCentre = FACES.map((_, face) => nodeDistance(planet, levels, root(face), 0, 0, 0));
        expect(fromCentre[0]).toBeGreaterThan(0);
        for (const distance of fromCentre) expect(distance).toBeCloseTo(fromCentre[0]!);
    });

    it('keeps a seam patch fine when the closest point is farther along its spherical edge', () => {
        const tree = { ...planet, minHeight: 0, maxHeight: 1500, leafSize: 3200, range0: 2880 };
        const levels = levelsFor(tree.radius, tree.leafSize);
        const root = { face: 0, level: levels - 1, ix: 0, iz: 0 };
        const eye = direction(0, 1.7, 0.72).map(axis => axis * 5100) as [number, number, number];
        const distance = nodeDistance(tree, levels, root, ...eye);
        // This edge lies in the plane x = -z. Orthogonally project the eye into it and normalize onto the shell.
        const across = (eye[0] - eye[2]) / 2;
        const length = Math.hypot(across, eye[1], across);
        const nearest = [across, eye[1], -across].map(axis => axis * 5100 / length);
        expect(distance).toBeCloseTo(Math.hypot(...eye.map((axis, i) => axis - nearest[i]!)), 8);
        const clamped = direction(0, 1, 0.72).map(axis => axis * 5100);
        expect(Math.hypot(...eye.map((axis, i) => axis - clamped[i]!))).toBeGreaterThan(tree.range0);
        expect(distance).toBeLessThan(tree.range0);
        const face = selectSphereNodes(tree, ...eye, levels).filter(node => node.face === 0);
        expect(face).toHaveLength(4);
        expect(face.every(node => node.level === 0)).toBe(true);
    });

    it('matches a dense edge scan when two sides compete for the closest point', () => {
        const node = { face: 0, level: levels - 3, ix: 2, iz: 1 };
        for (const [u, v] of [[-0.8, 0.3], [1.4, 0.25], [-0.4, -0.8], [0.8, -0.85]]) {
            const eye = direction(0, u!, v!).map(axis => axis * 4100) as [number, number, number];
            const distance = nodeDistance(planet, levels, node, ...eye);
            let sampled = Infinity;
            for (let i = 0; i <= 128; i++) {
                const t = i / 128;
                for (const [s, v] of [[0, t], [1, t], [t, 0], [t, 1]]) {
                    const p = nodePoint(planet, levels, node, s!, v!, 100);
                    sampled = Math.min(sampled, Math.hypot(...p.map((axis, k) => axis - eye[k]!)));
                }
            }
            expect(distance).toBeLessThanOrEqual(sampled + 1e-8);
            expect(sampled - distance).toBeLessThan(0.05);
        }
    });

    it('reuses a resident culling box until the page heights or planet geometry change', () => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(PAGE_SIDE);
        const face = { face: 0, level: levels - 1, ix: 0, iz: 0 };
        const key = sphereNodeKey(face);
        const page = table.claim(key, -30, 30)!;
        const first = plugin['pageBox'](page, planet, levels, face);
        expect(first.position.x + first.scale.x).toBeCloseTo(4030);
        expect(plugin['pageBox'](page, { ...planet, range0: 256 }, levels, { ...face })).toBe(first);

        expect(table.claim(key, -30, 200)).toBe(page);
        const taller = plugin['pageBox'](page, planet, levels, face);
        expect(taller).not.toBe(first);
        expect(taller.position.x + taller.scale.x).toBeCloseTo(4200);
        expect(plugin['pageBox'](page, { ...planet, radius: 8000 }, levels, face)).not.toBe(taller);
        expect(plugin['pageBox'](page, planet, levels + 1, face).scale.z).not.toBe(taller.scale.z);

        const opposite = { ...face, face: 1 };
        table.tick();
        const next = table.claim(sphereNodeKey(opposite), -30, 200)!;
        expect(next.slot).toBe(page.slot);
        expect(plugin['pageBox'](next, planet, levels, opposite).position.x).toBeCloseTo(-4200);
    });

    it('keeps culling bounds identical to the point samples at both heights', () => {
        const plugin = new PlanetPlugin();
        for (const [face] of FACES.entries()) {
            const node = { face, level: levels - 3, ix: 1, iz: 3 };
            for (const [min, max] of [[-38.25, 173.5], [-17.75, -17.75]] as const) {
                const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
                for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) for (const h of [min, max]) {
                    const point = nodePoint(planet, levels, node, i / 4, j / 4, h);
                    for (let axis = 0; axis < 3; axis++) {
                        lo[axis] = Math.min(lo[axis]!, point[axis]!);
                        hi[axis] = Math.max(hi[axis]!, point[axis]!);
                    }
                }
                const table = new PageTable(PAGE_SIDE);
                const page = table.claim(sphereNodeKey(node), min, max)!;
                const box = plugin['pageBox'](page, planet, levels, node);
                expect([box.position.x, box.position.y, box.position.z]).toEqual(lo.map(Math.fround));
                expect([box.scale.x, box.scale.y, box.scale.z]).toEqual(hi.map((v, axis) => Math.fround(Math.max(v - lo[axis]!, 1e-3))));
            }
        }
    });

    it('bounds every coordinate on root faces and descendant patches at both heights', () => {
        const patches = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [1, 0, 1], [1, 1, 1], [4, 5, 11]];
        const [min, max] = [-42, 319];
        for (const [face] of FACES.entries()) for (const [depth, ix, iz] of patches) {
            const node = { face, level: levels - 1 - depth!, ix: ix!, iz: iz! };
            const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
            for (let y = 0; y <= 16; y++) for (let x = 0; x <= 16; x++) for (const height of [min, max]) {
                const p = nodePoint(planet, levels, node, x / 16, y / 16, height);
                for (let axis = 0; axis < 3; axis++) {
                    lo[axis] = Math.min(lo[axis]!, p[axis]!);
                    hi[axis] = Math.max(hi[axis]!, p[axis]!);
                }
            }
            expect(nodeHeightBox(planet.radius, min, max, levels, node)).toEqual({ lo, hi });
        }
    });

    it('skips checking stable node placement and refreshes it after page or component changes', () => {
        const table = new PageTable(PAGE_SIDE);
        const node = { face: 0, level: levels - 1, ix: 0, iz: 0 };
        const key = sphereNodeKey(node);
        table.claim(key, -30, 30);
        const plugin = new PlanetPlugin();
        const built = { table, tree: planet, source: { levels }, nodes: new Map([[key, 2]]), mesh: 3, instance: 1 };
        const drawn = new Map([[key, node]]);
        let pose = Transform._default;
        let mesh = MeshRenderer._default;
        let transformWrites = 0;
        let transformReads = 0;
        let revision = 0;
        const registry = { componentTypeId: (name: string) => name === Transform._cppName ? 1 : 2 };
        const toStored = ({ x, y, z }: typeof pose.position) => ({ x: Math.fround(x), y: Math.fround(y), z: Math.fround(z) });
        const world = {
            getCppRegistry: () => registry, flushEngineStamps: () => {}, mutationRevision: () => 0,
            valid: () => true, get: () => { transformReads++; return pose; }, tryGet: () => mesh,
            insert: (_entity: number, component: unknown, value: unknown) => {
                revision++;
                if (component === Transform) {
                    const next = value as typeof pose;
                    pose = { ...next, position: toStored(next.position), scale: toStored(next.scale) };
                    transformWrites++;
                } else {
                    mesh = value as typeof mesh;
                }
            },
        };
        const wasmModule = { registry_componentMutationRevision: () => revision };
        const place = () => plugin['place']({ world, wasmModule } as never, 1 as never, built as never, drawn);
        place();
        place();
        place();
        expect(transformWrites).toBe(1);
        expect(transformReads).toBe(2);

        table.claim(key, -30, 200);
        place();
        place();
        expect(transformWrites).toBe(2);
        expect(pose.position.x + pose.scale.x).toBeCloseTo(4200);

        mesh = { ...mesh, enabled: false };
        revision++;
        place();
        expect(mesh.enabled).toBe(true);

        mesh = { ...mesh, mesh: 0 };
        revision++;
        place();
        expect(mesh.mesh).toBe(3);
        built.mesh = 4;
        place();
        expect(mesh.mesh).toBe(4);
    });

    it('has right-handed faces whose normals point out', () => {
        for (const f of FACES) {
            const cross = [f.a[1] * f.b[2] - f.a[2] * f.b[1], f.a[2] * f.b[0] - f.a[0] * f.b[2], f.a[0] * f.b[1] - f.a[1] * f.b[0]];
            cross.forEach((c, i) => expect(c).toBeCloseTo(f.normal[i]!, 12));
        }
    });

    it('names a direction by a face and a place on it, and the place names the direction back', () => {
        for (const d of directions(2000)) {
            const { face, u, v } = faceOf(d[0], d[1], d[2]);
            expect(Math.abs(u)).toBeLessThanOrEqual(1 + 1e-9);
            expect(Math.abs(v)).toBeLessThanOrEqual(1 + 1e-9);
            const back = direction(face, u, v);
            expect(Math.hypot(back[0] - d[0], back[1] - d[1], back[2] - d[2])).toBeLessThan(1e-9);
        }
    });

    it('agrees with the neighbouring face along the edge two faces share, so the ground has no seam', () => {
        // The +X face's u = 1 edge and the -Z face's u = -1 edge are the same line of the cube: the same directions from either side.
        for (let v = -1; v <= 1; v += 0.25) {
            const a = direction(0, 1, v), b = direction(5, -1, v);
            expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(1e-12);
        }
        // And the +X face's v = 1 edge with the +Y face's u = 1 edge (the same line, t along both).
        for (let t = -1; t <= 1; t += 0.25) {
            const a = direction(0, t, 1), b = direction(2, 1, t);
            expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(1e-12);
        }
    });

    it('spreads the squares evenly: no node is more than about 1.4 times another on the ground', () => {
        const node = (face: number, ix: number, iz: number): SphereNode => ({ face, level: 0, ix, iz });
        const n = 2 ** (levels - 1);
        const side = (nd: SphereNode) => {
            const a = nodePoint(planet, levels, nd, 0, 0.5, 0), b = nodePoint(planet, levels, nd, 1, 0.5, 0);
            return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        };
        const middle = side(node(0, n >> 1, n >> 1)), corner = side(node(0, 0, 0));
        expect(Math.max(middle, corner) / Math.min(middle, corner)).toBeLessThan(1.4);
    });
});

describe('the nodes drawn round an eye', () => {
    const eyeOn = (d: [number, number, number], altitude: number): [number, number, number] =>
        [d[0] * (planet.radius + altitude), d[1] * (planet.radius + altitude), d[2] * (planet.radius + altitude)];

    it('cover every point of the planet exactly once, from the ground and from space', () => {
        for (const altitude of [2, 800, 60000]) {
            const eye = eyeOn([0.3, 0.8, 0.52], altitude);
            const nodes = selectSphereNodes(planet, eye[0], eye[1], eye[2], levels);
            for (const d of directions(600)) {
                const { face, u, v } = faceOf(d[0], d[1], d[2]);
                const holding = nodes.filter((n) => {
                    if (n.face !== face) return false;
                    const { u0, v0, span } = nodeRect(levels, n);
                    return u >= u0 && u <= u0 + span && v >= v0 && v <= v0 + span;
                });
                // A point on a shared edge is in two of them; anywhere else exactly one.
                expect(holding.length).toBeGreaterThanOrEqual(1);
                expect(holding.length).toBeLessThanOrEqual(4);
            }
            const area = nodes.reduce((sum, n) => sum + nodeRect(levels, n).span ** 2, 0);
            expect(area).toBeCloseTo(6 * 4, 6);
        }
    });

    it('are finest under the eye and coarsen with distance, and few when the eye is far', () => {
        const ground = selectSphereNodes(planet, 0, 0, planet.radius + 2, levels);
        const space = selectSphereNodes(planet, 0, 0, planet.radius * 6, levels);
        expect(Math.min(...ground.map((n) => n.level))).toBe(0);
        expect(Math.max(...ground.map((n) => n.level))).toBeGreaterThan(4);
        expect(ground.length).toBeLessThan(500);
        // From far off the whole planet is a handful of coarse nodes, none of them the finest.
        expect(space.length).toBeLessThan(ground.length);
        expect(Math.min(...space.map((n) => n.level))).toBeGreaterThan(Math.min(...ground.map((n) => n.level)));
    });

    it('have bounds that hold every point of the node at any height in the range', () => {
        const nd: SphereNode = { face: 2, level: 3, ix: 5, iz: 9 };
        const b = nodeBound(planet, levels, nd);
        for (let s = 0; s <= 1; s += 0.25) for (let t = 0; t <= 1; t += 0.25) for (const h of [planet.minHeight, 0, planet.maxHeight]) {
            const p = nodePoint(planet, levels, nd, s, t, h);
            expect(Math.hypot(p[0] - b.x, p[1] - b.y, p[2] - b.z)).toBeLessThanOrEqual(b.r + 1e-6);
        }
    });

    it('finds the node of a level that holds a place, and names nodes by a key', () => {
        const { face, u, v } = faceOf(0.2, -0.9, 0.3);
        const nd = nodeAt(levels, face, 2, u, v);
        const { u0, v0, span } = nodeRect(levels, nd);
        expect(u).toBeGreaterThanOrEqual(u0 - 1e-12);
        expect(u).toBeLessThanOrEqual(u0 + span + 1e-12);
        expect(v).toBeGreaterThanOrEqual(v0 - 1e-12);
        expect(sphereNodeKey(nd)).toBe(`${face}:2:${nd.ix}:${nd.iz}`);
    });
});

describe('a planet node\'s page', () => {
    const src = (height: (d: [number, number, number]) => number) => ({
        provider: {
            id: 't', versions: [1], range: () => [-50, 250] as [number, number],
            sample: ({ directions, count }: { directions: Float32Array; count: number }): { heights: Float32Array } | Promise<{ heights: Float32Array }> => {
                const heights = new Float32Array(count);
                for (let i = 0; i < count; i++) heights[i] = height([directions[i * 3]!, directions[i * 3 + 1]!, directions[i * 3 + 2]!]);
                return { heights };
            },
        },
        world: 'w', seed: 1, version: 1, radius: planet.radius, levels, minHeight: -50, maxHeight: 250,
    });
    const decode = (page: { heights: Uint8Array }, k: number) => (page.heights[k * 4]! * 256 + page.heights[k * 4 + 1]!) / 65535 * 300 - 50;

    it('reads the right planet when a synchronous provider reuses its result buffer', () => {
        const heights = new Float32Array(1);
        const sample = vi.fn(({ seed }: { seed: number }) => {
            heights[0] = seed;
            return { heights };
        });
        const source = src(() => 0);
        source.provider.sample = sample as unknown as typeof source.provider.sample;
        const another = { ...source, seed: 2 };
        expect(samplePlanetPoint(source, 0, 1, 0)?.heights[0]).toBe(1);
        expect(samplePlanetPoint(source, 0, 1, 0)?.heights[0]).toBe(1);
        expect(sample).toHaveBeenCalledTimes(1);
        expect(samplePlanetPoint(another, 0, 1, 0)?.heights[0]).toBe(2);
        expect(samplePlanetPoint(source, 0, 1, 0)?.heights[0]).toBe(1);
    });

    it('bounds pending point samples and lets a failed point retry', async () => {
        const pending: ((error: Error) => void)[] = [];
        const sample = vi.fn(() => new Promise<PlanetSamples>((_resolve, reject) => pending.push(reject)));
        const source = src(() => 0);
        source.provider.sample = sample;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            for (let i = 0; i < 32; i++) expect(samplePlanetPoint(source, Math.sin(i), Math.cos(i), 0)).toBeNull();
            expect(sample).toHaveBeenCalledTimes(8);
            pending[0]!(new Error('Temporarily unavailable'));
            await Promise.resolve();
            expect(samplePlanetPoint(source, 0, 1, 0)).toBeNull();
            expect(sample).toHaveBeenCalledTimes(8);
            clock.mockReturnValue(2000);
            sample.mockResolvedValueOnce({ heights: Float32Array.of(3) });
            expect(samplePlanetPoint(source, 0, 1, 0)).toBeNull();
            await Promise.resolve();
            expect(samplePlanetPoint(source, 0, 1, 0)?.heights[0]).toBe(3);
            expect(sample).toHaveBeenCalledTimes(9);
        } finally {
            clock.mockRestore();
        }
    });

    it('encodes the same painted page in batches and with an asynchronous provider', async () => {
        const source: PlanetPageSource = {
            ...src(d => 30 * Math.sin(d[0] * 11)),
            paint: () => (x, y, z) => [x * x, y * y, z * z, 0.2],
        };
        const node = { face: 2, level: 3, ix: 3, iz: 4 };
        const expected = await makePlanetPage(source, node);
        const samples = source.provider.sample;
        const reusable = { ...source, provider: { ...source.provider, sample: vi.fn(samples) } };
        const work = preparePlanetPage(reusable, node);
        if (work instanceof Promise) throw new Error('Expected a synchronous provider');
        const returned = reusable.provider.sample.mock.results[0]!.value;
        if (returned instanceof Promise) throw new Error('Expected synchronous samples');
        returned.heights.fill(250);
        let previous = 0, batches = 0;
        let step = work.next();
        while (!step.done) {
            expect(step.value).toBeGreaterThan(previous);
            previous = step.value as number;
            batches++;
            step = work.next();
        }
        expect(batches).toBeGreaterThan(1);
        expect(step.value).toEqual(expected);
        const provider = { ...source.provider, sample: async (request: Parameters<typeof source.provider.sample>[0]) => source.provider.sample(request) };
        expect(await makePlanetPage({ ...source, provider }, node)).toEqual(expected);
    });

    it('defers upload until a page is complete and drops unfinished work outside the cut', () => {
        const plugin = new PlanetPlugin();
        plugin['pagesAway'] = () => false;
        const a = { face: 2, level: 3, ix: 3, iz: 4 }, b = { ...a, ix: 4 };
        const aKey = sphereNodeKey(a), bKey = sphereNodeKey(b);
        const wanted = new Map([[aKey, a]]);
        const source = src(() => 40);
        const sample = vi.spyOn(source.provider, 'sample');
        const table = new PageTable(PAGE_SIDE);
        const upload = vi.spyOn(table, 'upload').mockReturnValue(null);
        const built = { table, tree: planet, source, wanted, asked: new Set(), pageRequestsInFlight: 0, pageWork: undefined as { key: string; image?: PageImage } | undefined };
        const app = { hasResource: () => true, getResource: () => ({ mark: () => {}, hasTime: () => false }) };
        const make = () => plugin['makePages'](app as never, 1 as never, built as never, [0, 4410, 0], 0);
        make();
        expect(built.pageWork?.key).toBe(aKey);
        make();
        expect(sample).toHaveBeenCalledTimes(1);
        expect(upload).not.toHaveBeenCalled();

        wanted.delete(aKey);
        wanted.set(bKey, b);
        make();
        expect(built.pageWork?.key).toBe(bKey);
        for (let i = 0; i < PAGE_SIDE && !built.pageWork?.image; i++) make();
        expect(built.pageWork?.image).toBeDefined();
        expect(upload).toHaveBeenCalledTimes(1);
        const { min, max } = built.pageWork!.image!;
        expect(upload).toHaveBeenCalledWith(bKey, min, max, expect.any(Function));
        make();
        expect(sample).toHaveBeenCalledTimes(2);
        expect(upload).toHaveBeenCalledTimes(2);
    });

    it('encodes asynchronous samples within the frame budget instead of in their reply callback', async () => {
        const plugin = new PlanetPlugin();
        plugin['pagesAway'] = () => false;
        const node = { face: 2, level: 3, ix: 3, iz: 4 };
        const key = sphereNodeKey(node);
        let resolveSamples!: (value: { heights: Float32Array }) => void;
        const samples = new Promise<{ heights: Float32Array }>(resolve => { resolveSamples = resolve; });
        const source = src(() => 40);
        source.provider.sample = () => samples;
        const painter = vi.fn(() => [0, 1, 0, 0]);
        const table = new PageTable(PAGE_SIDE);
        const built = {
            table, source: { ...source, paint: () => painter }, wanted: new Map([[key, node]]),
            asked: new Set(), heights: 1, pageRequestsInFlight: 0,
        };
        const upload = vi.fn(() => true);
        plugin['uploadPage'] = upload;
        const app = { hasResource: () => true, getResource: () => ({ mark: () => {}, hasTime: () => false }) };
        const make = () => plugin['makePages'](app as never, 1 as never, built as never, [0, 4410, 0], 1);
        make();
        resolveSamples({ heights: new Float32Array(PAGE_SIDE ** 2).fill(40) });
        await samples;
        await Promise.resolve();

        expect(painter).not.toHaveBeenCalled();
        expect(upload).not.toHaveBeenCalled();
        for (let step = 0; step < PAGE_SIDE && painter.mock.calls.length === 0; step++) make();
        expect(painter).toHaveBeenCalled();
        expect(upload).not.toHaveBeenCalled();
        for (let step = 0; step < PAGE_SIDE && upload.mock.calls.length === 0; step++) make();
        expect(upload).toHaveBeenCalledOnce();
        expect(built.wanted.size).toBe(0);
        expect(built.pageRequestsInFlight).toBe(0);
    });

    it.each([false, true])('starts local pages on a new face while the old face fills the queue (worker=%s)', async worker => {
        const plugin = new PlanetPlugin();
        plugin['pagesAway'] = () => worker;
        const limit = RuntimeConfig.terrainPagesInFlight;
        const pending: Array<() => void> = [];
        const source = src(() => 40);
        const image: PageImage = { min: 40, max: 40, heights: new Uint8Array(), paint: new Uint8Array(), paint2: new Uint8Array() };
        const askWorker = vi.fn(() => new Promise<PageImage>(resolve => pending.push(() => resolve(image))));
        plugin['pageOf'] = askWorker;
        source.provider.sample = ({ count }) =>
            new Promise(resolve => pending.push(() => resolve({ heights: new Float32Array(count).fill(40) })));
        const table = new PageTable(PAGE_SIDE * 8);
        const built = { table, tree: planet, source, wanted: new Map<string, SphereNode>(), asked: new Set<string>(),
            epoch: 1, draws: 0, painted: 0, heights: 1, pageRequestsInFlight: 0 };
        const app = { hasResource: () => true, getResource: () => ({ mark: () => {}, hasTime: () => false }) };
        const uploaded: string[] = [];
        plugin['uploadPage'] = (_app, _built, key) => { uploaded.push(key); return true; };
        const look = (face: number) => {
            built.wanted = new Map(Array.from({ length: limit + 2 }, (_, i) => {
                const node = { face, level: 0, ix: i % 16, iz: Math.floor(i / 16) };
                return [sphereNodeKey(node), node];
            }));
            plugin['makePages'](app as never, 1 as never, built as never, [0, 4410, 0], 0);
        };

        look(1);
        expect(pending).toHaveLength(limit);
        look(0);
        expect(pending).toHaveLength(limit * 2);
        look(4);
        expect(pending).toHaveLength(limit * 2);

        pending[0]!();
        await Promise.resolve();
        await Promise.resolve();
        expect(uploaded).toEqual([]);
        look(4);
        expect(pending).toHaveLength(limit * 2 + 1);
        pending.at(-1)!();
        await Promise.resolve();
        await Promise.resolve();
        expect(uploaded).toEqual([]);
        for (let step = 0; step < PAGE_SIDE && uploaded.length === 0; step++) look(4);
        expect(uploaded).toHaveLength(1);
        expect(uploaded[0]).toMatch(/^4:/);
        expect(askWorker).toHaveBeenCalledTimes(worker ? limit : 0);
    });

    it('uploads finished planet worker pages within the frame budget', async () => {
        const plugin = new PlanetPlugin();
        plugin['pagesAway'] = () => true;
        const nodes = [0, 1, 2].map(ix => ({ face: 2, level: 3, ix, iz: 4 }));
        const keys = nodes.map(sphereNodeKey);
        const pending: ((page: PageImage) => void)[] = [];
        const image = { min: 1, max: 2, heights: new Uint8Array(4), paint: new Uint8Array(4), paint2: new Uint8Array(4) };
        const table = new PageTable(PAGE_SIDE * 2);
        const wanted = new Map(nodes.map((node, i) => [keys[i]!, node]));
        const built = { tree: planet, source: src(() => 40), table, wanted, asked: new Set<string>(), heights: 1, pageRequestsInFlight: 0 };
        plugin['pageOf'] = () => new Promise(resolve => pending.push(resolve));
        const upload = vi.fn((_app, atlas, key, page) => !!atlas.table.claim(key, page.min, page.max));
        plugin['uploadPage'] = upload;
        const app = { hasResource: () => true, getResource: () => ({ mark: () => {}, hasTime: () => false }) };
        const make = () => plugin['makePages'](app as never, 1 as never, built as never, [0, 4410, 0], 3);

        make();
        expect(pending).toHaveLength(3);
        for (const reply of pending) reply(image);
        await Promise.resolve();
        expect(upload).not.toHaveBeenCalled();
        expect(table.size).toBe(0);

        make();
        expect(upload).toHaveBeenCalledOnce();
        const remaining = [...wanted.keys()];
        wanted.delete(remaining[0]!);
        make();
        expect(upload).toHaveBeenCalledTimes(2);
        expect(table.get(remaining[0]!)).toBeUndefined();
        expect(table.get(remaining[1]!)?.min).toBe(image.min);
        expect(pending).toHaveLength(3);
        expect(built.asked.size).toBe(0);
    });

    it('keeps the resident page and drops an in-flight worker result when the planet is repainted', async () => {
        const plugin = new PlanetPlugin();
        plugin['pagesAway'] = () => true;
        const node = { face: 2, level: 3, ix: 3, iz: 4 };
        const key = sphereNodeKey(node);
        const source = src(() => 40);
        const image = await makePlanetPage(source, node);
        const pending = Promise.resolve(image);
        plugin['pageOf'] = () => pending;
        const table = new PageTable(PAGE_SIDE);
        const resident = table.claim(key, 10, 20);
        const built = { table, tree: planet, source, wanted: new Map([[key, node]]), asked: new Set(), painted: 1, heights: 1, pageRequestsInFlight: 0 };
        const app = { hasResource: () => true, getResource: () => ({ mark: () => {} }) };
        plugin['makePages'](app as never, 1 as never, built as never, [0, 4410, 0], 0);
        expect(built.asked.has(key)).toBe(true);
        plugin['refreshPaint'](built as never, 2);
        expect(built.asked.size).toBe(0);
        expect(built.pageRequestsInFlight).toBe(1);
        await pending;
        expect(built.pageRequestsInFlight).toBe(0);
        expect(table.get(key)).toBe(resident);
        expect(table.get(key)).toMatchObject({ min: 10, max: 20, stale: true });
        expect(built.asked.size).toBe(0);
    });

    it('tracks paint changes independently for each planet', () => {
        const registry = new PlanetRegistry();
        const first = 1 as never, second = 2 as never;
        const painter = () => [1, 0, 0, 0];
        const remote = { keys: ['paint'], spec: () => ({}) };
        registry.setPaint(first, painter, remote);
        const firstRevision = registry.paintRevisionOf(first);
        registry.setPaint(second, painter);
        const secondRevision = registry.paintRevisionOf(second);
        expect(registry.paintRevisionOf(first)).toBe(firstRevision);
        expect(registry.remotePaintOf(first)).toBe(remote);
        registry.setPaint(first, painter, remote);
        expect(registry.paintRevisionOf(first)).not.toBe(firstRevision);
        expect(registry.paintRevisionOf(second)).toBe(secondRevision);
        registry.setPaint(first, null);
        expect(registry.paintRevisionOf(first)).toBe(0);
        expect(registry.remotePaintOf(first)).toBeNull();
        expect(registry.paintOf(second)).toBe(painter);
    });

    it('holds the height the provider gave, over the range, and says up is up on level ground', async () => {
        const page = await makePlanetPage(src(() => 40), { face: 2, level: 3, ix: 5, iz: 9 });
        const k = Math.floor(PAGE_SIDE / 2) * PAGE_SIDE + Math.floor(PAGE_SIDE / 2);
        expect(decode(page, k)).toBeCloseTo(40, 2);
        expect(page.min).toBe(decode(page, k));
        expect(page.max).toBe(decode(page, k));
        // The normal is stored in the frame at the sample: x and z are the tangents, so level ground leans neither way (128 of 255).
        expect([...page.heights.subarray(k * 4 + 2, k * 4 + 4)]).toEqual([128, 128]);
    });

    it.each([false, true])('keeps the base paint when a painter leaves it unchanged (provider paint: %s)', async (painted) => {
        const base = src(d => 200 * Math.sin(d[0] * 40));
        const source: PlanetPageSource = { ...base, minHeight: -200, maxHeight: 250 };
        if (painted) source.provider = {
            ...base.provider,
            sample: async region => {
                const samples = await base.provider.sample(region);
                const paint = new Float32Array(region.count * 4);
                for (let i = 0; i < region.count; i++) paint[i * 4 + i % 2] = 1;
                return { ...samples, paint };
            },
        };
        const node = { face: 4, level: levels - 1, ix: 0, iz: 0 };
        const plain = await makePlanetPage(source, node);
        expect(plain.paint.some((weight, i) => i % 4 === (painted ? 1 : 3) && weight > 0)).toBe(true);
        const unchanged = await makePlanetPage({ ...source, paint: () => (_x, _y, _z, weights) => [...weights] }, node);
        expect(unchanged).toEqual(plain);
    });

    it('preserves the base on one side of a page while a painter replaces the other', async () => {
        const source = src(d => 200 * Math.sin(d[0] * 40));
        const node = { face: 4, level: levels - 1, ix: 0, iz: 0 };
        const plain = await makePlanetPage(source, node);
        const painted = await makePlanetPage({ ...source, paint: () => (x, _y, _z, weights) =>
            x < 0 ? [0, 1, 0, 0] : weights }, node);
        const middle = Math.floor(PAGE_SIDE / 2) * PAGE_SIDE;
        const at = (i: number) => (middle + i) * 4;
        expect(painted.paint.subarray(at(PAGE_SIDE - 2), at(PAGE_SIDE - 2) + 4))
            .toEqual(plain.paint.subarray(at(PAGE_SIDE - 2), at(PAGE_SIDE - 2) + 4));
        expect([...painted.paint.subarray(at(2), at(2) + 4)]).toEqual([0, 255, 0, 0]);
    });

    it('reports the interior height range of the quantized shell the shader draws', async () => {
        const node = { face: 2, level: levels - 1, ix: 0, iz: 0 };
        const source = { ...src(d => d[0] < 0 ? 14 : 16), minHeight: 0, maxHeight: 2_000_000 };
        const page = await makePlanetPage(source, node);
        const heights: number[] = [];
        for (let y = 1; y < PAGE_SIDE - 1; y++) for (let x = 1; x < PAGE_SIDE - 1; x++) {
            const i = (y * PAGE_SIDE + x) * 4;
            heights.push((page.heights[i]! * 256 + page.heights[i + 1]!) / 65535 * source.maxHeight);
        }
        expect(page.min).toBe(0);
        expect(page.max).toBeGreaterThan(30);
        expect(page.min).toBe(Math.min(...heights));
        expect(page.max).toBe(Math.max(...heights));
    });

    it('leans the normal away from a rising slope, whichever face the node is on', async () => {
        for (const face of [2, 4, 5]) {
            // Ground that rises with the direction's x, steeply: on these faces x runs along u, so the normal leans in the frame's x.
            const page = await makePlanetPage(src((d) => 2000 * d[0]), { face, level: 4, ix: 3, iz: 4 });
            const k = Math.floor(PAGE_SIDE / 2) * PAGE_SIDE + Math.floor(PAGE_SIDE / 2);
            const leanX = page.heights[k * 4 + 2]! - 128, leanZ = page.heights[k * 4 + 3]! - 128;
            expect(Math.hypot(leanX, leanZ)).toBeGreaterThan(2);
        }
    });

    it('keeps radial normals when squaring the cross product would underflow or overflow', async () => {
        const node = { face: 2, level: levels - 1, ix: 0, iz: 0 };
        const source = src(() => 0);
        const expected = await makePlanetPage(source, node);
        for (const radius of [1e-90, 1e90]) {
            expect(await makePlanetPage({ ...source, radius }, node)).toEqual(expected);
        }
    });
});

// The device source reads the generation the mocked renderer reports.
setDeviceGenerationReader(() => device.generation);
