// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import type { AddressableManifest } from '../src/asset/AddressableManifest';
import { EmbeddedBackend } from '../src/asset/Backend';
import { AssetScope, ownedAssetLease } from '../src/asset/AssetLease';
import { AssetPlugin, Assets, releaseRuntimeAssets } from '../src/asset/AssetPlugin';
import { Assets as AssetService } from '../src/asset/Assets';
import { MeshRenderer, Sprite } from '../src/ecs/component';
import { defineSystem, Schedule } from '../src/ecs/system';
import { worldCellDocumentPath } from '../src/residency/report';
import { createRuntimeSceneConfig, initRuntime, loadRuntimeScene } from '../src/runtime/runtimeLoader';
import type { SceneData } from '../src/scene/scene';
import { SceneLoadCancelled, SceneManager, type SceneConfig, type SceneManagerState } from '../src/scene/sceneManager';
import { sceneManagerPlugin } from '../src/scene/scenePlugin';
import { sceneOriginOf } from '../src/scene/sceneOrigins';
import type { Entity } from '../src/types';
import { switchTheme } from '../src/ui/behavior/theme-apply';
import { themeColors, LIGHT_TOKENS, DARK_TOKENS, setTheme } from '../src/ui/theme/tokens';
import { Text } from '../src/ui/core/text';
import { ThemeStyle } from '../src/ui/theme/theme-style';
import { reservePromise } from '../src/util/reservePromise';
import * as resourceManager from '../src/wasm/resourceManager';

const nextTurn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const empty: SceneData = { name: 'next', version: 4, entities: [] };

async function game(dimension: '2D' | '3D' = '2D') {
    const app = App.new();
    app.addPlugin(new AssetPlugin()); app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager), assets = app.getResource(Assets);
    const run = vi.fn(), cleanup = vi.fn(), release = vi.fn();
    let player!: Entity;
    scenes.register({
        name: 'home', cleanup, systems: [{ schedule: Schedule.Update, system: defineSystem([], run) }],
        setup(ctx) {
            player = ctx.spawn();
            if (dimension === '2D') app.world.insert(player, Sprite, {});
            else app.world.insert(player, MeshRenderer, {});
            const scope = new AssetScope();
            scope.add(ownedAssetLease('home', 1, 0, release));
            ctx.trackAssetScope(scope);
        },
    });
    const home = await scenes.load('home');
    const stillPlaying = async () => {
        expect(scenes.getActive()).toBe('home');
        expect(scenes.getScene('home')).toBe(home);
        expect(scenes.getSceneStatus('home')).toBe('running');
        expect(home.signal?.aborted).toBe(false);
        expect(app.world.valid(player)).toBe(true);
        expect(cleanup).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
        run.mockClear(); await app.tick(1 / 60); expect(run).toHaveBeenCalled();
    };
    return { app, scenes, assets, home, player, cleanup, release, stillPlaying };
}

async function drive<T>(scenes: SceneManagerState, result: Promise<T>): Promise<T> {
    let done = false;
    void result.then(() => { done = true; }, () => { done = true; });
    for (let i = 0; i < 100 && !done; i++) {
        scenes.updateTransition(0.1);
        await nextTurn();
    }
    return result;
}

describe.each(['2D', '3D'] as const)('%s scene switches', dimension => {
    it.each(['none', 'fade'] as const)('keeps the source live with %s through unknown names, broken files and unsupported formats', async transition => {
        const { app, scenes, assets, stillPlaying } = await game(dimension);
        const swap = () => drive(scenes, scenes.switchTo('next', { transition, duration: 0.2 }));
        try {
            await expect(swap()).rejects.toThrow('not registered'); await stillPlaying();
            const fetch = vi.spyOn(assets.backend, 'fetchText')
                .mockResolvedValueOnce('{').mockResolvedValueOnce(JSON.stringify({ ...empty, version: 999 }))
                .mockResolvedValueOnce(JSON.stringify(empty));
            scenes.register({ name: 'next', path: 'next.esscene' });
            await expect(swap()).rejects.toThrow(); await stillPlaying();
            await expect(swap()).rejects.toThrow(/newer/); await stillPlaying();
            await swap();
            expect(scenes.getActiveScenes()).toEqual(['next']);
            expect(fetch).toHaveBeenCalledTimes(3);
        } finally { app.quit(); }
    });
});

