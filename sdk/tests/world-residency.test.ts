// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    world-residency.test.ts
 * @brief   Verify residency decisions, asynchronous ownership and world replacement.
 */
import { describe, it, expect, vi } from 'vitest';
import {
    desiredResidency, distanceToCell, type WorldCell, type ResidencySource,
} from '../src/residency/cells';
import { WorldStreaming, WorldStreamer, type WorldStreamHost } from '../src/residency/WorldStreamer';
import { farProxySceneName } from '../src/residency/farProxy';
import { worldResidencyReport } from '../src/residency/report';
import { WorldStreamingSource } from '../src/residency/components';
import { setRenderOriginStep } from '../src/render/renderOrigin';
import { enableSceneOrigins } from '../src/scene/sceneOrigins';
import { MeshRenderer, Sprite, Transform } from '../src/ecs/component';
import type { RenderReadiness } from '../src/render/renderReadiness';
import type { WorldManifest } from '../src/residency/cells';
import { World } from '../src/ecs/world';
import { Health, applyDamage } from '../src/gameplay/Health';
import { makeEntity, entityIndex, entityGeneration, type Entity } from '../src/types';
import { App } from '../src/app/app';
import { SceneManager } from '../src/scene/sceneManager';
import { sceneManagerPlugin } from '../src/scene/scenePlugin';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';
import { reservePromise } from '../src/util/reservePromise';
import { worldEngineApi } from '../src/ecs/bridge/engineApi';
import type { ESEngineModule } from '../src/wasm';

const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

/** A cell covering one grid square of `size` at grid coordinate (x, z). */
function cell(x: number, z: number, size = 100): WorldCell {
    return {
        name: `c_${x}_${z}`, path: `world/c_${x}_${z}.json`, x, z,
        minX: x * size, minZ: z * size, maxX: (x + 1) * size, maxZ: (z + 1) * size,
        entityCount: 1, rootCount: 1,
    };
}

const source = (
    x: number, z: number, load: number, unload: number, prefetch = load,
): ResidencySource => ({ x, z, loadRadius: load, unloadRadius: unload, prefetchRadius: prefetch });

describe('desiredResidency', () => {
    it('asks for the cell a source stands in', () => {
        const d = desiredResidency([cell(0, 0)], [source(50, 50, 10, 20)], new Set());
        expect(d.toLoad).toEqual(['c_0_0']);
        expect(d.target).toEqual(['c_0_0']);
    });

    it('measures to the cell box, so a diagonal neighbour is not a hole', () => {
        // The corner of c_1_1 is at (100,100); a source at (95,95) is 0 away from
        // c_0_0 and 7.07 from c_1_1's corner. Measured to the CENTRES it would be
        // 70.7 and 70.7 — the same for a cell it is inside and one it is not.
        const cells = [cell(0, 0), cell(1, 1)];
        expect(distanceToCell(cells[1], 95, 95)).toBeCloseTo(Math.hypot(5, 5), 6);
        expect(desiredResidency(cells, [source(95, 95, 10, 20)], new Set()).target)
            .toEqual(['c_0_0', 'c_1_1']);
    });

    it('keeps a resident cell inside the band, and drops it past unloadRadius', () => {
        const c = cell(0, 0);
        // 15 past the edge: beyond loadRadius 10, inside unloadRadius 20.
        const inside = desiredResidency([c], [source(115, 50, 10, 20)], new Set(['c_0_0']));
        expect(inside.toUnload).toEqual([]);
        expect(inside.target).toEqual(['c_0_0']);
        // A cell that is NOT resident is not brought in by the band — otherwise
        // the band is just a wider load radius.
        expect(desiredResidency([c], [source(115, 50, 10, 20)], new Set()).target).toEqual([]);
        expect(desiredResidency([c], [source(125, 50, 10, 20)], new Set(['c_0_0'])).toUnload)
            .toEqual(['c_0_0']);
    });

    it('unions the sources — a second one does not overwrite the first', () => {
        const cells = [cell(0, 0), cell(5, 0)];
        const far = source(550, 50, 10, 20);
        const near = source(50, 50, 10, 20);
        // Whichever order they arrive in, both cells are wanted. A fold would
        // answer with whichever was written last.
        expect(desiredResidency(cells, [near, far], new Set()).target).toEqual(['c_0_0', 'c_5_0']);
        expect(desiredResidency(cells, [far, near], new Set()).target).toEqual(['c_0_0', 'c_5_0']);
    });

    it('keeps a cell one source still needs when another has left it', () => {
        const cells = [cell(0, 0)];
        const resident = new Set(['c_0_0']);
        const left = source(9999, 9999, 10, 20);
        const stayed = source(50, 50, 10, 20);
        expect(desiredResidency(cells, [left, stayed], resident).toUnload).toEqual([]);
        // Either order: whichever is written last must not be the whole answer.
        expect(desiredResidency(cells, [stayed, left], resident).toUnload).toEqual([]);
        // …and gives it up only when NO source needs it.
        expect(desiredResidency(cells, [left], resident).toUnload).toEqual(['c_0_0']);
    });

    it('prepares further out than it publishes, and does not publish what it prepared', () => {
        const cells = [cell(0, 0), cell(3, 0)];
        // c_3_0 starts 300 past this source; inside prefetch, outside load.
        const d = desiredResidency(cells, [source(0, 50, 100, 150, 400)], new Set());
        expect(d.prefetch).toEqual(['c_0_0', 'c_3_0']);
        expect(d.target).toEqual(['c_0_0']);
        expect(d.toLoad).toEqual(['c_0_0']);
    });

    it('unions what the sources prepare, the same way it unions what they demand', () => {
        const cells = [cell(0, 0), cell(5, 0)];
        const here = source(50, 50, 10, 20, 60);
        const there = source(550, 50, 10, 20, 60);
        expect(desiredResidency(cells, [here, there], new Set()).prefetch)
            .toEqual(['c_0_0', 'c_5_0']);
        expect(desiredResidency(cells, [there, here], new Set()).prefetch)
            .toEqual(['c_0_0', 'c_5_0']);
    });

    it('never prepares less far than it demands, whatever the author wrote', () => {
        // The wider of the two is what preparation uses. OUTSIDE the cell on
        // purpose: a source standing in one is zero away, and zero is within
        // every radius including the one under test.
        const d = desiredResidency([cell(0, 0)], [source(150, 50, 100, 150, 0)], new Set());
        expect(d.target).toEqual(['c_0_0']);
        expect(d.prefetch).toEqual(['c_0_0']);
    });

    it('publishes the nearest demanded cell first', () => {
        const cells = [cell(3, 0), cell(1, 0), cell(2, 0)];
        // Standing left of all three: c_1_0 is nearest, c_3_0 furthest, and the
        // manifest deliberately lists them out of order.
        const d = desiredResidency(cells, [source(0, 300, 5000, 6000)], new Set());
        expect(d.toLoad).toEqual(['c_1_0', 'c_2_0', 'c_3_0']);
    });

    it('orders demand and prefetch by the nearest source even if another source supplied the reach', () => {
        const cells = [cell(0, 0), cell(2, 0), cell(4, 0)];
        const broad = source(50, 150, 400, 450, 500);
        const close = source(410, -5, 0, 0, 0);
        const distant = source(-10000, 10000, 20, 20, 20);
        for (const sources of [[broad, close, distant], [distant, close, broad]]) {
            const decision = desiredResidency(cells, sources, new Set());
            expect(decision.target).toEqual(['c_0_0', 'c_2_0', 'c_4_0']);
            expect(decision.toLoad).toEqual(['c_4_0', 'c_0_0', 'c_2_0']);
            expect(decision.prefetch).toEqual(decision.toLoad);
        }
    });

    it('keeps manifest order for tied distances and preserves each queue’s membership', () => {
        const cells = [cell(2, 0), cell(0, 0), cell(3, 0), cell(4, 0), cell(7, 0), cell(-3, 0)];
        const decision = desiredResidency(cells, [source(150, 50, 50, 250, 150), source(750, 50, 0, 0, NaN)],
            new Set(['c_4_0', 'c_-3_0']));
        expect(decision).toEqual({
            target: ['c_2_0', 'c_0_0', 'c_4_0', 'c_7_0'],
            prefetch: ['c_2_0', 'c_0_0', 'c_3_0'],
            toLoad: ['c_7_0', 'c_2_0', 'c_0_0'],
            toUnload: ['c_-3_0'],
        });
    });

    it('ranks a diagonal outside-reach source by its exact distance', () => {
        const cells = [cell(0, 0), cell(2, 0)];
        const broad = source(150, 200, 200, 200, 200);
        const diagonal = source(-30, -30, 0, 0, 0);
        const axial = source(340, 50, 0, 0, 0);
        for (const sources of [[broad, diagonal, axial], [axial, diagonal, broad]]) {
            const decision = desiredResidency(cells, sources, new Set());
            expect(decision.target).toEqual(['c_0_0', 'c_2_0']);
            expect(decision.toLoad).toEqual(['c_2_0', 'c_0_0']);
            expect(decision.prefetch).toEqual(decision.toLoad);
        }
    });

    it('partitions on XZ only — a source overhead still holds the ground', () => {
        // Y is not in the sample at all: a cell is a vertical column, so a source
        // on a tower's roof keeps the floors below it resident.
        const d = desiredResidency([cell(0, 0)], [source(50, 50, 10, 20)], new Set());
        expect(d.target).toEqual(['c_0_0']);
    });
});

