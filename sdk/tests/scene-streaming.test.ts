// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, vi } from 'vitest';
import { App } from '../src/app/app';
import { RuntimeConfig } from '../src/defaults';
import { Disabled, Transform } from '../src/ecs/component';
import { defineSystem, Schedule } from '../src/ecs/system';
import {
    computeStreaming,
    SceneStreaming,
    SceneStreamingController,
    type StreamCell,
    type SceneStreamHost,
} from '../src/scene/sceneStreaming';
import { sceneManagerPlugin, sceneStreamingSystem } from '../src/scene/scenePlugin';
import { SceneManager, SceneManagerState } from '../src/scene/sceneManager';
import { reservePromise } from '../src/util/reservePromise';
import { setRenderOriginStep } from '../src/render/renderOrigin';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

function mockHost() {
    const loaded = new Set<string>();
    const sleeping = new Set<string>();
    const calls: string[] = [];
    const host: SceneStreamHost = {
        loadAdditive(n) { calls.push(`load:${n}`); loaded.add(n); sleeping.delete(n); return Promise.resolve({}); },
        unload(n) { calls.push(`unload:${n}`); loaded.delete(n); return Promise.resolve(); },
        sleep(n) { calls.push(`sleep:${n}`); sleeping.add(n); },
        wake(n) { calls.push(`wake:${n}`); sleeping.delete(n); },
        isLoaded: (n) => loaded.has(n),
        isSleeping: (n) => sleeping.has(n),
    };
    return { host, loaded, sleeping, calls };
}

const cells = (...cs: StreamCell[]) => cs;

describe('computeStreaming', () => {
    const a: StreamCell = { scene: 'a', x: 0, y: 0, radius: 0 };

    it('activates a cell whose edge is within loadRadius', () => {
        const d = computeStreaming(cells(a), 5, 0, 10, 20, new Set());
        expect(d.toActivate).toEqual(['a']);
        expect(d.toDeactivate).toEqual([]);
    });

    it('does not activate a cell beyond loadRadius', () => {
        expect(computeStreaming(cells(a), 50, 0, 10, 20, new Set()).toActivate).toEqual([]);
    });

    it('measures distance to the cell edge (radius)', () => {
        const big: StreamCell = { scene: 'big', x: 0, y: 0, radius: 40 };
        // center is 45 away, but the edge is only 5 away → within loadRadius 10.
        expect(computeStreaming(cells(big), 45, 0, 10, 20, new Set()).toActivate).toEqual(['big']);
    });

    it('keeps an active cell inside the hysteresis band (load < edge ≤ unload)', () => {
        // edge 15 is past loadRadius 10 but within unloadRadius 20 → no change.
        const d = computeStreaming(cells(a), 15, 0, 10, 20, new Set(['a']));
        expect(d.toActivate).toEqual([]);
        expect(d.toDeactivate).toEqual([]);
    });

    it('deactivates an active cell past unloadRadius', () => {
        expect(computeStreaming(cells(a), 25, 0, 10, 20, new Set(['a'])).toDeactivate).toEqual(['a']);
    });

    it('separates cells stacked in depth, which is what a tower is', () => {
        const ground: StreamCell = { scene: 'ground', x: 0, y: 0, z: 0, radius: 0 };
        const upstairs: StreamCell = { scene: 'upstairs', x: 0, y: 0, z: 300, radius: 0 };
        // Standing on the ground floor: same x/y as both, so measuring in two axes
        // would bring the floor above in with it.
        const d = computeStreaming(cells(ground, upstairs), 0, 0, 10, 20, new Set(), 0);
        expect(d.toActivate).toEqual(['ground']);

        // Climb, and they swap — neither is a fixed answer.
        expect(computeStreaming(cells(ground, upstairs), 0, 0, 10, 20, new Set(), 300).toActivate)
            .toEqual(['upstairs']);
    });

    it('reads an absent z as the plane a flat game is on', () => {
        // `a` declares no z at all, and a flat focus declares none either: the
        // depth term has to vanish rather than read as a distance.
        expect(computeStreaming(cells(a), 5, 0, 10, 20, new Set()).toActivate).toEqual(['a']);
        expect(computeStreaming(cells(a), 5, 0, 10, 20, new Set(), 300).toActivate).toEqual([]);
    });

    it('matches spherical edge distances at thresholds and for distant cells', () => {
        const samples: StreamCell[] = [
            { scene: 'origin', x: 0, y: 0, radius: 30 },
            { scene: 'axis', x: 25, y: 0, radius: 5 },
            { scene: 'diagonal', x: 12, y: 16, radius: 0 },
            { scene: 'depth-a', x: 0, y: 0, z: 25, radius: 5 },
            { scene: 'depth-b', x: 0, y: 0, z: 25.000001, radius: 5 },
            { scene: 'distant', x: 1e200, y: -1e200, radius: 5 },
            { scene: 'infinite', x: Infinity, y: 0, radius: 0 },
            { scene: 'unset', x: 55, y: NaN, radius: 0 },
        ];
        for (const [load, unload] of [[0, 0], [10, 20], [20, 20], [20.000001, 25], [1e200, Infinity]]) {
            for (const [x, y, z] of [[0, 0, 0], [13, 2, -4], [0, 0, 20]]) {
                for (const active of [new Set<string>(), new Set(samples.map(cell => cell.scene))]) {
                    const edge = (cell: StreamCell) => Math.max(0, Math.hypot(x - cell.x, y - cell.y, z - (cell.z ?? 0)) - cell.radius);
                    expect(computeStreaming(samples.values(), x, y, load, unload, active, z)).toEqual({
                        toActivate: samples.filter(cell => !active.has(cell.scene) && edge(cell) <= load).map(cell => cell.scene),
                        toDeactivate: samples.filter(cell => active.has(cell.scene) && edge(cell) > unload).map(cell => cell.scene),
                    });
                }
            }
        }
    });
});