it('prepares raw scene assets before a same-name reload retires its live instance', async () => {
    const { app, scenes, assets, home, player, stillPlaying, cleanup, release } = await game();
    const fault = new Error('failed to read asset bytes');
    const gate = reservePromise<void>(), entered = reservePromise<void>();
    const preload = assets.preloadSceneAssets.bind(assets);
    const loadAssets = vi.spyOn(assets, 'preloadSceneAssets').mockRejectedValueOnce(fault).mockImplementationOnce(async (...args) => {
        entered.resolve(); await gate.promise; return preload(...args);
    });
    const setup = vi.fn(() => {
        expect(cleanup).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
        expect(app.world.valid(player)).toBe(false);
        expect(home.signal?.aborted).toBe(true);
    });
    scenes.register({ name: 'home', data: empty, setup });
    try {
        await expect(scenes.reload()).rejects.toBe(fault);
        expect(setup).not.toHaveBeenCalled(); await stillPlaying();
        const reload = scenes.reload(); await entered.promise;
        const join = scenes.loadAdditive('home'), snapshot = scenes.whenLoadsSettle();
        await stillPlaying(); expect(scenes.getLoading()).toEqual(['home']);
        gate.resolve(); await Promise.all([reload, join, snapshot]);
        expect(await join).toBe(scenes.getScene('home'));
        expect(scenes.getScene('home')).not.toBe(home);
        expect(loadAssets).toHaveBeenCalledTimes(2); expect(setup).toHaveBeenCalledOnce();
    } finally { gate.resolve(); app.quit(); }
});

describe.each(['authored', 'packaged', 'streamed'] as const)('%s destination validation', entry => {
    it.each(['duplicate-id', 'parent-cycle'] as const)('rejects %s before asset preload or scene handoff', async code => {
        const { app, scenes, assets, stillPlaying } = await game(entry === 'authored' ? '2D' : '3D');
        const preload = vi.spyOn(AssetService.prototype, 'preloadSceneAssets');
        const data: SceneData = { ...empty, entities: [
            { id: 1, name: 'One', parent: null, children: [], components: [] },
            { id: 2, name: 'Two', parent: null, children: [], components: [] },
        ] };
        if (code === 'duplicate-id') data.entities[1].id = 1;
        else {
            data.entities[0].parent = 2; data.entities[0].children = [2];
            data.entities[1].parent = 1; data.entities[1].children = [1];
        }
        const config: SceneConfig = entry === 'authored' ? { name: 'next', data } : createRuntimeSceneConfig('next', data, {
            app, module: null,
            source: { backend: assets.backend, decodePixels: async () => { throw new Error('unexpected image'); } },
        }, undefined, entry === 'streamed' ? {} : undefined);
        scenes.register(config);
        try {
            const incoming = entry === 'streamed' ? scenes.loadAdditive('next') : scenes.switchTo('next');
            config.rush?.();
            await expect(drive<unknown>(scenes, incoming)).rejects.toThrow(code);
            expect(preload).not.toHaveBeenCalled();
            expect(app.getResource(Assets)).toBe(assets);
            await stillPlaying();
            expect(scenes.getScene('next')).toBeNull();
        } finally { preload.mockRestore(); app.quit(); }
    });
});