/**
 * A host with a renderer that always readies. `readiness` steers what the
 * readying answers, so a criterion can put a cell in front of every outcome the
 * obligation has — a claim, a debt, and no renderer at all.
 */
function recordingHost(readiness?: () => RenderReadiness) {
    const loaded = new Set<string>();
    const readied = new Set<string>();
    const calls: string[] = [];
    const pending: Array<() => void> = [];
    let deferred = false;
    const host: WorldStreamHost = {
        register(config) { calls.push(`register:${config.name}`); },
        prepare(name) {
            calls.push(`prepare:${name}`);
            const settle = (): void => { readied.add(name); };
            if (!deferred) { settle(); return Promise.resolve(); }
            return new Promise((resolve) => pending.push(() => { settle(); resolve(); }));
        },
        ...(readiness ? {
            readyRenderPrograms(name: string): Promise<RenderReadiness> {
                calls.push(`ready:${name}`);
                return Promise.resolve(readiness());
            },
        } : {}),
        discardPrepared(name) {
            calls.push(`discard:${name}`);
            // Two receipts per readied cell, so "gave them back" is a number and
            // not the absence of a complaint.
            return readied.delete(name) ? 2 : 0;
        },
        loadAdditive(name) {
            calls.push(`load:${name}`);
            const settle = (): void => { readied.delete(name); loaded.add(name); };
            if (!deferred) { settle(); return Promise.resolve({}); }
            return new Promise((resolve) => pending.push(() => { settle(); resolve({}); }));
        },
        unload(name, options) {
            calls.push(`unload:${name}:${options?.keepPersistent}`);
            const settle = (): void => { loaded.delete(name); };
            if (!deferred) { settle(); return Promise.resolve(); }
            return new Promise((resolve) => pending.push(() => { settle(); resolve(); }));
        },
        isLoaded: (name) => loaded.has(name),
    };
    return {
        host, loaded, readied, calls,
        defer(on: boolean) { deferred = on; },
        settle() { const queued = pending.splice(0); for (const run of queued) run(); },
    };
}

const manifest = (...cells: WorldCell[]): WorldManifest =>
    ({ version: 1, scene: 'main', cellSize: 100, persistentRefs: [], cells });

it.skipIf(!HAS_WASM)('loads the cooked cell under a distant parented source', async () => {
    const core = await loadWasmModule(), app = App.new();
    app.connectCpp(new core.Registry(), core, { ownedRegistry: true });
    app.addPlugin(sceneManagerPlugin);
    const { host, loaded } = recordingHost();
    const { world } = app;
    const streamer = new WorldStreamer(host, world);
    app.insertResource(WorldStreaming, streamer);
    const far = 2 ** 28;
    try {
        setRenderOriginStep(16);
        const rig = world.spawn(), focus = world.spawn();
        world.insert(rig, Transform, { position: { x: far, y: 0, z: 0 } });
        world.insert(focus, Transform, { position: { x: 10, y: 0, z: 3 } });
        world.setParent(focus, rig);
        world.insert(focus, WorldStreamingSource, { loadRadius: 0, unloadRadius: 0, prefetchRadius: 0 });
        const cx = far / 8;
        await streamer.loadManifest({ ...manifest(cell(cx, 0, 8), cell(cx + 1, 0, 8)), cellSize: 8 });
        await app.tick(1 / 60);
        await vi.waitFor(() => expect([...loaded]).toEqual([`c_${cx + 1}_0`]));
    } finally {
        setRenderOriginStep(0);
        await streamer.clear();
        app.quit();
    }
});