describe('sceneStreamingSystem', () => {
    it.skipIf(!HAS_WASM)('selects the scene at a distant parented focus', async () => {
        const core = await loadWasmModule(), app = App.new();
        app.connectCpp(new core.Registry(), core, { ownedRegistry: true });
        const far = 2 ** 28;
        try {
            setRenderOriginStep(16);
            app.addPlugin(sceneManagerPlugin);
            const { host, calls } = mockHost();
            const streaming = new SceneStreamingController(host, { loadRadius: 2, unloadRadius: 3 });
            app.insertResource(SceneStreaming, streaming);
            streaming.register({ scene: 'west', x: far, y: 0, radius: 0 });
            streaming.register({ scene: 'east', x: far + 10, y: 0, radius: 0 });
            const { world } = app;
            const rig = world.spawn(), focus = world.spawn();
            world.insert(rig, Transform, { position: { x: far, y: 0, z: 0 } });
            world.insert(focus, Transform, { position: { x: 10, y: 0, z: 0 } });
            world.setParent(focus, rig);
            streaming.setFocusEntity(focus);
            await app.tick(1 / 60);
            expect(calls).toEqual(['load:east']);
        } finally {
            setRenderOriginStep(0);
            app.quit();
        }
    });

    it('follows the focus entity in all three axes', () => {
        const seen: number[][] = [];
        const streaming = {
            getFocusEntity: () => 7 as never,
            setFocus: (x: number, y: number, z?: number) => { seen.push([x, y, z ?? 0]); },
            update: () => {},
        };
        const world = {
            valid: () => true,
            has: () => true,
            ensureTransformsComposed: () => {},
            get: () => ({ position: { x: 0, y: 0, z: 0 }, worldPosition: { x: 1, y: 2, z: 3 } }),
        };
        (sceneStreamingSystem as { _fn: (...a: unknown[]) => void })._fn(streaming, world);
        // z is the one a flat reader drops, and dropping it puts every floor of a
        // tower at the focus — so the whole position has to arrive, not two of it.
        expect(seen).toEqual([[1, 2, 3]]);
    });

    it.skipIf(!HAS_WASM).each([
        ['2D', { x: 200, y: -100, z: 0 }],
        ['3D', { x: 0, y: 0, z: 300 }],
    ] as const)('streams the %s cell under a parented focus after movement that frame', async (_mode, destination) => {
        const core = await loadWasmModule();
        const app = App.new();
        app.connectCpp(new core.Registry(), core, { ownedRegistry: true });
        try {
            app.addPlugin(sceneManagerPlugin);
            const { host, calls } = mockHost();
            const streaming = new SceneStreamingController(host, { loadRadius: 8, unloadRadius: 12 });
            app.insertResource(SceneStreaming, streaming);
            streaming.register({ scene: 'origin', x: 0, y: 0, radius: 0 });
            streaming.register({ scene: 'destination', ...destination, radius: 0 });
            const { world } = app;
            const parent = world.spawn(), focus = world.spawn();
            world.insert(parent, Transform);
            world.insert(focus, Transform, { position: { x: 2, y: 0, z: 0 } });
            world.setParent(focus, parent);
            streaming.setFocusEntity(focus);
            app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
                world.update(parent, Transform, t => { t.position = { ...destination }; });
            }));

            await app.tick(1 / 60);

            expect(streaming.getActive()).toEqual(['destination']);
            expect(calls).toEqual(['load:destination']);
        } finally {
            app.quit();
        }
    });

    it.skipIf(!HAS_WASM)('does not follow reused handles after the registry changes before the first sample', async () => {
        const core = await loadWasmModule();
        const app = App.new(), first = new core.Registry(), next = new core.Registry();
        app.connectCpp(first, core);
        try {
            app.addPlugin(sceneManagerPlugin);
            const streaming = app.getResource(SceneStreaming);
            const scenes = app.getResource(SceneManager);
            streaming.configure({ loadRadius: 8, unloadRadius: 12 });
            const destination = { x: 0, y: 0, z: 100 };
            streaming.register({ scene: 'origin', x: 0, y: 0, radius: 0 });
            streaming.register({ scene: 'destination', ...destination, radius: 0 });
            scenes.register({ name: 'origin' });
            scenes.register({ name: 'destination' });

            const { world } = app;
            const old = world.spawn();
            world.insert(old, Transform);
            streaming.setFocusEntity(old);
            app.connectCpp(next, core);
            const replacement = world.spawn();
            expect(replacement).toBe(old);
            world.insert(replacement, Transform, { position: destination });

            await app.tick(1 / 60);
            expect(streaming.getActive()).toEqual(['origin']);
            expect(streaming.getFocusEntity()).toBeNull();
            await vi.waitFor(() => expect(scenes.getSceneStatus('origin')).toBe('running'));
            expect(scenes.isLoaded('destination')).toBe(false);

            streaming.setFocusEntity(replacement);
            await app.tick(1 / 60);
            expect(streaming.getActive()).toEqual(['destination']);
            expect(streaming.getFocusEntity()).toBe(replacement);
            await vi.waitFor(() => {
                expect(scenes.getSceneStatus('destination')).toBe('running');
                expect(scenes.isLoaded('origin')).toBe(false);
            });
        } finally {
            app.quit({ keepRenderer: true });
            first.delete();
            next.delete();
        }
    });
});