it('cancels a blocked preparation on unload or re-registration and cannot publish its late result', async () => {
    const { app, scenes, stillPlaying } = await game();
    const pending = reservePromise<void>(), discard = vi.fn(), setup = vi.fn();
    try {
        for (const action of ['unload', 'replace']) {
            scenes.register({ name: 'next', prepare: () => pending.promise, discardPrepared: discard, setup });
            const first = expect(scenes.switchTo('next')).rejects.toBeInstanceOf(SceneLoadCancelled);
            const joined = expect(scenes.loadAdditive('next')).rejects.toBeInstanceOf(SceneLoadCancelled);
            const waiting = scenes.whenLoadsSettle();
            if (action === 'unload') await scenes.unload('next');
            else scenes.register({ name: 'next' });
            await Promise.all([first, joined, waiting]);
            await stillPlaying();
        }
        await scenes.switchTo('next');
        pending.resolve(); await nextTurn();
        expect(setup).not.toHaveBeenCalled(); expect(scenes.getActiveScenes()).toEqual(['next']);
    } finally { pending.resolve(); app.quit(); }
});

it('rejects an HTTP error even when its body is valid scene JSON', async () => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    scenes.register({ name: 'home' });
    scenes.register({ name: 'next', path: 'next.esscene' });
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(empty), { status: 404 }));
    try {
        const home = await scenes.load('home');
        await expect(scenes.switchTo('next')).rejects.toThrow(/next\.esscene.*404/);
        expect(scenes.getActive()).toBe('home');
        expect(scenes.getScene('home')).toBe(home);
    } finally { fetch.mockRestore(); app.quit(); }
});

it.each(['HTTP', 'Assets'] as const)('cancels an additive %s scene read before reusing its name', async source => {
    const app = App.new();
    if (source === 'Assets') app.addPlugin(new AssetPlugin());
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    const pending = reservePromise<string>();
    const fetch = source === 'HTTP'
        ? vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(await pending.promise))
        : vi.spyOn(app.getResource(Assets).backend, 'fetchText').mockReturnValue(pending.promise);
    const phase = vi.fn(), oldSetup = vi.fn(), newSetup = vi.fn(), settled = vi.fn();
    scenes.register({ name: 'next', path: 'old.esscene', onPhase: phase, setup: oldSetup });
    const original = scenes.loadAdditive('next').then(() => settled('loaded'), error => settled(error));
    try {
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
        await scenes.unload('next');
        await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(expect.any(SceneLoadCancelled)), { timeout: 300 });
        scenes.register({ name: 'next', data: empty, setup: newSetup });
        const replacement = await scenes.loadAdditive('next');
        pending.resolve(JSON.stringify(empty));
        await nextTurn();
        expect(phase).not.toHaveBeenCalled();
        expect(oldSetup).not.toHaveBeenCalled();
        expect(newSetup).toHaveBeenCalledOnce();
        expect(scenes.getScene('next')).toBe(replacement);
        expect(scenes.getLoadOrder()).toEqual(['next']);
    } finally {
        pending.resolve(JSON.stringify(empty));
        await original;
        fetch.mockRestore();
        app.quit();
    }
});

it.each([
    { shippedHash: undefined, activeHash: undefined, needsFetch: true },
    { shippedHash: 'old', activeHash: 'new', needsFetch: true },
    { shippedHash: 'same', activeHash: 'same', needsFetch: false },
])('loads the active packaged entry after a manifest swap ($shippedHash → $activeHash)', async ({ shippedHash, activeHash, needsFetch }) => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    const path = 'scenes/home.esscene';
    const shipped = { ...empty, name: 'home' };
    const updated: SceneData = { ...shipped, entities: [{ id: 1, name: 'Updated', parent: null, children: [], components: [] }] };
    const backend = new EmbeddedBackend({ [path]: JSON.stringify(updated) });
    const fetch = vi.spyOn(backend, 'fetchText');
    const manifest = (revision: string, contentHash?: string): AddressableManifest => ({
        version: '2.0', revision, groups: { main: { bundleMode: 'eager', labels: [], assets: {
            '00000000-0000-4000-8000-000000000001': { path, type: 'scene', size: 10, labels: [], contentHash },
        } } },
    });
    try {
        await initRuntime({
            app, module: null, firstScene: 'home', manifest: manifest('shipped', shippedHash),
            scenes: [{ name: 'home', path, data: shipped }, { name: 'lobby', data: { ...empty, name: 'lobby' } }],
            source: { backend, decodePixels: async () => { throw new Error('unexpected image'); } },
        });
        await drive(scenes, scenes.switchTo('lobby'));
        await drive(scenes, scenes.switchTo('home'));
        expect(scenes.getScene('home')?.entities.size).toBe(0);
        expect(fetch).not.toHaveBeenCalled();

        await drive(scenes, scenes.switchTo('lobby'));
        app.getResource(Assets).setManifest(manifest('active', activeHash));
        await drive(scenes, scenes.switchTo('home'));
        expect(scenes.getScene('home')?.entities.size).toBe(needsFetch ? 1 : 0);
        expect(fetch).toHaveBeenCalledTimes(needsFetch ? 1 : 0);
    } finally { app.quit(); }
});