describe('WorldStreamer', () => {
    it.each(['wait', 'publish', 'budget'] as const)('keeps returning demand urgent through cell teardown under %s', async policy => {
        const { host, loaded, calls } = recordingHost();
        const tile = cell(0, 0);
        const departure = reservePromise<void>();
        let priority = false;
        const preparationPriority: boolean[] = [];
        const prepare = host.prepare.bind(host);
        host.prepare = name => {
            preparationPriority.push(priority);
            return prepare(name);
        };
        host.unload = async name => { await departure.promise; loaded.delete(name); };
        host.urge = (_name, urgent) => { priority = urgent; };
        const streamer = new WorldStreamer(host);
        host.rush = vi.fn(() => { if (streamer.residencyOf(tile.name) === 'unloading') departure.resolve(); });
        streamer.setPolicy({ slowStreaming: policy });
        await streamer.loadManifest(manifest(tile));
        const nearby = [source(50, 50, 10, 20)];
        streamer.update(nearby);
        await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
        vi.mocked(host.rush).mockClear();
        try {
            streamer.update([]);
            expect(streamer.residencyOf(tile.name)).toBe('unloading');
            streamer.update(nearby);
            expect(streamer.status().holding).toBe(policy === 'wait');
            expect(host.rush).toHaveBeenCalledTimes(policy === 'budget' ? 0 : 1);
            if (policy === 'budget') departure.resolve();
            await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
            expect(preparationPriority.at(-1)).toBe(true);
            expect(calls.filter(call => call === `load:${tile.name}`)).toHaveLength(2);
            expect(streamer.status().holding).toBe(false);
        } finally {
            departure.resolve();
            await streamer.clear();
        }
    });

    it.skipIf(!HAS_WASM)('finishes retiring the old scene before republishing a cell the source returns to', async () => {
        const engine = await loadWasmModule();
        const app = App.new(), registry = new engine.Registry();
        app.connectCpp(registry, engine);
        app.addPlugin(sceneManagerPlugin);
        const streamer = app.getResource(WorldStreaming);
        const tile = cell(0, 0);
        const started = reservePromise<void>(), release = reservePromise<void>();
        let retiring = false;
        let publications = 0;
        const nearby = [source(50, 50, 10, 20)];
        try {
            await streamer.loadManifest(manifest(tile), entry => ({
                name: entry.name,
                setup(ctx) { publications++; ctx.spawn(); },
                async retire(entities, retirement) {
                    retirement?.hideRoots();
                    retiring = true;
                    started.resolve();
                    await release.promise;
                    for (const entity of entities) retirement?.despawn(entity);
                    retiring = false;
                },
                rush() { if (retiring) release.resolve(); },
            }));
            streamer.update(nearby);
            await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
            expect(registry.entityCount()).toBe(1);
            streamer.update([]);
            await started.promise;
            streamer.update(nearby);
            await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
            expect(publications).toBe(2);
            expect(registry.entityCount()).toBe(1);
            expect(streamer.status().holding).toBe(false);
        } finally {
            release.resolve();
            await streamer.clear();
            app.quit({ keepRenderer: true });
            registry.delete();
        }
    });

    it.skipIf(!HAS_WASM).each([0, 128])('reports sorted source rows and counts inactive renderers with %i extra objects', async extras => {
        const engine = await loadWasmModule();
        const app = App.new(), registry = new engine.Registry();
        app.connectCpp(registry, engine);
        app.addPlugin(sceneManagerPlugin);
        enableSceneOrigins(app);
        const streamer = app.getResource(WorldStreaming), manager = app.getResource(SceneManager);
        const tile = cell(0, 0);
        try {
            await streamer.loadManifest(manifest(tile), c => ({ name: c.name, data: { version: 4, name: c.name, entities: [
                { id: 50, name: 'Inert', parent: null, children: [], components: [] },
                { id: 5, name: 'Hidden sprite', parent: null, children: [], components: [
                    { type: 'Disabled', data: {} }, { type: 'Sprite', data: {} },
                ] },
            ] }, setup(ctx) {
                const dynamic = ctx.spawn();
                app.world.insert(dynamic, Sprite, {});
                app.world.insert(dynamic, MeshRenderer, {});
                for (let i = 0; i < extras; i++) ctx.spawn();
            } }));
            streamer.update([source(50, 50, 10, 20)]);
            await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
            const report = worldResidencyReport(app);
            expect(report.cellRows[tile.name].map(row => row.id)).toEqual([5, 50]);
            expect(report.cellEntityCounts[tile.name]).toBe(3 + extras);
            expect(report.cellRenderCounts[tile.name]).toBe(2);
            const authored = report.cellRows[tile.name][0].entity as Entity;
            app.world.despawn(authored);
            expect(manager.getScene(tile.name)?.entities.has(authored)).toBe(false);
            const after = worldResidencyReport(app);
            expect(after.cellRows[tile.name].map(row => row.id)).toEqual([50]);
            expect(after.cellRenderCounts[tile.name]).toBe(1);
        } finally {
            await streamer.clear();
            app.quit({ keepRenderer: true });
            registry.delete();
        }
    });

    it.skipIf(!HAS_WASM).each(['disconnect', 'in-place reset'] as const)('reports only the current population before the next update after %s', async reset => {
        const engine = await loadWasmModule();
        const app = App.new(), first = new engine.Registry(), next = new engine.Registry();
        const module: ESEngineModule = Object.create(engine);
        module.registry_entityChangeResetEpochAddress = undefined;
        app.connectCpp(first, module);
        const api = worldEngineApi(app.world)!;
        let epoch = api.registry_entityChangeResetEpoch!(first);
        api.registry_entityChangeResetEpoch = () => epoch;
        app.addPlugin(sceneManagerPlugin);
        enableSceneOrigins(app);
        const streamer = app.getResource(WorldStreaming), manager = app.getResource(SceneManager);
        const tile = cell(0, 0);
        try {
            await streamer.loadManifest(manifest(tile), c => ({ name: c.name,
                data: { version: 4, name: c.name, entities: [{ id: 15, name: 'Authored', parent: null, children: [], components: [] }] },
            }));
            streamer.update([source(50, 50, 10, 20)]);
            await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
            const [authored] = manager.getScene(tile.name)!.entities;
            expect(worldResidencyReport(app).cellRows[tile.name]).toEqual([{ id: 15, entity: authored }]);
            if (reset === 'disconnect') app.connectCpp(next, engine);
            else { first.destroy(authored); epoch++; }
            app.world.spawn();

            const report = worldResidencyReport(app);
            expect(report).toMatchObject({ cellCount: 1, residentCells: [], desiredCells: [] });
            expect(report.cellRows).toEqual({});
            expect(report.cellEntityCounts).toEqual({});
            expect(report.delivery).toEqual({});
            expect(manager.getScene(tile.name)).toBeNull();
            streamer.update([source(115, 50, 10, 20)]);
            await vi.waitFor(() => expect(worldResidencyReport(app).residentCells).toEqual([tile.name]));
            const rows = worldResidencyReport(app).cellRows[tile.name];
            expect(rows.map(row => row.id)).toEqual([15]);
            expect(rows[0].entity).not.toBe(authored);
        } finally {
            await streamer.clear();
            app.quit({ keepRenderer: true });
            first.delete(); next.delete();
        }
    });

    it.skipIf(!HAS_WASM).each(['resident', 'publishing'] as const)('rebuilds a %s manifest cell in a replacement registry while the source stays in the keep band', async initial => {
        const engine = await loadWasmModule();
        const app = App.new(), first = new engine.Registry(), replacement = new engine.Registry();
        app.connectCpp(first, engine);
        app.addPlugin(sceneManagerPlugin);
        const streamer = app.getResource(WorldStreaming), manager = app.getResource(SceneManager);
        const tile = cell(0, 0);
        const oldSetup = reservePromise<void>(), nextPrepare = reservePromise<void>();
        const prepare = vi.fn(async () => {}).mockResolvedValueOnce(undefined).mockImplementationOnce(() => nextPrepare.promise);
        const setup = vi.fn(async (ctx: { spawn(): unknown }) => { ctx.spawn(); });
        if (initial === 'publishing') setup.mockImplementationOnce(() => oldSetup.promise);
        try {
            await streamer.loadManifest(manifest(tile), c => ({ name: c.name, prepare, setup }));
            streamer.update([source(50, 50, 10, 20)]);
            await vi.waitFor(() => expect(setup).toHaveBeenCalledOnce());
            if (initial === 'resident') await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
            const before = manager.getScene(tile.name);
            app.connectCpp(replacement, engine);
            streamer.update([source(115, 50, 10, 20)]);
            await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
            oldSetup.resolve();
            await flush();
            streamer.update([source(115, 50, 10, 20)]);
            expect(streamer.status().desiredCells).toEqual([tile.name]);
            nextPrepare.resolve();
            await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
            expect(replacement.entityCount()).toBe(1);
            expect(manager.getScene(tile.name)).not.toBe(before);
        } finally {
            oldSetup.resolve(); nextPrepare.resolve();
            await streamer.clear();
            app.quit({ keepRenderer: true });
            first.delete(); replacement.delete();
        }
    });

    it.skipIf(!HAS_WASM)('swaps the near and proxy scenes without another source update after either load', async () => {
        const engine = await loadWasmModule();
        const app = App.new(), registry = new engine.Registry();
        app.connectCpp(registry, engine);
        app.addPlugin(sceneManagerPlugin);
        const streamer = app.getResource(WorldStreaming), manager = app.getResource(SceneManager);
        const tile = { ...cell(0, 0), proxy: 'world/proxy.json' };
        const proxyName = farProxySceneName(tile.name);
        const configure = (name: string) => ({ name, setup: (ctx: { spawn(): unknown }) => { ctx.spawn(); } });
        const expectOnly = async (present: string, absent: string) => {
            await vi.waitFor(() => {
                expect(manager.isLoaded(present)).toBe(true);
                expect(manager.isLoaded(absent)).toBe(false);
                expect(registry.entityCount()).toBe(1);
            });
        };
        try {
            await streamer.loadManifest({ ...manifest(tile), farDistance: 150 }, c => configure(c.name), (_, name) => configure(name));
            const distant = [source(200, 50, 10, 20)];
            streamer.update(distant);
            await expectOnly(proxyName, tile.name);
            streamer.update([source(50, 50, 10, 20)]);
            await expectOnly(tile.name, proxyName);
            streamer.update(distant);
            await expectOnly(proxyName, tile.name);
        } finally {
            await streamer.clear();
            app.quit({ keepRenderer: true });
            registry.delete();
        }
    });

    it.skipIf(!HAS_WASM)('rebuilds a far proxy after replacing the registry', async () => {
        const engine = await loadWasmModule();
        const app = App.new(), first = new engine.Registry(), replacement = new engine.Registry();
        app.connectCpp(first, engine);
        app.addPlugin(sceneManagerPlugin);
        const streamer = app.getResource(WorldStreaming);
        const tile = { ...cell(0, 0), proxy: 'world/proxy.json' };
        const configure = (name: string) => ({ name, setup: (ctx: { spawn(): unknown }) => { ctx.spawn(); } });
        const distant = [source(200, 50, 10, 20)];
        try {
            await streamer.loadManifest({ ...manifest(tile), farDistance: 150 }, c => configure(c.name), (_, name) => configure(name));
            streamer.update(distant);
            await vi.waitFor(() => expect(streamer.status().proxyCells).toEqual([tile.name]));
            expect(first.entityCount()).toBe(1);
            app.connectCpp(replacement, engine);
            streamer.update(distant);
            await vi.waitFor(() => expect(streamer.status().proxyCells).toEqual([tile.name]));
            expect(replacement.entityCount()).toBe(1);
            expect(streamer.status().residentCells).toEqual([]);
        } finally {
            await streamer.clear();
            app.quit({ keepRenderer: true });
            first.delete(); replacement.delete();
        }
    });

    it.skipIf(!HAS_WASM).each(['disconnect', 'in-place reset'] as const)('adopts the next manifest without waiting for old readiness after a %s', async reset => {
        const engine = await loadWasmModule();
        const app = App.new(), first = new engine.Registry(), replacement = new engine.Registry();
        const module: ESEngineModule = Object.create(engine);
        module.registry_entityChangeResetEpochAddress = undefined;
        app.connectCpp(first, reset === 'disconnect' ? engine : module);
        const api = worldEngineApi(app.world)!;
        let epoch = api.registry_entityChangeResetEpoch!(first);
        api.registry_entityChangeResetEpoch = () => epoch;
        app.addPlugin(sceneManagerPlugin);
        const streamer = app.getResource(WorldStreaming), manager = app.getResource(SceneManager);
        const tile = cell(0, 0), oldReadiness = reservePromise<RenderReadiness>(), entered = reservePromise<void>();
        const nearby = [source(50, 50, 10, 20)];
        let adoption: Promise<void> | undefined;
        try {
            await streamer.loadManifest(manifest(tile), c => ({ name: c.name, readyRenderPrograms() {
                entered.resolve();
                return oldReadiness.promise;
            } }));
            streamer.update(nearby);
            await entered.promise;
            const next = { ...manifest(tile), scene: 'next' };
            adoption = streamer.loadManifest(next, c => ({ name: c.name, setup(ctx) { ctx.spawn(); } }));
            await flush();
            expect(streamer.manifest?.scene).toBe('main');
            if (reset === 'disconnect') app.connectCpp(replacement, engine);
            else {
                // Simulate the native clear notification without swapping the WASM registry object.
                epoch++;
                streamer.update(nearby);
            }
            await vi.waitFor(() => expect(streamer.manifest).toBe(next));
            await adoption;
            streamer.update(nearby);
            await vi.waitFor(() => expect(streamer.residencyOf(tile.name)).toBe('resident'));
            oldReadiness.resolve({ applicable: false });
            await flush();
            expect(manager.isLoaded(tile.name)).toBe(true);
            expect(app.world.getCppRegistry()!.entityCount()).toBe(1);
        } finally {
            oldReadiness.resolve({ applicable: false });
            await adoption;
            await streamer.clear();
            app.quit({ keepRenderer: true });
            first.delete(); replacement.delete();
        }
    });

    it.skipIf(!HAS_WASM).each(['disconnect', 'first connection'] as const)('finishes clearing on %s even if the host still owes a readiness response', async change => {
        const engine = await loadWasmModule(), world = new World(), registry = new engine.Registry();
        const { host, calls } = recordingHost();
        const readiness = reservePromise<RenderReadiness>();
        host.readyRenderPrograms = vi.fn(() => readiness.promise);
        const streamer = new WorldStreamer(host, world);
        if (change === 'disconnect') world.connectCpp(registry, engine);
        try {
            await streamer.loadManifest(manifest(cell(0, 0)));
            streamer.update([source(50, 50, 10, 20)]);
            await vi.waitFor(() => expect(host.readyRenderPrograms).toHaveBeenCalledOnce());
            let cleared = false;
            const clearing = streamer.clear().then(() => { cleared = true; });
            await flush();
            expect(cleared).toBe(false);
            world.disconnectCpp();
            if (change === 'first connection') {
                // Disconnecting an already detached world leaves the population in place.
                await flush();
                expect(cleared).toBe(false);
                world.connectCpp(registry, engine);
                streamer.update([]);
            }
            await vi.waitFor(() => expect(cleared).toBe(true));
            await clearing;
            readiness.resolve({ applicable: false });
            await flush();
            expect(calls).not.toContain('load:c_0_0');
        } finally {
            readiness.resolve({ applicable: false });
            await streamer.clear();
            world.disconnectCpp(); registry.delete();
        }
    });

    // `prepared` means every obligation publication has is satisfied — not that
    // the assets arrived. A cell whose programs are not ready is one whose first
    // visible frame pays for them, which is the frame a player is looking at.
    describe('the render-program obligation gates prepared', () => {
        const claim: RenderReadiness =
            { applicable: true, stamp: { digestLo: 7, digestHi: 0, programEpoch: 3 } };
        // Speculated, never demanded: the cell stays where preparation leaves it
        // instead of being published the instant it is ready, which is what makes
        // `prepared` observable at all.
        const nearby = () => source(250, 50, 10, 20, 200);

        it('a cell with a valid claim is prepared', async () => {
            const { host } = recordingHost(() => claim);
            const s = new WorldStreamer(host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([nearby()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('prepared');
            expect(s.renderReadinessOf('c_0_0'))
                .toEqual({ digestLo: 7, digestHi: 0, programEpoch: 3 });
        });

        it('a cell whose readying made NO claim is not prepared, whatever its assets did',
           async () => {
            const { host, readied } = recordingHost(() => ({ applicable: true, stamp: null }));
            const s = new WorldStreamer(host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([nearby()]);
            await flush();
            // The assets are in — this is precisely the state the old contract
            // called prepared, and publishing from it is the defect.
            expect(readied.has('c_0_0')).toBe(true);
            expect(s.residencyOf('c_0_0')).not.toBe('prepared');
            expect(s.residencyOf('c_0_0')).toBe('preparing');
        });

        // The phase prefetch exists to hide: unnamed, it was 6 ms of preparation
        // nothing could account for. What it cost is the work, not the wait — a
        // promise nobody settles still readied.
        it('names what the readying cost, as the work rather than the wait', async () => {
            let clock = 0;
            const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
            try {
                const base = recordingHost(() => claim);
                const host: WorldStreamHost = {
                    ...base.host,
                    readyRenderPrograms() {
                        clock += 7;
                        return new Promise<RenderReadiness>(() => { /* never settles */ });
                    },
                };
                const s = new WorldStreamer(host);
                s.loadManifest(manifest(cell(0, 0)));
                s.update([nearby()]);
                await flush();
                // Still owed — the claim never came back — and the cost is named.
                expect(s.residencyOf('c_0_0')).toBe('preparing');
                expect(s.delivery()['c_0_0']?.phases.readying).toBeCloseTo(7, 6);
            } finally {
                now.mockRestore();
            }
        });

        // No renderer is no obligation, so there is no phase — an absent cost and
        // a zero one are the same only if nothing was ever owed.
        it('names no readying where there was no renderer to ready', async () => {
            const { host } = recordingHost();
            const s = new WorldStreamer(host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([nearby()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('prepared');
            expect(s.delivery()['c_0_0']?.phases.readying).toBeUndefined();
        });

        it('an unpaid claim is a debt the next progression retries', async () => {
            let answer: RenderReadiness = { applicable: true, stamp: null };
            const { host, calls } = recordingHost(() => answer);
            const s = new WorldStreamer(host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([nearby()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('preparing');

            // The device settled, or whatever refused the claim stopped. The
            // preparation must continue rather than start over.
            answer = claim;
            s.update([nearby()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('prepared');
            expect(calls.filter((c) => c === 'prepare:c_0_0')).toHaveLength(1);
            expect(calls.filter((c) => c === 'ready:c_0_0')).toHaveLength(2);
        });

        it('a readying that throws leaves the debt, not a prepared cell', async () => {
            const { host } = recordingHost(() => { throw new Error('device went away'); });
            const s = new WorldStreamer(host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([nearby()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('preparing');
        });

        it('a host with no renderer satisfies the obligation by not having it', async () => {
            const { host, calls } = recordingHost(() => ({ applicable: false }));
            const s = new WorldStreamer(host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([nearby()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('prepared');
            expect(calls).toContain('ready:c_0_0');
            // Not applicable holds NO claim. An empty stamp would be a claim
            // about nothing, and publication would later re-check it against the
            // live renderer as if a renderer had made it.
            expect(s.renderReadinessOf('c_0_0')).toBeNull();
        });

        it('a host that predates the obligation is not held to it', async () => {
            const { host, calls } = recordingHost();
            const s = new WorldStreamer(host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([nearby()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('prepared');
            expect(calls.some((c) => c.startsWith('ready:'))).toBe(false);
            expect(s.renderReadinessOf('c_0_0')).toBeNull();
        });
    });

    // Entering prepared with a true claim is not publishing with one that is still
    // true. Requirements change and programs go cold, and each is caught on its
    // own: a gate seeing only "something differs" stays green with one side cut.
    describe('publication re-checks the claim it was prepared with', () => {
        const stamp = (digestLo: number, programEpoch: number): RenderReadiness =>
            ({ applicable: true, stamp: { digestLo, digestHi: 0, programEpoch } });
        /** Speculated first, then demanded: a dwell is what makes a claim age. */
        const far = () => source(250, 50, 10, 20, 200);
        const near = () => source(50, 50, 10, 20, 200);

        async function preparedThenDemanded(answer: () => RenderReadiness) {
            const rec = recordingHost(answer);
            const s = new WorldStreamer(rec.host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([far()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('prepared');
            return { s, ...rec };
        }

        it('a claim that is still true publishes without readying again', async () => {
            let answer = stamp(7, 3);
            const { s, calls } = await preparedThenDemanded(() => answer);
            const readiedAtPrepare = calls.filter((c) => c === 'ready:c_0_0').length;

            s.update([near()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('resident');
            // One revalidation, and it found nothing to do: the derivation is the
            // cost of asking, and it compiled nothing because nothing changed.
            expect(calls.filter((c) => c === 'ready:c_0_0'))
                .toHaveLength(readiedAtPrepare + 1);
            expect(s.renderReadinessOf('c_0_0'))
                .toEqual({ digestLo: 7, digestHi: 0, programEpoch: 3 });
            // Nothing was restamped, which is what "the claim held" means.
            expect(s.restampsOf('c_0_0')).toBe(0);
        });

        it('a requirement that changed during the dwell is re-readied before publishing',
           async () => {
            let answer = stamp(7, 3);
            const { s } = await preparedThenDemanded(() => answer);
            // Same epoch: only WHAT is needed moved. An environment map arriving
            // flips a variant without any program going cold.
            answer = stamp(99, 3);

            s.update([near()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('resident');
            expect(s.renderReadinessOf('c_0_0'))
                .toEqual({ digestLo: 99, digestHi: 0, programEpoch: 3 });
            // The DIGEST half caught it: a comparison blind to requirements
            // would have published on the claim it was prepared with.
            expect(s.restampsOf('c_0_0')).toBe(1);
        });

        it('a program cache emptied during the dwell is re-readied before publishing',
           async () => {
            let answer = stamp(7, 3);
            const { s } = await preparedThenDemanded(() => answer);
            // Same digest: the content needs exactly what it needed, and the
            // programs that covered it are gone. This is the device-loss shape.
            answer = stamp(7, 8);

            s.update([near()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('resident');
            expect(s.renderReadinessOf('c_0_0'))
                .toEqual({ digestLo: 7, digestHi: 0, programEpoch: 8 });
            // The EPOCH half caught it, independently of the digest one.
            expect(s.restampsOf('c_0_0')).toBe(1);
        });

        it('a re-readying that makes no claim blocks publication, and stays owed',
           async () => {
            let answer = stamp(7, 3);
            const { s, loaded } = await preparedThenDemanded(() => answer);
            // The device went away again mid-readying: claimValid = 0.
            answer = { applicable: true, stamp: null };

            s.update([near()]);
            await flush();
            expect(loaded.has('c_0_0')).toBe(false);
            // Not sent backwards: it satisfied everything preparation asks, and
            // still does. What it cannot do is publish.
            expect(s.residencyOf('c_0_0')).toBe('prepared');

            answer = stamp(7, 9);
            s.update([near()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('resident');
            expect(s.renderReadinessOf('c_0_0'))
                .toEqual({ digestLo: 7, digestHi: 0, programEpoch: 9 });
        });

        it('a re-readying that throws blocks publication too', async () => {
            let answer: () => RenderReadiness = () => stamp(7, 3);
            const { s, loaded } = await preparedThenDemanded(() => answer());
            answer = () => { throw new Error('device went away'); };

            s.update([near()]);
            await flush();
            expect(loaded.has('c_0_0')).toBe(false);
            expect(s.residencyOf('c_0_0')).toBe('prepared');
        });

        it('a host with no renderer publishes without any of this', async () => {
            const { host, calls } = recordingHost(() => ({ applicable: false }));
            const s = new WorldStreamer(host);
            s.loadManifest(manifest(cell(0, 0)));
            s.update([far()]);
            await flush();
            const readiedAtPrepare = calls.filter((c) => c === 'ready:c_0_0').length;

            s.update([near()]);
            await flush();
            expect(s.residencyOf('c_0_0')).toBe('resident');
            // Nothing to keep fresh, so publication asks nobody anything.
            expect(calls.filter((c) => c === 'ready:c_0_0')).toHaveLength(readiedAtPrepare);
        });
    });

    it('registers every cell as a scene the game itself never names', async () => {
        const { host, calls } = recordingHost();
        new WorldStreamer(host).loadManifest(manifest(cell(0, 0), cell(1, 0)));
        expect(calls).toEqual(['register:c_0_0', 'register:c_1_0']);
    });

    it('brings a cell in, and takes it out taking everything with it', async () => {
        const { host, calls, loaded } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(0, 0)));

        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(loaded.has('c_0_0')).toBe(true);
        expect(streamer.residencyOf('c_0_0')).toBe('resident');

        streamer.update([source(9999, 9999, 10, 20)]);
        await flush();
        expect(loaded.has('c_0_0')).toBe(false);
        // keepPersistent false: a cell's unload takes what the cell brought, or
        // residency leaves behind exactly what it exists to remove.
        expect(calls).toContain('unload:c_0_0:false');
    });

    it('does not churn a cell a source is breathing across the boundary of', async () => {
        const { host } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(0, 0)));
        // Inside the band the whole time: in at 5 past the edge, back out to 15.
        for (let i = 0; i < 20; i++) {
            streamer.update([source(i % 2 === 0 ? 105 : 115, 50, 10, 20)]);
            await flush();
        }
        const status = streamer.status();
        expect(status.loadCount).toBe(1);
        expect(status.unloadCount).toBe(0);
        expect(status.residentCells).toEqual(['c_0_0']);
    });

    it('keeps exact queries local even when the unload radius covers the whole map', async () => {
        const streamer = new WorldStreamer(recordingHost().host);
        const cells = Array.from({ length: 1024 }, (_, i) => cell(i % 32, Math.floor(i / 32)));
        await streamer.loadManifest(manifest(...cells));
        const camera = source(1650, 1650, 10, Infinity, 20);
        streamer.update([camera]);
        await flush();
        let reads = 0;
        streamer.update([{ ...camera, get x() { reads++; return camera.x; } }]);
        expect(streamer.status().residentCells).toEqual(['c_16_16']);
        // A linear number of source reads means every idle box took the exact distance path.
        expect(reads).toBeLessThan(16);
    });

    it('skips the gap between distant sources with different radii', async () => {
        const streamer = new WorldStreamer(recordingHost().host);
        const cells = Array.from({ length: 1024 }, (_, i) => cell(i % 32, Math.floor(i / 32)));
        await streamer.loadManifest(manifest(...cells));
        const cameras = [source(250, 250, 75, 90), source(2950, 2950, 0, 5)];
        const expected = desiredResidency(cells, cameras, new Set()).target;
        streamer.update(cameras);
        await vi.waitFor(() => expect(streamer.status().residentCells).toEqual(expected));
        expect(expected).toHaveLength(10);
        let reads = 0;
        streamer.update(cameras.map(camera => ({ ...camera, get x() { reads++; return camera.x; } })));
        expect(reads).toBeLessThan(30);
    });

    it('matches the complete decision as sources move and registered bounds change', async () => {
        const streamer = new WorldStreamer(recordingHost().host);
        const overhang = cell(200, 8);
        const cells = [cell(0, 0), cell(1, 1), cell(-2, 0), cell(20, 4), overhang];
        await streamer.loadManifest(manifest(...cells));
        const camera = source(103, 104, 5, 25, 10);
        async function reconcile(sources: ResidencySource[]) {
            const expected = desiredResidency(cells, sources, new Set(streamer.status().residentCells));
            streamer.update(sources);
            const status = streamer.status();
            expect(status.desiredCells).toEqual(expected.target);
            expect(new Set(status.prefetchCells)).toEqual(new Set(expected.prefetch));
            await vi.waitFor(() => expect(streamer.status().residentCells).toEqual(expected.target));
        }
        await reconcile([camera]); // Exactly on a circular corner.
        camera.x = 120;
        await reconcile([camera, source(2050, 450, 3, 50, 160)]);
        overhang.minX = 120;
        overhang.minZ = 104;
        await reconcile([camera]);
        expect(streamer.status().residentCells).toContain(overhang.name);
        overhang.minX = 20000;
        await reconcile([source(NaN, 0, 5, 5), source(-150, 50, 0, 10)]);
        await reconcile([]);
    });

    it('keeps the latest urgent demand held when preparation starts another reconciliation', async () => {
        const { host, defer, settle } = recordingHost();
        const streamer = new WorldStreamer(host);
        const prepare = host.prepare.bind(host);
        const left = cell(0, 0), right = cell(30, 0);
        host.prepare = name => {
            const pending = prepare(name);
            if (name === left.name) streamer.update([source(3050, 50, 10, 20)]);
            return pending;
        };
        defer(true);
        await streamer.loadManifest(manifest(left, right));
        streamer.update([source(50, 50, 10, 20)]);
        const status = streamer.status();
        defer(false);
        settle();
        await streamer.clear();
        expect(status.desiredCells).toEqual([right.name]);
        expect(status.urgentCells).toEqual([right.name]);
        expect(status.holding).toBe(true);
    });

    it('does not clear a newer urgent demand for a cell from the earlier prefetch set', async () => {
        const { host, defer, settle } = recordingHost();
        const streamer = new WorldStreamer(host);
        const left = cell(0, 0), right = cell(3, 0);
        const notifications: Array<[string, boolean]> = [];
        host.urge = (name, urgent) => {
            notifications.push([name, urgent]);
            if (name === left.name && urgent) streamer.update([source(350, 50, 10, 20)]);
        };
        defer(true);
        await streamer.loadManifest(manifest(left, right));
        streamer.update([source(50, 50, 10, 20, 300)]);
        const status = streamer.status();
        const duringUpdate = [...notifications];
        defer(false);
        settle();
        await streamer.clear();

        expect(status.desiredCells).toEqual([right.name]);
        expect(status.urgentCells).toEqual([right.name]);
        expect(status.holding).toBe(true);
        expect(duringUpdate).toEqual([[left.name, true], [left.name, false], [right.name, true]]);
    });

    it('resolves an edited box name against the original scene registrations', async () => {
        const streamer = new WorldStreamer(recordingHost().host);
        const near = cell(0, 0), far = cell(50, 50);
        await streamer.loadManifest(manifest(near, far));
        near.name = far.name;
        streamer.update([source(50, 50, 1, 2)]);
        await flush();
        expect(streamer.status().residentCells).toEqual([far.name]);
    });

    it('asks once while a preparation is in flight, and drops what the source undid', async () => {
        const { host, calls, settle, defer } = recordingHost();
        defer(true);
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(0, 0)));

        streamer.update([source(50, 50, 10, 20)]);
        streamer.update([source(50, 50, 10, 20)]);
        expect(calls.filter((c) => c === 'prepare:c_0_0')).toHaveLength(1);

        // The source leaves while the preparation is still in flight. What
        // finishes was begun against a world that has moved, so it is asked again
        // — and the answer now is that nobody wants it.
        streamer.update([source(9999, 9999, 10, 20)]);
        settle();
        await flush();
        expect(calls).toContain('discard:c_0_0');
        expect(calls.filter((c) => c.startsWith('load:'))).toHaveLength(0);
        expect(streamer.residencyOf('c_0_0')).toBe('unloaded');
    });

    it('counts a cell that failed to prepare as absent, so it can be asked for again', async () => {
        const failing: WorldStreamHost = {
            register() {},
            prepare: () => Promise.reject(new Error('no')),
            discardPrepared: () => 0,
            loadAdditive: () => Promise.resolve({}),
            unload: () => Promise.resolve(),
            isLoaded: () => false,
        };
        const streamer = new WorldStreamer(failing);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(streamer.residencyOf('c_0_0')).toBe('unloaded');
    });

    it('readies a speculated cell and does not publish it', async () => {
        const { host, loaded, readied } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(3, 0)));
        // Inside prefetch, outside load: prepared, and nothing in the world.
        streamer.update([source(0, 50, 100, 150, 400)]);
        await flush();
        expect(streamer.residencyOf('c_3_0')).toBe('prepared');
        expect(readied.has('c_3_0')).toBe(true);
        expect(loaded.has('c_3_0')).toBe(false);
        expect(streamer.status().residentCells).toEqual([]);
    });

    it('publishes what it prepared once demand arrives, and calls that a hit', async () => {
        const { host, loaded } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(3, 0)));
        streamer.update([source(0, 50, 100, 150, 400)]);
        await flush();
        streamer.update([source(280, 50, 100, 150, 400)]);
        await flush();
        expect(loaded.has('c_3_0')).toBe(true);
        const status = streamer.status();
        expect(status.prefetchHits).toBe(1);
        expect(status.prefetchMisses).toBe(0);
    });

    it('calls it a miss when demand arrived before anything was ready', async () => {
        const { host } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(streamer.status().prefetchMisses).toBe(1);
        expect(streamer.status().prefetchHits).toBe(0);
    });

    it('calls a preparation still in flight a miss, however it ends', async () => {
        // Rules out reading a hit as "prepared by the time we published it",
        // which is true of every cell that loads. This speculation had not
        // landed when the place was wanted, so it bought nothing.
        const { host, settle, defer } = recordingHost();
        defer(true);
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(3, 0)));
        streamer.update([source(0, 50, 100, 150, 400)]);
        expect(streamer.residencyOf('c_3_0')).toBe('preparing');

        streamer.update([source(280, 50, 100, 150, 400)]);
        expect(streamer.status().prefetchMisses).toBe(1);
        expect(streamer.status().prefetchHits).toBe(0);

        // It goes on to publish from that preparation — the move is right and
        // only the CREDIT is refused.
        settle();
        await flush();
        settle();
        await flush();
        expect(streamer.residencyOf('c_3_0')).toBe('resident');
        expect(streamer.status().prefetchHits).toBe(0);
        expect(streamer.delivery()['c_3_0'].outcome).toBe('miss');
    });

    it('counts a preparation as speculative only when nothing had asked yet', async () => {
        const { host } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(0, 0), cell(3, 0)));
        // c_0_0 is demanded outright; c_3_0 is only speculated about.
        streamer.update([source(50, 50, 100, 150, 400)]);
        await flush();
        expect(streamer.status().prepareCount).toBe(2);
        expect(streamer.status().prefetchRequests).toBe(1);
    });

    it('reports a dwell only where readiness actually waited', async () => {
        const { host } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(0, 0), cell(3, 0)));
        // The band is as wide as the speculation, so walking on does not give
        // c_0_0 up and re-speculate about it — which would clear the very
        // verdict this is reading.
        streamer.update([source(50, 50, 100, 400, 400)]);
        await flush();
        streamer.update([source(280, 50, 100, 400, 400)]);
        await flush();
        const delivery = streamer.delivery();
        // c_0_0 was wanted the instant it was heard of; c_3_0 sat ready first.
        expect(delivery['c_0_0'].outcome).toBe('miss');
        expect(delivery['c_0_0'].dwellMs).toBe(0);
        expect(delivery['c_3_0'].outcome).toBe('hit');
        expect(delivery['c_3_0'].dwellMs).toBeGreaterThanOrEqual(0);
        expect(delivery['c_3_0'].publishMs).toBeGreaterThanOrEqual(0);
    });

    it('readies again, at once, a cell it gave up while still speculating about it', async () => {
        // The shape of speculation without a heading: the streamer knows how far
        // a source is, never which way it is going. Hence the authoring rule —
        // keep prefetchRadius inside unloadRadius, or leaving refetches.
        const { host } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20, 400)]);
        await flush();
        expect(streamer.residencyOf('c_0_0')).toBe('resident');

        // 25 out: past unloadRadius 20, and far inside prefetchRadius 400.
        streamer.update([source(125, 50, 10, 20, 400)]);
        await flush();
        expect(streamer.status().unloadCount).toBe(1);
        expect(streamer.residencyOf('c_0_0')).toBe('prepared');
        expect(streamer.status().prepareCount).toBe(2);
        // And the delivery that ended does not lend its verdict to the one that
        // has not been asked for: a report reading this row would otherwise
        // count a hit for a cell nobody has demanded since.
        expect(streamer.delivery()['c_0_0'].outcome).toBe('');

        // With the band wider than the speculation, the same departure is final.
        const second = recordingHost();
        const kept = new WorldStreamer(second.host);
        kept.loadManifest(manifest(cell(0, 0)));
        kept.update([source(50, 50, 10, 400, 400)]);
        await flush();
        kept.update([source(125, 50, 10, 400, 400)]);
        await flush();
        expect(kept.residencyOf('c_0_0')).toBe('resident');
    });

    it('throws away what a source turned away from, rather than publishing it', async () => {
        const { host, calls, loaded } = recordingHost();
        const streamer = new WorldStreamer(host);
        streamer.loadManifest(manifest(cell(3, 0)));
        streamer.update([source(0, 50, 100, 150, 400)]);
        await flush();
        expect(streamer.residencyOf('c_3_0')).toBe('prepared');
        streamer.update([source(-9999, 50, 100, 150, 400)]);
        await flush();
        expect(calls).toContain('discard:c_3_0');
        expect(loaded.has('c_3_0')).toBe(false);
        expect(streamer.residencyOf('c_3_0')).toBe('unloaded');
        expect(streamer.status().cancelCount).toBe(1);
        // What it acquired came back with it. A discard that forgot the receipts
        // would leak a cell's worth of assets per turn a player takes.
        expect(streamer.status().cancelledRefs).toBe(2);
    });

    it('prepares again when a cell is demanded during its discard callback', async () => {
        const { host, calls, loaded } = recordingHost();
        const streamer = new WorldStreamer(host);
        const box = cell(3, 0);
        const discard = host.discardPrepared.bind(host);
        host.discardPrepared = name => {
            const released = discard(name);
            streamer.update([source(350, 50, 10, 20)]);
            return released;
        };
        await streamer.loadManifest(manifest(box));
        streamer.update([source(0, 50, 100, 150, 400)]);
        await flush();
        expect(streamer.residencyOf(box.name)).toBe('prepared');

        streamer.update([]);
        expect(loaded.has(box.name)).toBe(false);
        await flush();
        expect(calls.filter(call => /^(prepare|discard|load):/.test(call))).toEqual([
            `prepare:${box.name}`, `discard:${box.name}`, `prepare:${box.name}`, `load:${box.name}`,
        ]);
        expect(streamer.residencyOf(box.name)).toBe('resident');
    });

    it('releases late preparation before restarting a cell on hosts that cannot cancel it', async () => {
        const h = recordingHost();
        const box = cell(0, 0), streamer = new WorldStreamer(h.host);
        await streamer.loadManifest(manifest(box));
        h.defer(true);
        const wanted = [source(50, 50, 10, 20)];
        streamer.update(wanted);
        streamer.update([]);
        streamer.update(wanted);
        expect(h.calls).toEqual([`register:${box.name}`, `prepare:${box.name}`, `discard:${box.name}`]);
        h.defer(false);
        h.settle();
        await flush();
        expect(h.calls.slice(3)).toEqual([`discard:${box.name}`, `prepare:${box.name}`, `load:${box.name}`]);
        expect(streamer.residencyOf(box.name)).toBe('resident');
        expect(streamer.status()).toMatchObject({ cancelCount: 1, cancelledRefs: 2 });
    });

    it.each([false, true])('shares a clear requested during a discard (already clearing: %s)', async alreadyClearing => {
        const { host, calls } = recordingHost();
        const streamer = new WorldStreamer(host);
        const box = cell(3, 0);
        const discard = host.discardPrepared.bind(host);
        let cleared: Promise<void> | undefined;
        host.discardPrepared = name => {
            const released = discard(name);
            if (calls.filter(call => call === `discard:${name}`).length === 1) cleared = streamer.clear();
            return released;
        };
        await streamer.loadManifest(manifest(box));
        streamer.update([source(0, 50, 100, 150, 400)]);
        await flush();

        const original = alreadyClearing ? streamer.clear() : undefined;
        if (!alreadyClearing) streamer.update([]);
        expect(cleared).toBeDefined();
        if (alreadyClearing) expect(cleared).toBe(original);
        await cleared;
        expect(calls.filter(call => call === `discard:${box.name}`)).toHaveLength(1);
        expect(streamer.residencyOf(box.name)).toBe('unloaded');
    });
});

describe('world residency teardown and replacement', () => {
    it('releases prepared assets when the world is cleared', async () => {
        const h = recordingHost();
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(3, 0)));
        streamer.update([source(0, 50, 100, 150, 400)]);
        await flush();
        expect(h.readied.size).toBe(1);
        await streamer.clear();
        await flush();
        expect(h.readied.size).toBe(0);
        expect(streamer.status().prefetchCells).toEqual([]);
        expect(streamer.residencyOf('c_3_0')).toBe('unloaded');
    });

    it('discards a preparation that finishes after clearing began', async () => {
        const h = recordingHost(); h.defer(true);
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        const cleared = streamer.clear();
        h.settle(); h.defer(false);
        await cleared; await flush();
        expect(h.readied.size).toBe(0);
        expect(h.loaded.size).toBe(0);
        expect(streamer.residencyOf('c_0_0')).toBe('unloaded');
    });

    it('unloads a resident cell without preparing it again during clear', async () => {
        const h = recordingHost();
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20, 400)]);
        await flush();
        expect(h.loaded.size).toBe(1);
        await streamer.clear(); await flush();
        expect(h.loaded.size).toBe(0);
        expect(h.readied.size).toBe(0);
        expect(streamer.status().prepareCount).toBe(1);
    });

    it('does not publish after demand disappears during the final readiness check', async () => {
        const claim: RenderReadiness = { applicable: true, stamp: { digestLo: 7, digestHi: 0, programEpoch: 3 } };
        const h = recordingHost();
        let checks = 0, finish!: (value: RenderReadiness) => void;
        h.host.readyRenderPrograms = () => ++checks === 1 ? Promise.resolve(claim)
            : new Promise(resolve => { finish = resolve; });
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(checks).toBe(2);
        streamer.update([]);
        finish(claim); await flush(); await flush();
        expect(h.calls.filter(call => call.startsWith('load:'))).toEqual([]);
        expect(h.readied.size).toBe(0);
        expect(streamer.residencyOf('c_0_0')).toBe('unloaded');
    });

    it('releases assets whose render-program readiness never became valid', async () => {
        const h = recordingHost(() => ({ applicable: true, stamp: null }));
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(streamer.residencyOf('c_0_0')).toBe('preparing');
        await streamer.clear(); await flush();
        expect(h.readied.size).toBe(0);
        expect(streamer.residencyOf('c_0_0')).toBe('unloaded');
    });

    it.each(['unclaimed', 'rejected'])('releases %s readiness when the last source leaves', async outcome => {
        const h = recordingHost(() => {
            if (outcome === 'rejected') throw new Error('renderer unavailable');
            return { applicable: true, stamp: null };
        });
        const streamer = new WorldStreamer(h.host);
        await streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(streamer.residencyOf('c_0_0')).toBe('preparing');
        expect(h.readied.size).toBe(1);
        streamer.update([]);
        await flush();
        expect(h.readied.size).toBe(0);
        expect(streamer.residencyOf('c_0_0')).toBe('unloaded');
        expect(h.calls.some(call => call.startsWith('load:'))).toBe(false);
    });

    it('unloads the previous manifest before registering a replacement', async () => {
        const h = recordingHost();
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        await streamer.loadManifest(manifest(cell(5, 0)));
        expect(h.loaded.size).toBe(0);
        expect(h.calls.indexOf('unload:c_0_0:false')).toBeLessThan(h.calls.indexOf('register:c_5_0'));
        expect(h.calls).toContain('unload:c_0_0:false');
    });

    it('keeps resident cells and registrations when a replacement manifest is invalid', async () => {
        const h = recordingHost();
        const streamer = new WorldStreamer(h.host);
        const original = manifest(cell(0, 0));
        await streamer.loadManifest(original);
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(streamer.residencyOf('c_0_0')).toBe('resident');
        const before = h.calls.slice();
        const next = cell(5, 0);
        for (const [bad, diagnostic] of [
            [{ ...manifest(next), cellSize: Infinity }, /cellSize/],
            [manifest({ ...next, x: Number.MAX_VALUE }), /grid coordinates/],
            [manifest({ ...next, minX: next.maxX + 1 }), /bounds/],
            [manifest(next, { ...next, path: 'duplicate.json' }), /c_5_0.*already used/],
            [{ ...manifest({ ...next, proxy: 'far.json' }, { ...cell(6, 0), name: 'c_5_0#far' }), farDistance: 500 },
                /c_5_0#far.*already used/],
        ] as const) {
            await expect(streamer.loadManifest(bad)).rejects.toThrow(diagnostic);
            expect(streamer.manifest).toBe(original);
            expect(streamer.residencyOf('c_0_0')).toBe('resident');
            expect(h.calls).toEqual(before);
        }
        await streamer.loadManifest(manifest(next));
        expect(streamer.manifest?.cells).toEqual([next]);
    });

    it('returns old preparation receipts before reusing a cell name', async () => {
        const h = recordingHost(); h.defer(true);
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        const replacement = streamer.loadManifest(manifest(cell(0, 0)));
        h.settle(); h.defer(false);
        await replacement; await flush();
        expect(h.readied.size).toBe(0);
        expect(h.calls).toContain('discard:c_0_0');
        expect(h.calls.indexOf('discard:c_0_0')).toBeLessThan(h.calls.lastIndexOf('register:c_0_0'));
    });

    it('waits for in-flight publication and its teardown before clear resolves', async () => {
        const h = recordingHost();
        let publish!: () => void;
        const load = h.host.loadAdditive;
        h.host.loadAdditive = name => new Promise(resolve => {
            publish = () => { void load(name).then(resolve); };
        });
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(streamer.residencyOf('c_0_0')).toBe('publishing');
        let cleared = false;
        const clearing = streamer.clear().then(() => { cleared = true; });
        streamer.update([source(50, 50, 10, 20)]);
        await flush(); expect(cleared).toBe(false);
        publish(); await clearing;
        expect(h.loaded.size).toBe(0);
        expect(h.readied.size).toBe(0);
        expect(streamer.status().loadCount).toBe(1);
        expect(streamer.status().unloadCount).toBe(1);
        streamer.update([source(50, 50, 10, 20)]);
        await flush(); publish(); await flush();
        expect(h.loaded.size).toBe(1);
    });

    it('adopts only the latest manifest requested while old work drains', async () => {
        const h = recordingHost(); h.defer(true);
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        const first = streamer.loadManifest(manifest(cell(3, 0)));
        const last = streamer.loadManifest(manifest(cell(5, 0)));
        h.settle(); h.defer(false);
        await Promise.all([first, last]);
        expect(h.calls).not.toContain('register:c_3_0');
        expect(streamer.manifest?.cells.map(c => c.name)).toEqual(['c_5_0']);
        expect(h.readied.size).toBe(0);
    });

    it('an explicit clear cancels a pending manifest adoption', async () => {
        const h = recordingHost(); h.defer(true);
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        const replacement = streamer.loadManifest(manifest(cell(5, 0)));
        const cleared = streamer.clear();
        h.settle(); h.defer(false);
        await Promise.all([replacement, cleared]);
        expect(h.calls).not.toContain('register:c_5_0');
        expect(h.loaded.size).toBe(0);
        expect(h.readied.size).toBe(0);
    });

    it('detaches a world and its far proxies after outstanding work, without bringing them back on the next update', async () => {
        const h = recordingHost();
        h.defer(true);
        const unregister = vi.fn();
        const streamer = new WorldStreamer({ ...h.host, unregister });
        const old = { ...manifest({ ...cell(0, 0), proxy: 'far.json' }), farDistance: 1000 };
        await streamer.loadManifest(old);
        streamer.update([source(50, 50, 10, 20)]);
        const replacement = streamer.loadManifest(manifest(cell(3, 0)));
        const detach = streamer.loadManifest(null);
        h.settle();
        h.defer(false);
        await Promise.all([replacement, detach]);
        expect(streamer.manifest).toBeNull();
        expect(unregister.mock.calls.map(([config]) => config.path)).toEqual([old.cells[0]!.path, 'far.json']);
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        expect(h.loaded.size).toBe(0);
        expect(h.readied.size).toBe(0);
        expect(h.calls).not.toContain('register:c_3_0');
    });

    it('reports a failed unload without spinning or adopting a replacement over live content', async () => {
        const h = recordingHost();
        const unload = h.host.unload;
        let attempts = 0;
        h.host.unload = () => { attempts++; throw new Error('teardown unavailable'); };
        const streamer = new WorldStreamer(h.host);
        streamer.loadManifest(manifest(cell(0, 0)));
        streamer.update([source(50, 50, 10, 20)]);
        await flush();
        await expect(streamer.loadManifest(manifest(cell(5, 0)))).rejects.toThrow('c_0_0');
        expect(attempts).toBe(1);
        expect(h.calls).not.toContain('register:c_5_0');
        expect(h.loaded.size).toBe(1);
        h.host.unload = unload;
        await streamer.clear();
        expect(h.loaded.size).toBe(0);
    });
});

describe('a handle that no longer names its entity', () => {
    it('does not reach the entity holding its slot', () => {
        // What residency makes ordinary: an event in flight carries a handle
        // whose index is live and whose generation is not, and anything keying by
        // index lands the blow on a stranger.
        const world = new World();
        const live = world.spawn();
        world.insert(live, Health, { current: 25, max: 25 });

        const stale = makeEntity(entityIndex(live), entityGeneration(live) + 1);
        expect(entityIndex(stale)).toBe(entityIndex(live));
        expect(stale).not.toBe(live);
        expect(world.valid(stale)).toBe(false);

        applyDamage(world, [{ target: stale, source: live, amount: 25, x: 0, y: 0, z: 0 }]);
        expect(world.get(live, Health).current).toBe(25);

        // …and the live handle still works, so the refusal above is about the
        // generation and not about damage being broken.
        applyDamage(world, [{ target: live, source: live, amount: 10, x: 0, y: 0, z: 0 }]);
        expect(world.get(live, Health).current).toBe(15);
    });
});