describe('SceneStreamingController', () => {
    const near: StreamCell = { scene: 'near', x: 0, y: 0, radius: 0 };

    it.skipIf(!HAS_WASM).each(['resident', 'pending'] as const)('restores %s cell demand after a registry replacement within the hysteresis band', async initial => {
        const core = await loadWasmModule();
        const app = App.new(), first = new core.Registry(), next = new core.Registry();
        const scenes = new SceneManagerState(app);
        app.connectCpp(first, core);
        const stream = new SceneStreamingController(scenes, { loadRadius: 10, unloadRadius: 20 }, app.world);
        const oldSetup = reservePromise<void>();
        const nextSetup = reservePromise<void>();
        const setup = vi.fn<() => void | Promise<void>>(() => {});
        if (initial === 'pending') setup.mockImplementationOnce(() => oldSetup.promise)
            .mockImplementationOnce(() => nextSetup.promise);
        const unload = vi.spyOn(scenes, 'unload');
        stream.register(near);
        scenes.register({ name: near.scene, setup });
        try {
            stream.update();
            await vi.waitFor(() => expect(setup).toHaveBeenCalledOnce());
            if (initial === 'resident') await vi.waitFor(() => expect(scenes.getSceneStatus(near.scene)).toBe('running'));
            const previous = scenes.getScene(near.scene);
            stream.setFocus(15, 0);
            app.connectCpp(next, core);
            stream.update();
            expect(stream.getActive()).toEqual([near.scene]);
            await vi.waitFor(() => expect(setup).toHaveBeenCalledTimes(2));
            if (initial === 'pending') {
                oldSetup.resolve();
                await flush();
                stream.setFocus(30, 0); stream.update();
                expect(unload).not.toHaveBeenCalled();
                stream.setFocus(0, 0); stream.update();
                nextSetup.resolve();
            }
            await vi.waitFor(() => expect(scenes.getSceneStatus(near.scene)).toBe('running'));
            expect(scenes.getScene(near.scene)).not.toBe(previous);
            stream.update();
            expect(setup).toHaveBeenCalledTimes(2);
        } finally {
            oldSetup.resolve();
            nextSetup.resolve();
            await scenes.unload(near.scene);
            app.quit({ keepRenderer: true });
            first.delete(); next.delete();
        }
    });

    it('loads a cell when the focus comes within range', async () => {
        const { host, calls, loaded } = mockHost();
        const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20 });
        c.register(near);
        c.setFocus(100, 0);
        c.update();
        expect(calls).toEqual([]); // out of range
        c.setFocus(5, 0);
        c.update();
        await flush();
        expect(calls).toEqual(['load:near']);
        expect(loaded.has('near')).toBe(true);
        expect(c.getActive()).toEqual(['near']);
    });

    it('carries the focus depth into the decision', async () => {
        const { host, calls } = mockHost();
        const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20 });
        c.register(near);
        // Directly above the cell: in range by x/y alone, out of range in space.
        c.setFocus(0, 0, 300);
        c.update(); await flush();
        expect(calls).toEqual([]);
        c.setFocus(0, 0, 5);
        c.update(); await flush();
        expect(calls).toEqual(['load:near']);
    });

    it('unloads a cell when the focus leaves (past unloadRadius)', async () => {
        const { host, calls, loaded } = mockHost();
        const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20 });
        c.register(near);
        c.setFocus(5, 0); c.update(); await flush();
        c.setFocus(15, 0); c.update(); await flush(); // in the band → stays
        expect(loaded.has('near')).toBe(true);
        c.setFocus(25, 0); c.update(); await flush(); // past unload → drop
        expect(calls).toEqual(['load:near', 'unload:near']);
        expect(loaded.has('near')).toBe(false);
        expect(c.getActive()).toEqual([]);
    });

    it('sleep policy sleeps/wakes instead of unload/load', async () => {
        const { host, calls } = mockHost();
        const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20, policy: 'sleep' });
        c.register(near);
        c.setFocus(5, 0); c.update(); await flush();   // load
        c.setFocus(25, 0); c.update(); await flush();  // sleep
        c.setFocus(5, 0); c.update(); await flush();   // wake
        expect(calls).toEqual(['load:near', 'sleep:near', 'wake:near']);
    });

    it.skipIf(!HAS_WASM)('wakes re-entered cells and unloads out-of-range sleeping cells after a policy change', async () => {
        const core = await loadWasmModule();
        const app = App.new();
        app.connectCpp(new core.Registry(), core, { ownedRegistry: true });
        const scenes = new SceneManagerState(app);
        const c = new SceneStreamingController(scenes, { loadRadius: 10, unloadRadius: 20, policy: 'sleep' });
        const far = { scene: 'far', x: 100, y: 0, z: 100, radius: 0 };
        const park = { scene: 'park', x: -100, y: 0, radius: 0 };
        for (const [id, cell] of [near, far, park].entries()) {
            c.register(cell);
            scenes.register({ name: cell.scene, data: { version: 4, name: cell.scene, entities: [
                { id: id + 1, name: cell.scene, parent: null, children: [], components: [] },
            ] } });
        }
        try {
            c.update();
            await vi.waitFor(() => expect(scenes.getScene('near')?.entities.size).toBe(1));
            const entity = [...scenes.getScene('near')!.entities][0]!;
            c.setFocus(far.x, far.y, far.z); c.update();
            await vi.waitFor(() => expect(scenes.getScene('far')?.entities.size).toBe(1));
            c.setFocus(park.x, park.y); c.update();
            await vi.waitFor(() => expect(scenes.getScene('park')?.entities.size).toBe(1));
            expect(scenes.isSleeping('near')).toBe(true);
            expect(scenes.isSleeping('far')).toBe(true);
            expect(app.world.has(entity, Disabled)).toBe(true);

            c.configure({ loadRadius: 10, unloadRadius: 20, policy: 'unload' });
            c.setFocus(0, 0); c.update();
            await vi.waitFor(() => {
                expect(scenes.isSleeping('near')).toBe(false);
                expect(app.world.has(entity, Disabled)).toBe(false);
                expect(scenes.isLoaded('far')).toBe(false);
                expect(scenes.isLoaded('park')).toBe(false);
            });
            expect(c.getActive()).toEqual(['near']);
            expect([...scenes.getScene('near')!.entities]).toEqual([entity]);
        } finally {
            for (const { scene } of [near, far, park]) await scenes.unload(scene);
            app.quit({ keepRenderer: true });
        }
    });

    it('does not re-issue a load while one is in flight', async () => {
        const { host, calls } = mockHost();
        const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20 });
        c.register(near);
        c.setFocus(5, 0);
        c.update();
        c.update(); // same tick range, still active → no second load
        await flush();
        expect(calls).toEqual(['load:near']);
    });

    it('applies the new policy to a pending load that finishes out of range', async () => {
        const { host, calls, loaded } = mockHost();
        let finish!: () => void;
        const load = vi.spyOn(host, 'loadAdditive').mockImplementationOnce(name => new Promise<void>(resolve => {
            finish = () => { loaded.add(name); resolve(); };
        }));
        const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20, policy: 'sleep' });
        c.register(near);
        c.update();
        c.setFocus(100, 0);
        c.configure({ loadRadius: 10, unloadRadius: 20, policy: 'unload' });
        c.update();
        expect(calls).toEqual([]);
        finish();
        await flush();
        expect(load).toHaveBeenCalledOnce();
        expect(calls).toEqual(['unload:near']);
        expect(loaded.has('near')).toBe(false);
        expect(c.getActive()).toEqual([]);
    });

    it.each(['load', 'unload'] as const)('retries a failed %s once the cooldown passes if demand is unchanged', async action => {
        const { host, calls, loaded } = mockHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
        try {
            const key = action === 'load' ? 'loadAdditive' : 'unload';
            const operation = vi.spyOn(host, key);
            const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20 });
            c.register(near);
            if (action === 'unload') {
                c.update();
                await flush();
                c.setFocus(50, 0);
            }
            operation.mockRejectedValueOnce(new Error('temporary failure'));
            c.update();
            await flush();
            c.update();
            expect(operation).toHaveBeenCalledTimes(1);
            expect(loaded.has('near')).toBe(action === 'unload');

            // A failed load must retain hysteresis when focus moves into the band.
            if (action === 'load') c.setFocus(15, 0);
            clock.mockReturnValue(Math.max(1000, RuntimeConfig.assetFailureCooldown));
            c.update();
            c.update();
            await flush();
            expect(operation).toHaveBeenCalledTimes(2);
            expect(calls.at(-1)).toBe(`${action}:near`);
            expect(loaded.has('near')).toBe(action === 'load');
        } finally {
            clock.mockRestore();
        }
    });

    it('does not retry a failed load after the focus moves away', async () => {
        const { host, loaded } = mockHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
        try {
            const load = vi.spyOn(host, 'loadAdditive').mockRejectedValueOnce(new Error('temporary failure'));
            const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20 });
            c.register(near);
            c.update();
            await flush();
            c.setFocus(50, 0);
            clock.mockReturnValue(Math.max(1000, RuntimeConfig.assetFailureCooldown));
            c.update();
            expect(load).toHaveBeenCalledTimes(1);
            expect(c.getActive()).toEqual([]);
            expect(loaded.has('near')).toBe(false);
        } finally {
            clock.mockRestore();
        }
    });

    it('keeps an outstanding operation serialized when a cell is cleared and registered again', async () => {
        const { host, loaded } = mockHost();
        let finish!: () => void;
        const load = vi.spyOn(host, 'loadAdditive').mockImplementationOnce(name => new Promise<void>(resolve => {
            finish = () => { loaded.add(name); resolve(); };
        }));
        const c = new SceneStreamingController(host, { loadRadius: 10, unloadRadius: 20 });
        c.register(near);
        c.update();
        c.clear();
        c.register(near);
        c.update();
        expect(load).toHaveBeenCalledTimes(1);
        finish();
        await flush();
        expect(loaded.has('near')).toBe(true);
        expect(c.getActive()).toEqual(['near']);
    });

    it('clamps unloadRadius up to loadRadius', () => {
        const { host } = mockHost();
        const c = new SceneStreamingController(host, { loadRadius: 30, unloadRadius: 10 });
        c.register(near);
        c.setFocus(20, 0); // within load(30)
        c.update();
        // unload clamped to 30, so at edge 20 (≤30) it must NOT immediately deactivate.
        expect(c.getActive()).toEqual(['near']);
    });
});