it('keeps persistent IDs reserved when preparing a cell before its targets are available', async () => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    const path = 'assembly.esprefab';
    const backend = new EmbeddedBackend({ [path]: JSON.stringify({ rootEntityId: 'root', entities: [
        { prefabEntityId: 'root', name: 'Assembly', parent: null, children: ['child'], components: [] },
        { prefabEntityId: 'child', name: 'Child', parent: 'root', children: [], components: [] },
    ] }) });
    const block = { ...empty, name: 'block', entities: [
        { id: 1, prefab: path, parent: null, overrides: [], added: [], removed: [] },
    ] } as unknown as SceneData;
    try {
        await initRuntime({
            app, module: null, firstScene: 'home', scenes: [{ name: 'home', data: { ...empty, name: 'home' } }],
            worlds: [{ version: 1, scene: 'home', cellSize: 10, persistentRefs: [2], cells: [{
                name: 'block', path: 'block.json', x: 0, z: 0, minX: 0, minZ: 0, maxX: 10, maxZ: 10,
                entityCount: 1, rootCount: 1,
            }] }],
            cellDocuments: new Map([['block', block]]),
            source: { backend, decodePixels: async () => { throw new Error('unexpected image'); } },
        });
        const loading = scenes.loadAdditive('block');
        scenes.rush('block');
        const cell = await loading;
        expect([...cell.entities].map(entity => sceneOriginOf(app, entity))).toEqual([1, 3]);
    } finally { app.quit(); }
});

it('installs the streamed world belonging to the successful reload and retains its old cells on failure', async () => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    let revision = 1;
    let invalid = false;
    const scenes = app.getResource(SceneManager);
    try {
        await initRuntime({
            app, module: null, firstScene: 'home',
            scenes: ['home', 'lobby'].map(name => ({ name, data: { ...empty, name } })),
            source: { backend: new EmbeddedBackend({}), decodePixels: async () => { throw new Error('unexpected image'); } },
            prepareWorld: async (data, name) => {
                if (name !== 'home' || revision === 0) return null;
                return {
                    persistent: invalid ? { ...data, version: 999 } : data,
                    manifest: { version: 1, scene: name, cellSize: 10, persistentRefs: [], cells: [{
                        name: 'block', path: 'block-' + revision, x: 0, z: 0, minX: 0, minZ: 0, maxX: 10,
                        maxZ: 10, entityCount: 0, rootCount: 0,
                    }] },
                    documents: new Map(),
                };
            },
        });
        const first = scenes.getScene('home');
        expect(worldCellDocumentPath(app, 'block')).toBe('block-1');
        revision = 2; invalid = true;
        await expect(scenes.reload()).rejects.toThrow(/newer/);
        expect(scenes.getScene('home')).toBe(first);
        await scenes.load('lobby'); await scenes.load('home');
        expect(worldCellDocumentPath(app, 'block')).toBe('block-1');
        invalid = false;
        await scenes.reload();
        expect(scenes.getScene('home')).not.toBe(first);
        expect(worldCellDocumentPath(app, 'block')).toBe('block-2');
        revision = 0;
        await scenes.reload();
        expect(worldCellDocumentPath(app, 'block')).toBeUndefined();
    } finally { app.quit(); }
});

it('waits for a destination that is already loading additively and keeps the source on failure or cancellation', async () => {
    const { app, scenes, stillPlaying } = await game();
    try {
        for (const cancel of [false, true]) {
            const gate = reservePromise<void>(), fault = new Error('setup rejected'), started = reservePromise<void>();
            scenes.register({ name: 'next', setup: () => { started.resolve(); return gate.promise; } });
            const background = scenes.loadAdditive('next').catch(error => error);
            await started.promise;
            const changed = scenes.switchTo('next').catch(error => error);
            const settled = scenes.whenLoadsSettle();
            try {
                if (cancel) await scenes.unload('next'); else gate.reject(fault);
                await settled;
                if (cancel) expect(await changed).toBeInstanceOf(SceneLoadCancelled);
                else expect(await changed).toBe(fault);
                await stillPlaying();
            } finally { gate.resolve(); await background; }
        }
    } finally { app.quit(); }
});

it('discards a prepared destination when outgoing residency refuses the handoff and retries cleanly', async () => {
    const { app, scenes, stillPlaying } = await game();
    const fault = new Error('old world is pinned');
    const prepare = vi.fn(async () => {}), discard = vi.fn(), setup = vi.fn();
    scenes.register({ name: 'next', prepare, discardPrepared: discard, setup });
    scenes.setActiveSceneHandler(vi.fn().mockRejectedValueOnce(fault));
    try {
        await expect(scenes.switchTo('next')).rejects.toBe(fault);
        expect(discard).toHaveBeenCalledOnce(); expect(setup).not.toHaveBeenCalled();
        await stillPlaying(); await scenes.switchTo('next');
        expect(prepare).toHaveBeenCalledTimes(2); expect(setup).toHaveBeenCalledOnce();
        expect(scenes.getActive()).toBe('next');
    } finally { app.quit(); }
});

it('settles the switch when its source unloads while an independent additive load is still pending', async () => {
    const { app, scenes } = await game();
    const gate = reservePromise<void>(), started = reservePromise<void>();
    scenes.register({ name: 'next', setup: () => { started.resolve(); return gate.promise; } });
    const background = scenes.loadAdditive('next');
    try {
        await started.promise;
        const switching = expect(scenes.switchTo('next')).rejects.toBeInstanceOf(SceneLoadCancelled);
        await scenes.unload('home');
        await switching;
        gate.resolve(); await background;
        expect(scenes.getActive()).toBeNull();
        expect(scenes.getActiveScenes()).toEqual(['next']);
    } finally { gate.resolve(); await background; app.quit(); }
});

it('keeps a newly activated scene when an older switch finishes preparing', async () => {
    const { app, scenes, home } = await game();
    const ready = reservePromise<void>(), discard = vi.fn(), setup = vi.fn();
    scenes.register({ name: 'next', prepare: () => ready.promise, discardPrepared: discard, setup });
    scenes.register({ name: 'lobby' });
    try {
        const switching = expect(scenes.switchTo('next')).rejects.toBeInstanceOf(SceneLoadCancelled);
        await scenes.prepare('next');
        expect(scenes.discardPrepared('next')).toBe(0);
        expect(discard).not.toHaveBeenCalled();
        await scenes.load('lobby');
        ready.resolve(); await switching;
        expect(scenes.getActive()).toBe('lobby');
        expect(scenes.getScene('home')).toBe(home);
        expect(discard).toHaveBeenCalledOnce(); expect(setup).not.toHaveBeenCalled();
    } finally { ready.resolve(); app.quit(); }
});

it('releases incoming raw assets immediately when cancelled during staggered outgoing retirement', async () => {
    const app = App.new();
    app.addPlugin(new AssetPlugin()); app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager), assets = app.getResource(Assets);
    const retiring = reservePromise<void>(), finish = reservePromise<void>(), release = vi.fn();
    scenes.register({ name: 'home', retire: () => { retiring.resolve(); return finish.promise; } });
    scenes.register({ name: 'next', data: empty });
    try {
        await scenes.load('home');
        const content = await assets.preloadSceneAssets(empty);
        content.scope.add(ownedAssetLease('incoming', 1, 0, release));
        vi.spyOn(assets, 'preloadSceneAssets').mockResolvedValueOnce(content);
        const switching = expect(scenes.switchTo('next', { staggered: true })).rejects.toBeInstanceOf(SceneLoadCancelled);
        await retiring.promise;
        await scenes.unload('next'); await switching;
        expect(release).toHaveBeenCalledOnce();
        finish.resolve(); await scenes.whenLoadsSettle();
        expect(scenes.getScene('next')).toBeNull();
    } finally { finish.resolve(); app.quit(); }
});

it.each(['switch', 'additive'] as const)('retries a superseded scene read during %s loading', async mode => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    const path = 'next.esscene';
    const stale = reservePromise<string>(), current = reservePromise<string>();
    const staleRead = reservePromise<void>(), currentRead = reservePromise<void>();
    try {
        await initRuntime({
            app, module: null, firstScene: 'home',
            scenes: [{ name: 'home', data: { ...empty, name: 'home' } }, { name: 'next', path }],
            source: { backend: new EmbeddedBackend({}), decodePixels: async () => { throw new Error('unexpected image'); } },
        });
        const assets = app.getResource(Assets);
        const fetch = vi.spyOn(assets, 'fetchText')
            .mockImplementationOnce(() => { staleRead.resolve(); return stale.promise; })
            .mockImplementationOnce(() => { currentRead.resolve(); return current.promise; });
        const warming = mode === 'additive' ? scenes.prepare('next') : undefined;
        void warming?.catch(() => undefined);
        if (warming) await staleRead.promise;
        const entering = mode === 'switch' ? scenes.switchTo('next') : scenes.loadAdditive('next');
        void entering.catch(() => undefined);
        await staleRead.promise;
        await nextTurn();
        assets.setRemoteRoot('https://updates.example.invalid');
        stale.reject(new Error('old scene document unavailable'));

        await Promise.race([currentRead.promise, entering]);
        expect(scenes.getActive()).toBe('home');
        const updated: SceneData = { ...empty, entities: [{ id: 1, name: 'Updated', parent: null, children: [], components: [] }] };
        current.resolve(JSON.stringify(updated));
        await entering;
        await warming;
        expect(scenes.getScene('next')?.entities.size).toBe(1);
        expect(fetch.mock.calls).toEqual([[path], [path]]);
    } finally { stale.resolve(JSON.stringify(empty)); current.resolve(JSON.stringify(empty)); app.quit(); }
});

it('reprepares a packaged scene when its runtime asset service is rebuilt with the same settings', async () => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    const path = 'next.esscene';
    const sceneWithEntities: SceneData = { ...empty, entities: [{ id: 1, name: 'New source', parent: null, children: [], components: [] }] };
    const original = new EmbeddedBackend({ [path]: JSON.stringify(empty) });
    const replacement = new EmbeddedBackend({ [path]: JSON.stringify(sceneWithEntities) });
    const decodePixels = async () => { throw new Error('unexpected image'); };
    try {
        await initRuntime({
            app, module: null, firstScene: 'home', source: { backend: original, decodePixels },
            scenes: [{ name: 'home', data: { ...empty, name: 'home' } }, { name: 'next', path }],
        });
        const oldAssets = app.getResource(Assets);
        await scenes.prepare('next');
        releaseRuntimeAssets(app);
        await loadRuntimeScene({ app, module: null, source: { backend: replacement, decodePixels }, sceneData: empty });
        const newAssets = app.getResource(Assets);
        expect(newAssets).not.toBe(oldAssets);
        expect(newAssets.getManifest()).toBe(oldAssets.getManifest());
        expect(newAssets.remoteRoot).toBe(oldAssets.remoteRoot);
        const fetchReplacement = vi.spyOn(newAssets, 'fetchText');

        await scenes.switchTo('next');
        expect(scenes.getScene('next')?.entities.size).toBe(1);
        expect(fetchReplacement.mock.calls).toEqual([[path]]);
    } finally { app.quit(); }
});

it('opens a packaged scene after a stale preparation reports a cleanup failure', async () => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    const released = vi.fn();
    const brokenRelease = vi.fn(() => { throw new Error('old asset unloader failed'); });
    try {
        await initRuntime({
            app, module: null, firstScene: 'home',
            scenes: [{ name: 'home', data: { ...empty, name: 'home' } }, { name: 'next', data: empty }],
            source: { backend: new EmbeddedBackend({}), decodePixels: async () => { throw new Error('unexpected image'); } },
        });
        const assets = app.getResource(Assets);
        const loadAssets = assets.preloadSceneAssets.bind(assets);
        const preload = vi.spyOn(assets, 'preloadSceneAssets').mockImplementationOnce(async (...args) => {
            const stale = await loadAssets(...args);
            stale.scope.add(ownedAssetLease('healthy', 1, 0, released));
            stale.scope.add(ownedAssetLease('broken', 1, 0, brokenRelease));
            return stale;
        });
        await scenes.prepare('next');
        assets.setRemoteRoot('https://updates.example.invalid');

        await scenes.switchTo('next');
        expect(scenes.getActive()).toBe('next');
        expect(preload).toHaveBeenCalledTimes(2);
        expect(brokenRelease).toHaveBeenCalledOnce();
        expect(released).toHaveBeenCalledOnce();
    } finally { app.quit(); }
});

it('selects the project palette before plugins build and keeps an in-game choice across scenes', async () => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    try {
        const build = vi.fn((owner: App) => { expect(themeColors(owner.world)).toEqual(LIGHT_TOKENS.colors); });
        await initRuntime({
            app, module: null, firstScene: 'home', uiTheme: 'light', projectPlugin: { name: 'controls', build },
            scenes: ['home', 'next'].map(name => ({ name, data: { ...empty, name } })),
            source: { backend: new EmbeddedBackend({}), decodePixels: async () => { throw new Error('unexpected image'); } },
        });
        expect(build).toHaveBeenCalledOnce();
        const fresh = App.new();
        try { expect(themeColors(fresh.world)).toEqual(DARK_TOKENS.colors); }
        finally { fresh.quit(); }
        switchTheme(app.world, DARK_TOKENS);
        await app.getResource(SceneManager).switchTo('next');
        expect(themeColors(app.world)).toEqual(DARK_TOKENS.colors);
    } finally { app.quit(); setTheme(DARK_TOKENS); }
});

it.each(['setup', 'adopt', 'theme', 'texture metadata'] as const)('keeps the running UI palette when an incoming load fails at %s', async phase => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    switchTheme(app.world, DARK_TOKENS);
    scenes.register({ name: 'home' });
    const home = await scenes.load('home');
    const label = home.spawn();
    app.world.insert(label, Text, { ...Text._default, color: { ...DARK_TOKENS.colors.text, a: 0.5 } });
    app.world.insert(label, ThemeStyle, { text: 'text' });
    const error = new Error('incoming scene refused');
    let refuse = true;
    const direct = phase === 'theme' || phase === 'texture metadata';
    const data: SceneData = phase === 'texture metadata' ? { ...empty, textureMetadata: {} } : empty;
    const rm = phase === 'texture metadata' ? vi.spyOn(resourceManager, 'requireResourceManager').mockImplementation(() => {
        if (refuse) throw error;
        return {} as ReturnType<typeof resourceManager.requireResourceManager>;
    }) : undefined;
    const load = () => loadRuntimeScene({
        app, module: null, sceneData: data, sceneName: direct ? undefined : 'next', uiTheme: 'light',
        source: { backend: new EmbeddedBackend({}), decodePixels: async () => { throw new Error('unexpected image'); } },
        onPhase: name => {
            if (refuse && name === phase) throw error;
        },
    });
    scenes.register({ name: 'next', setup: async () => {
        await load();
        if (refuse) throw error;
    } });
    try {
        const open = () => direct ? load() : scenes.loadAdditive('next');
        await expect(open()).rejects.toBe(error);
        expect(scenes.getScene('home')).toBe(home);
        expect(themeColors(app.world)).toBe(DARK_TOKENS.colors);
        expect(app.world.get(label, Text).color).toEqual({ ...DARK_TOKENS.colors.text, a: 0.5 });
        refuse = false;
        await open();
        expect(themeColors(app.world)).toBe(LIGHT_TOKENS.colors);
        expect(app.world.get(label, Text).color).toEqual({ ...LIGHT_TOKENS.colors.text, a: 0.5 });
    } finally { rm?.mockRestore(); app.quit(); setTheme(DARK_TOKENS); }
});

it.each(['authored', 'packaged'])('applies the %s scene’s shared UI texture border only after handoff', async entry => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    const border = vi.fn();
    const rm = vi.spyOn(resourceManager, 'requireResourceManager').mockReturnValue({
        setTextureMetadata: border,
    } as unknown as ReturnType<typeof resourceManager.requireResourceManager>);
    const data: SceneData = { ...empty, textureMetadata: { shared: {
        version: '1.0', type: 'texture', sliceBorder: { left: 1, right: 2, top: 3, bottom: 4 },
    } } };
    try {
        await initRuntime({
            app, module: null, firstScene: '', scenes: entry === 'packaged' ? [{ name: 'next', data }] : [],
            source: { backend: new EmbeddedBackend({}), decodePixels: async () => { throw new Error('unexpected image'); } },
        });
        if (entry === 'authored') scenes.register({ name: 'next', data });
        const assets = app.getResource(Assets);
        const preload = assets.preloadSceneAssets.bind(assets);
        vi.spyOn(assets, 'preloadSceneAssets').mockImplementation(async (...args) => {
            const content = await preload(...args);
            content.textureHandles.set('shared', 7);
            return content;
        });
        scenes.register({ name: 'home' });
        await scenes.load('home');
        scenes.setActiveSceneHandler(vi.fn().mockRejectedValueOnce(new Error('old world still busy')));
        await expect(scenes.switchTo('next')).rejects.toThrow('old world still busy');
        expect(border).not.toHaveBeenCalled();
        await scenes.switchTo('next');
        expect(border).toHaveBeenCalledOnce();
        expect(border).toHaveBeenCalledWith(7, 1, 2, 3, 4);
    } finally { rm.mockRestore(); app.quit(); }
});

it('reports live packaged asset progress to callers joining a switch while the source is still running', async () => {
    const app = App.new();
    app.addPlugin(sceneManagerPlugin);
    const scenes = app.getResource(SceneManager);
    const started = reservePromise<void>(), finish = reservePromise<void>();
    try {
        await initRuntime({
            app, module: null, firstScene: '', scenes: [{ name: 'next', data: empty }],
            source: { backend: new EmbeddedBackend({}), decodePixels: async () => { throw new Error('unexpected image'); } },
        });
        scenes.register({ name: 'home' });
        const home = await scenes.load('home');
        const assets = app.getResource(Assets), preload = assets.preloadSceneAssets.bind(assets);
        vi.spyOn(assets, 'preloadSceneAssets').mockImplementationOnce(async (data, progress, options) => {
            const content = await preload(data, undefined, options);
            progress?.(1, 2); started.resolve(); await finish.promise;
            progress?.(2, 2); return content;
        });
        const switching = scenes.switchTo('next');
        await started.promise;
        const progress = vi.fn(), joined = scenes.loadAdditive('next', progress);
        try {
            expect(scenes.getScene('home')).toBe(home);
            expect(progress.mock.calls).toEqual([[1, 2]]);
        } finally { finish.resolve(); await Promise.all([switching, joined]); }
        expect(progress.mock.calls).toEqual([[1, 2], [2, 2]]);
    } finally { finish.resolve(); app.quit(); }
});
