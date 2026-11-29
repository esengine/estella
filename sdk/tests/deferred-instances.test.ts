// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { AssetScope } from '../src/asset/AssetLease';
import { EmbeddedBackend } from '../src/asset/Backend';
import { Assets as AssetsResource } from '../src/asset/AssetPlugin';
import { World } from '../src/ecs/world';
import { Children, Name, defineComponent } from '../src/ecs/component';
import type { ChildrenData, NameData } from '../src/ecs/component';
import { instantiatePrefab, type PrefabData, type PrefabOverride } from '../src/prefab';
import { cutToRoot, isDeferredInstance, rootOnly } from '../src/prefab/deferred';
import { expandScenePrefabs, loadOwnedSceneWithAssets, loadSceneWithAssets, type SceneData } from '../src/scene/scene';
import { SceneManagerState } from '../src/scene/sceneManager';
import { deferredEntities, deferredRecord } from '../src/scene/deferredInstances';
import { UIPages } from '../src/ui/pages/ui-pages';
import { loadRuntimeScene } from '../src/runtime/runtimeLoader';
import { UIWorldAnchor } from '../src/ui/core/world-anchor';
import { UITabView } from '../src/ui/behavior/tab-view';
import type { Assets } from '../src/asset/Assets';
import type { Entity } from '../src/types';
import { reservePromise } from '../src/util/reservePromise';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';
import type { CppRegistry, ESEngineModule } from '../src/wasm';

type Meta = Record<string, unknown>;
const ent = (id: string, name: string, parent: string | null, children: string[], metadata?: Meta) =>
    ({ prefabEntityId: id, name, parent, children, visible: true, components: [{ type: 'Transform', data: {} }], ...(metadata ? { metadata } : {}) });
const prefab = (name: string, kids: string[], rootMeta?: Meta): PrefabData => ({
    version: '2', name, rootEntityId: 'root',
    entities: [ent('root', name, null, kids.map((k) => 'e-' + k), rootMeta), ...kids.map((k) => ent('e-' + k, k, 'root', []))],
});
const mark = (id = 'root', value = true): PrefabOverride => ({ prefabEntityId: id, type: 'metadata_set', metadataKey: 'deferred', value });
const entry = (id: number, ref: string, overrides: PrefabOverride[] = []) => ({ id, parent: 1, prefab: ref, overrides, added: [], removed: [] });
const sceneOf = (...entries: unknown[]): SceneData => ({
    version: 4, name: 's',
    entities: [{ id: 1, name: 'canvas', parent: null, children: [], components: [{ type: 'Transform', data: {} }], visible: true }, ...entries] as never,
});
const loader = (prefabs: Record<string, PrefabData>) => async (ref: string) => prefabs[ref] ?? null;

describe('virtual prefab instances: the marks', () => {
    it('reads the mark from the prefab root and lets an override on the instance change it', () => {
        const plain = prefab('p', ['a']), marked = prefab('p', ['a'], { deferred: true });
        expect(isDeferredInstance(plain, [])).toBe(false);
        expect(isDeferredInstance(plain, [mark()])).toBe(true);
        expect(isDeferredInstance(marked, [])).toBe(true);
        expect(isDeferredInstance(marked, [mark('root', false)])).toBe(false);
        expect(isDeferredInstance(marked, [{ prefabEntityId: 'root', type: 'metadata_removed', metadataKey: 'deferred' }])).toBe(false);
        expect(isDeferredInstance(plain, [mark('e-a')])).toBe(false);                    // only the root's mark counts
    });
    it('cuts a prefab to its root, and cannot cut a variant', () => {
        const cut = rootOnly(prefab('p', ['a', 'b']))!;
        expect(cut.entities.map((e) => e.prefabEntityId)).toEqual(['root']); expect(cut.entities[0]!.children).toEqual([]);
        expect(rootOnly({ ...prefab('v', ['a']), basePrefab: 'base' } as PrefabData)).toBeNull();
        expect(cutToRoot([{ id: 7, prefabEntityId: 'root', name: 'r', parent: null, children: [8], components: [], visible: true }, { id: 8, prefabEntityId: 'x', name: 'x', parent: 7, children: [], components: [], visible: true }], 7).map((e) => e.id)).toEqual([7]);
    });
});

describe('virtual prefab instances: loading a scene', () => {
    it.skipIf(!HAS_WASM)('binds external scene targets when a runtime scene publishes a deferred page', async () => {
        const engine = await loadWasmModule();
        const app = App.new(), w = app.world;
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        const external = w.spawn();
        const ref = 'page.esprefab';
        const page = prefab('page', ['button'], { deferred: true });
        const Anchor = defineComponent('DeferredRuntimeAnchor', { target: 0 }, { entityFields: ['target'] });
        page.entities[1].components.push({ type: 'DeferredRuntimeAnchor', data: {} });
        const scene = sceneOf(entry(9, ref, [{ prefabEntityId: 'e-button', type: 'property',
            componentType: 'DeferredRuntimeAnchor', propertyName: 'target', value: 20 }]));
        const backend = new EmbeddedBackend({ [ref]: JSON.stringify(page) });
        try {
            await loadRuntimeScene({ app, module: null, sceneData: scene, externalEntities: new Map([[20, external]]),
                source: { backend, decodePixels: async () => { throw new Error('unexpected image'); } } });
            const pages = new UIPages(w, app.getResource(AssetsResource));
            expect(pages.registerDeferredAll(undefined, 'destroy')).toEqual(['page']);
            const opened = await pages.open('page');
            expect(w.get(opened.find('button')!, Anchor).target).toBe(external);
            pages.close('page');
            w.despawn(external);
            const reopened = await pages.open('page');
            expect(w.get(reopened.find('button')!, Anchor).target).toBe(0);
        } finally { app.quit(); }
    });

    it.each(['scene instance', 'nested slot'] as const)('rejects invalid child records even when deferred through a %s', async mount => {
        const page = prefab('page', ['button'], { deferred: true });
        const outer = prefab('outer', []);
        outer.entities[0].children.push('slot');
        outer.entities.push({ ...ent('slot', 'slot', 'root', []), nestedPrefab: { prefabPath: 'page', overrides: [] } });
        const read = loader({ page, outer });
        const scene = sceneOf(entry(2, mount === 'nested slot' ? 'outer' : 'page'));
        page.entities.push({ ...page.entities[1] });
        for (const expandVirtual of [true, false]) {
            await expect(expandScenePrefabs(scene, read, { expandVirtual }))
                .rejects.toThrow('Prefab "page" entity id "e-button" appears more than once');
        }

        page.entities.pop();
        page.entities[1].children.push('missing');
        for (const expandVirtual of [true, false]) {
            await expect(expandScenePrefabs(scene, read, { expandVirtual }))
                .rejects.toThrow('lists child "missing" which does not exist');
        }

        page.entities[1].children.length = 0;
        const repaired = await expandScenePrefabs(scene, read, { expandVirtual: false });
        expect(repaired.deferredInstances).toHaveLength(1);
        expect(repaired.entities.some(entity => entity.name === 'button')).toBe(false);
    });

    it.each(['scene instance', 'nested slot'] as const)('rejects prefab source cycles before cutting a deferred %s to its root', async mount => {
        const page = prefab('page', [], { deferred: true });
        page.entities.push(ent('a', 'a', 'b', ['b']), ent('b', 'b', 'a', ['a']));
        const outer = prefab('outer', ['slot']);
        outer.entities[1].nestedPrefab = { prefabPath: 'page', overrides: [] };
        const scene = sceneOf(entry(2, mount === 'nested slot' ? 'outer' : 'page'));
        for (const expandVirtual of [false, true]) {
            await expect(expandScenePrefabs(scene, loader({ page, outer }), { expandVirtual }))
                .rejects.toThrow(/Prefab "page" parent cycle.*a → b → a/);
        }
    });

    it('expands an unmarked instance whole and a marked one to its root, with a record of what it would be made from', async () => {
        const prefabs = { home: prefab('home', ['a', 'b', 'c']), shop: prefab('shop', ['x', 'y']) };
        const scene = sceneOf(entry(2, 'home'), entry(3, 'shop', [mark()]));
        const out = await expandScenePrefabs(scene, loader(prefabs));
        const names = out.entities.map((e) => e.name);
        expect(names).toEqual(expect.arrayContaining(['home', 'a', 'b', 'c', 'shop']));
        expect(names).not.toContain('x'); expect(names).not.toContain('y');
        expect(out.entities.find((e) => e.id === 3)!.children).toEqual([]);
        expect(out.deferredInstances).toEqual([{ id: 3, prefab: 'shop', overrides: [mark()] }]);
    });
    it('a prefab marked on its root is virtual wherever it is used, and an override can switch it off for one instance', async () => {
        const prefabs = { page: prefab('page', ['a'], { deferred: true }) };
        const out = await expandScenePrefabs(sceneOf(
            entry(2, 'page', [{ prefabEntityId: 'root', type: 'name', value: 'custom page' }]),
            entry(3, 'page', [mark('root', false)]), entry(4, 'page'),
        ), loader(prefabs));
        expect(out.deferredInstances!.map((r) => r.id)).toEqual([2, 4]);
        expect(out.entities.filter(e => e.id === 2 || e.id === 4).map(e => e.name)).toEqual(['custom page', 'page']);
        expect(out.entities.filter((e) => e.name === 'a')).toHaveLength(1);
    });
    it('uses inherited deferral and lets later variant and instance overrides replace it', async () => {
        const base = prefab('base', ['child'], { deferred: true });
        const middle: PrefabData = { ...base, name: 'middle', entities: [], basePrefab: 'base' };
        const inherited: PrefabData = { ...middle, name: 'inherited', basePrefab: 'middle' };
        const eager: PrefabData = { ...inherited, name: 'eager', overrides: [mark(), {
            prefabEntityId: 'root', type: 'metadata_removed', metadataKey: 'deferred',
        }] };
        const replaced: PrefabData = { ...inherited, name: 'replaced', entities: [ent('root', 'replaced', null, ['e-child'])] };
        const patched: PrefabData = { ...base, name: 'patched', overrides: [mark()] };
        const patchedVariant: PrefabData = { ...replaced, name: 'patchedVariant', basePrefab: 'patched' };
        const prefabs = { base, middle, inherited, eager, replaced, patched, patchedVariant };
        const out = await expandScenePrefabs(sceneOf(entry(2, 'inherited'), entry(3, 'eager'),
            entry(4, 'eager', [mark()]), entry(5, 'inherited', [mark('root', false)]),
            entry(6, 'replaced'), entry(7, 'patchedVariant')), loader(prefabs));
        expect(out.deferredInstances?.map(record => record.id)).toEqual([2, 4, 7]);
        expect(out.entities.filter(entity => entity.name === 'child').map(entity => entity.parent)).toEqual([3, 5, 6]);
    });
    it('does not make virtual an instance with added entities or re-parenting', async () => {
        const prefabs = { p: prefab('p', ['a', 'b']) };
        const added = { ...entry(2, 'p', [mark()]), added: [{ prefabEntityId: 'extra', name: 'extra', components: [], visible: true, parentId: null }] };
        const reparent = entry(3, 'p', [mark(), { prefabEntityId: 'e-a', type: 'parent', value: 'e-b' }]);
        const out = await expandScenePrefabs(sceneOf(added, reparent), loader(prefabs));
        expect(out.deferredInstances).toBeUndefined();
        expect(out.entities.map((e) => e.name)).toEqual(expect.arrayContaining(['extra', 'a', 'b']));
    });
    it('an instance override on a nested prefab inside a virtual instance is kept in the record, in the prefab\'s own address space', async () => {
        const out = await expandScenePrefabs(sceneOf(entry(2, 'p', [mark(), { prefabEntityId: 'e-a', type: 'name', value: 'renamed' }])), loader({ p: prefab('p', ['a']) }));
        expect(out.deferredInstances![0]!.overrides).toEqual([mark(), { prefabEntityId: 'e-a', type: 'name', value: 'renamed' }]);
        expect(out.entities.map((e) => e.name)).not.toContain('renamed');
    });

    it('stores deep removals on the owning deferred slot while sibling slots keep their own records', async () => {
        const page = prefab('page', ['button', 'label'], { deferred: true });
        const wrapper = prefab('wrapper', ['inner'], { deferred: true });
        wrapper.entities[1].nestedPrefab = { prefabPath: 'page', overrides: [] };
        const outer = prefab('outer', ['edited', 'untouched']);
        outer.entities[1].nestedPrefab = { prefabPath: 'wrapper', overrides: [] };
        outer.entities[2].nestedPrefab = { prefabPath: 'page', overrides: [] };
        const scene = sceneOf({ ...entry(2, 'outer'), removed: ['e-edited/e-inner/e-button'] });
        const read = loader({ page, wrapper, outer });
        const preview = await expandScenePrefabs(scene, read, { expandVirtual: true });
        const runtime = await expandScenePrefabs(scene, read, { expandVirtual: false });
        const childrenOfEditedPage = (loaded: SceneData) => {
            const wrapperRoot = loaded.entities.find(row => 'name' in row && row.name === 'wrapper')!;
            const pageRoot = loaded.entities.find(row => row.parent === wrapperRoot.id);
            return loaded.entities.filter(row => row.parent === pageRoot?.id).map(row => 'name' in row && row.name);
        };
        expect(childrenOfEditedPage(preview)).toEqual(['label']);
        expect(childrenOfEditedPage(runtime)).toEqual([]);
        expect(runtime.deferredInstances).toEqual([
            expect.objectContaining({ prefab: 'wrapper', removed: ['e-inner/e-button'] }),
            expect.objectContaining({ prefab: 'page' }),
        ]);
        expect(runtime.deferredInstances?.[1].removed).toBeUndefined();
    });

    it.each(['e-slot', 'e-slot/root'])('publishes no deferred record when deleting %s', async address => {
        const page = prefab('page', ['button'], { deferred: true });
        const outer = prefab('outer', ['slot']);
        outer.entities[1].nestedPrefab = { prefabPath: 'page', overrides: [] };
        const scene = sceneOf({ ...entry(2, 'outer'), removed: [address] });
        const out = await expandScenePrefabs(scene, loader({ page, outer }), { expandVirtual: false });
        expect(out.entities.map(row => 'name' in row && row.name)).toEqual(['canvas', 'outer']);
        expect(out.deferredInstances).toBeUndefined();
    });

    it('applies cross-slot moves before deleting a subtree in a deferred slot', async () => {
        const page = prefab('page', ['group'], { deferred: true });
        page.entities[1].children.push('label');
        page.entities.push(ent('label', 'label', 'e-group', []));
        const outer = prefab('outer', ['slot']);
        outer.entities[1].nestedPrefab = { prefabPath: 'page', overrides: [] };
        const scene = sceneOf({ ...entry(2, 'outer', [{
            prefabEntityId: 'e-slot/label', type: 'parent', value: 'root',
        }]), removed: ['e-slot/e-group'] });
        const out = await expandScenePrefabs(scene, loader({ page, outer }), { expandVirtual: false });
        expect(out.entities.filter(row => row.parent === 2).map(row => 'name' in row && row.name)).toEqual(['page', 'label']);
        expect(out.entities.some(row => 'name' in row && row.name === 'group')).toBe(false);
    });
});

describe('virtual prefab instances: the page can ask for them whole', () => {
    const withAddress = async (search: string | undefined, run: () => Promise<void>) => {
        const g = globalThis as { location?: unknown };
        const before = Object.getOwnPropertyDescriptor(globalThis, 'location');
        Object.defineProperty(globalThis, 'location', { value: search === undefined ? undefined : { search }, configurable: true, writable: true });
        try { await run(); } finally { if (before) Object.defineProperty(globalThis, 'location', before); else delete g.location; }
    };
    const prefabs = { shop: prefab('shop', ['x', 'y']) };
    it('?expand-virtual makes a marked instance whole, with nothing to open later', async () => {
        await withAddress('?headless&expand-virtual', async () => {
            const out = await expandScenePrefabs(sceneOf(entry(3, 'shop', [mark()])), loader(prefabs));
            expect(out.entities.map((e) => e.name)).toEqual(expect.arrayContaining(['shop', 'x', 'y']));
            expect(out.deferredInstances).toBeUndefined();
        });
    });
    it('without it, and on a page with no address, the instance stays virtual', async () => {
        await withAddress('?headless', async () => {
            expect((await expandScenePrefabs(sceneOf(entry(3, 'shop', [mark()])), loader(prefabs))).deferredInstances).toHaveLength(1);
        });
        await withAddress(undefined, async () => {
            expect((await expandScenePrefabs(sceneOf(entry(3, 'shop', [mark()])), loader(prefabs))).deferredInstances).toHaveLength(1);
        });
    });
    it('?expand-virtual leaves out an instance marked as another layout, and keeps it virtual otherwise', async () => {
        const variant: PrefabOverride = { prefabEntityId: 'root', type: 'metadata_set', metadataKey: 'variant', value: 'phone' };
        const scene = sceneOf(entry(3, 'shop', [mark(), variant]));
        const whole = await expandScenePrefabs(scene, loader(prefabs), { expandVirtual: true });
        expect(whole.entities.some((e) => e.name === 'shop')).toBe(false);
        expect((await expandScenePrefabs(scene, loader(prefabs), { expandVirtual: false })).deferredInstances).toHaveLength(1);
    });
    it('the option wins over the address', async () => {
        await withAddress('?expand-virtual', async () => {
            expect((await expandScenePrefabs(sceneOf(entry(3, 'shop', [mark()])), loader(prefabs), { expandVirtual: false })).deferredInstances).toHaveLength(1);
        });
    });
});

describe.skipIf(!HAS_WASM)('virtual prefab instances: in a world', () => {
    let engine: ESEngineModule;
    beforeAll(async () => { engine = await loadWasmModule(); });
    const world = () => { const w = new World(); w.connectCpp(new engine.Registry() as unknown as CppRegistry, engine); return w; };
    const assetsFor = (prefabs: Record<string, PrefabData>): Assets => ({
        loadPrefab: async (ref: string) => { const data = prefabs[ref]; if (!data) throw new Error('no such prefab ' + ref); return { data }; },
        acquireTyped: async (_t: string, ref: string) => ({ value: { data: prefabs[ref] }, release() {} }),
        preloadSceneAssets: async () => ({ scope: new AssetScope(), missing: [], textureHandles: new Map(), materialHandles: new Map() }),
        resolveSceneAssetPaths() {}, trackSceneAssetReferences() {},
    } as unknown as Assets);
    const nameOf = (w: World, e: Entity): string => (w.get(e, Name) as NameData).value;
    const under = (w: World, e: Entity): string[] => {
        const out: string[] = [];
        const walk = (x: Entity): void => { out.push(nameOf(w, x)); if (w.has(x, Children)) for (const c of (w.get(x, Children) as ChildrenData).entities) walk(c); };
        walk(e); return out;
    };
    const find = (w: World, name: string): Entity => { const e = w.getAllEntities().find((x) => w.has(x, Name) && nameOf(w, x) === name); if (e === undefined) throw new Error('no entity ' + name); return e; };

    it.each(['scene', 'nested'] as const)('keeps deleted members absent after opening and reopening a %s page', async placement => {
        const page = prefab('page', ['button', 'label'], { deferred: true });
        const wrapper = prefab('wrapper', ['slot'], { deferred: true });
        wrapper.entities[1].nestedPrefab = { prefabPath: 'page', overrides: [] };
        const outer = prefab('outer', ['wrapper']);
        outer.entities[1].nestedPrefab = { prefabPath: 'wrapper', overrides: [] };
        const removed = placement === 'scene' ? ['e-button'] : ['e-wrapper/e-slot/e-button'];
        const scene = sceneOf({ ...entry(2, placement === 'scene' ? 'page' : 'outer'), removed });
        const assets = assetsFor({ page, wrapper, outer });
        const app = App.new(), w = app.world;
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        try {
            await loadSceneWithAssets(w, scene, { assets });
            const pages = new UIPages(w, assets);
            if (placement === 'nested') {
                expect(pages.registerDeferredAll(undefined, 'destroy')).toEqual(['wrapper']);
                await pages.open('wrapper');
                expect(pages.has('page')).toBe(true);
            } else {
                expect(pages.registerDeferredAll(undefined, 'destroy')).toEqual(['page']);
            }
            const handle = await pages.open('page');
            const root = find(w, 'page');
            expect(handle.find('label')).toBeDefined();
            expect(under(w, root)).toEqual(['page', 'label']);
            pages.close('page');
            expect(under(w, root)).toEqual(['page']);
            await pages.open('page');
            expect(under(w, root)).toEqual(['page', 'label']);
        } finally {
            app.quit();
        }
    });

    it.each(['direct', 'scene', 'deferred'] as const)('applies the same sibling order to a %s prefab instance', async mode => {
        const source = prefab('page', ['background', 'caption', 'badge']);
        const assets = assetsFor({ page: source });
        const overrides: PrefabOverride[] = [{
            prefabEntityId: 'root', type: 'children_order', value: ['e-caption', 'e-background'],
        }];
        const app = App.new();
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        const w = app.world;
        try {
            let root: Entity;
            if (mode === 'direct') {
                root = (await instantiatePrefab(w, source, { assets, overrides })).root;
            } else {
                await loadSceneWithAssets(w, sceneOf(entry(2, 'page', mode === 'deferred' ? [mark(), ...overrides] : overrides)), { assets });
                root = find(w, 'page');
                if (mode === 'deferred') {
                    expect(under(w, root)).toEqual(['page']);
                    const pages = new UIPages(w, assets);
                    pages.registerDeferred(root);
                    expect((await pages.open('page')).root).toBe(root);
                }
            }
            expect(under(w, root)).toEqual(['page', 'caption', 'background', 'badge']);
        } finally { app.quit(); }
    });

    it.each(['direct', 'scene', 'page'] as const)('reparents prefab children before applying sibling order in a %s instance', async mode => {
        const source = prefab('page', ['panel', 'label']);
        source.entities[1].children.push('first');
        source.entities.push(ent('first', 'first', 'e-panel', []));
        const assets = assetsFor({ page: source });
        const overrides: PrefabOverride[] = [
            { prefabEntityId: 'e-label', type: 'parent', value: 'e-panel' },
            { prefabEntityId: 'e-panel', type: 'children_order', value: ['e-label', 'first'] },
        ];
        const app = App.new();
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        const w = app.world;
        try {
            if (mode === 'direct') await instantiatePrefab(w, source, { assets, overrides });
            else if (mode === 'scene') await loadSceneWithAssets(w, sceneOf(entry(2, 'page', overrides)), { assets });
            else {
                const mount = w.spawn();
                w.insert(mount, Name, { value: 'page' });
                const pages = new UIPages(w, assets);
                pages.register('page', { prefab: 'page', mount, overrides });
                await pages.open('page');
            }
            expect(under(w, find(w, 'page'))).toEqual(['page', 'panel', 'label', 'first']);
            expect(under(w, find(w, 'panel'))).toEqual(['panel', 'label', 'first']);
        } finally { app.quit(); }
    });

    it.each(['direct', 'scene'] as const)('rejects cyclic prefab parent overrides at the %s entry point', async mode => {
        const source = prefab('p', ['door', 'frame']);
        const overrides: PrefabOverride[] = [
            { prefabEntityId: 'e-door', type: 'parent', value: 'e-frame' },
            { prefabEntityId: 'e-frame', type: 'parent', value: 'e-door' },
        ];
        const app = App.new();
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        const w = app.world, assets = assetsFor({ p: source });
        try {
            const loading = mode === 'direct' ? instantiatePrefab(w, source, { overrides })
                : loadSceneWithAssets(w, sceneOf(entry(2, 'p', overrides)), { assets });
            await expect(loading).rejects.toThrow(/parent cycle.*e-door.*e-frame/);
            expect(w.getAllEntities()).toEqual([]);
        } finally { app.quit(); }
    });

    it.each(['borrowed', 'owned', 'path'])('opens a virtual prefab on demand after a %s scene load', async mode => {
        const prefabs = { home: prefab('home', ['a', 'b']), shop: prefab('shop', ['x', 'y', 'z']) };
        const app = App.new();
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        const w = app.world, assets = assetsFor(prefabs);
        const data = sceneOf(entry(2, 'home'), entry(3, 'shop', [mark()]));
        try {
            if (mode === 'path') {
                const fetchText = vi.fn(async () => JSON.stringify(data));
                app.insertResource(AssetsResource, Object.assign(assets, { fetchText }));
                const manager = new SceneManagerState(app);
                manager.register({ name: 'start', path: 'start.esscene' });
                await manager.load('start');
                expect(fetchText.mock.calls).toEqual([['start.esscene']]);
            } else if (mode === 'owned') await loadOwnedSceneWithAssets(w, data, { assets });
            else await loadSceneWithAssets(w, data, { assets });
            expect(w.getAllEntities()).toHaveLength(5);
            const shop = find(w, 'shop');
            expect(deferredEntities(w)).toEqual([shop]);
            expect(deferredRecord(w, shop)!.prefab).toBe('shop');
            expect(under(w, shop)).toEqual(['shop']);

            const pages = new UIPages(w, assets);
            expect(pages.registerDeferredAll()).toEqual(['shop']);
            expect(pages.isBuilt('shop')).toBe(false);
            const handle = await pages.open('shop');
            expect(handle.root).toBe(shop);
            expect(under(w, shop)).toEqual(['shop', 'x', 'y', 'z']);
            expect(w.getAllEntities()).toHaveLength(8);
        } finally { app.quit(); }
    });

    it('opens and reopens a nested page with its outer, local and scene targets intact', async () => {
        const page = prefab('shop', ['button']);
        page.entities[0].components.push({ type: 'UIWorldAnchor', data: { target: 'e-button' } });
        page.entities[1].components.push({ type: 'UIWorldAnchor', data: { target: 'root', camera: 'root' } },
            { type: 'UITabView', data: { tabs: [], pages: [] } });
        const outer = prefab('outer', []);
        outer.entities[0].children.push('slot');
        outer.entities.push({ ...ent('slot', 'slot', 'root', [], { deferred: true }), nestedPrefab: { prefabPath: 'page', overrides: [] } });
        const patch = (componentType: string, propertyName: string, value: unknown): PrefabOverride =>
            ({ prefabEntityId: 'slot/e-button', type: 'property', componentType, propertyName, value });
        const w = world(), assets = assetsFor({ outer, page });
        await loadSceneWithAssets(w, sceneOf(entry(12, 'outer', [
            patch('UIWorldAnchor', 'target', 'root'), patch('UITabView', 'pages', ['slot/e-button', 1, 'slot/root', 1]),
        ])), { assets });
        const mount = find(w, 'shop'), host = find(w, 'outer'), canvas = find(w, 'canvas');
        expect(under(w, mount)).toEqual(['shop']);
        const pages = new UIPages(w, assets);
        pages.registerDeferredAll(undefined, 'destroy');
        for (let i = 0; i < 2; i++) {
            const handle = await pages.open('shop'), button = handle.find('button')!;
            expect(handle.root).toBe(mount);
            expect(w.get(button, UIWorldAnchor).target).toBe(host);
            expect(w.get(button, UIWorldAnchor).camera).toBe(mount);
            expect(w.get(mount, UIWorldAnchor).target).toBe(button);
            expect(w.get(button, UITabView).pages).toEqual([button, canvas, mount, canvas]);
            pages.close('shop');
            expect(w.valid(button)).toBe(false);
            expect(w.get(mount, UIWorldAnchor).target).toBe(0);
        }
    });

    it('keeps deferred source ids distinct from numeric prefab addresses in each world', async () => {
        const page = prefab('page', ['button']);
        page.entities[0].children.push('1');
        page.entities.push(ent('1', 'local', 'root', []));
        page.entities[1].components.push({ type: 'UITabView', data: {} });
        const scene = sceneOf(entry(9, 'page', [mark(), { prefabEntityId: 'e-button', type: 'property',
            componentType: 'UITabView', propertyName: 'pages', value: [1, '1', 5, 1] }]));
        const expanded = await expandScenePrefabs(scene, loader({ page }));
        expect(expanded.deferredInstances?.[0].externalIds).toEqual([1, 5]);
        const assets = assetsFor({ page }), first = world(), second = world();
        second.spawn();
        await loadSceneWithAssets(first, expanded, { assets });
        await loadSceneWithAssets(second, expanded, { assets });
        expect(find(first, 'canvas')).not.toBe(find(second, 'canvas'));
        for (const w of [first, second]) {
            const pages = new UIPages(w, assets);
            pages.registerDeferredAll();
            const handle = await pages.open('page'), canvas = find(w, 'canvas');
            expect(w.get(handle.find('button')!, UITabView).pages).toEqual([canvas, handle.find('local'), 0, canvas]);
        }
    });

    it('registers nested virtual pages against the new mount after their parent is rebuilt', async () => {
        const outer = prefab('outer', []);
        outer.entities[0].children.push('slot');
        outer.entities.push({ ...ent('slot', 'slot', 'root', [], { deferred: true }), nestedPrefab: { prefabPath: 'inner', overrides: [] } });
        const w = world(), pages = new UIPages(w, assetsFor({ outer, inner: prefab('inner', ['item']) }));
        pages.register('outer', { prefab: 'outer', parent: w.spawn(), onClose: 'destroy' });
        for (let i = 0; i < 2; i++) {
            const parent = await pages.open('outer'), child = await pages.open('inner');
            expect(child.root).toBe(parent.find('inner'));
            expect(w.valid(child.find('item')!)).toBe(true);
            pages.close('outer');
            expect(w.valid(child.root)).toBe(false);
        }
    });

    it('opens a nested variant whose base marks it deferred, preserving instance bindings', async () => {
        const base = prefab('page', ['button'], { deferred: true });
        base.entities[1].components.push({ type: 'UIWorldAnchor', data: { target: 'root' } });
        const variant: PrefabData = { ...base, name: 'variant', basePrefab: 'base', entities: [] };
        const outer = prefab('outer', []);
        outer.entities[0].children.push('slot');
        outer.entities.push({ ...ent('slot', 'slot', 'root', []), nestedPrefab: { prefabPath: 'variant', overrides: [] } });
        const assets = assetsFor({ outer, variant, base }), w = world();
        await loadSceneWithAssets(w, sceneOf(entry(2, 'outer', [{ prefabEntityId: 'slot/e-button', type: 'property',
            componentType: 'UIWorldAnchor', propertyName: 'target', value: 1 }])), { assets });
        const mount = find(w, 'page');
        expect(under(w, mount)).toEqual(['page']);
        const pages = new UIPages(w, assets);
        expect(pages.registerDeferredAll()).toEqual(['page']);
        const opened = await pages.open('page');
        expect(opened.root).toBe(mount);
        expect(w.get(opened.find('button')!, UIWorldAnchor).target).toBe(find(w, 'canvas'));
    });

    it('keeps a virtual instance where it was in the draw order', async () => {
        const prefabs = { p: prefab('p', ['a']) };
        const w = world();
        await loadSceneWithAssets(w, sceneOf(entry(2, 'p', [mark()]), entry(3, 'p'), entry(4, 'p', [mark()])), { assets: assetsFor(prefabs) });
        const canvas = find(w, 'canvas');
        const kids = (w.get(canvas, Children) as ChildrenData).entities;
        expect(kids).toHaveLength(3);
        expect(deferredEntities(w)).toEqual([kids[0], kids[2]]);
        const pages = new UIPages(w, assetsFor(prefabs));
        expect(pages.registerDeferred(kids[0]!)).toBe('p');
        await pages.open('p');
        expect((w.get(canvas, Children) as ChildrenData).entities).toEqual(kids);   // nothing moved
    });

    it('makes a nested virtual slot as its root when the prefab around it is built, and opens it from there', async () => {
        const outer: PrefabData = {
            version: '2', name: 'outer', rootEntityId: 'root',
            entities: [
                ent('root', 'outer', null, ['plain', 'slot']),
                ent('plain', 'plain', 'root', []),
                { prefabEntityId: 'slot', name: 'slot', parent: 'root', children: [], visible: true, components: [],
                    nestedPrefab: { prefabPath: 'inner', overrides: [mark()] } } as never,
            ],
        };
        const prefabs = { outer, inner: prefab('inner', ['i1', 'i2']) };
        const w = world(), assets = assetsFor(prefabs);
        const host = w.spawn(); w.insert(host, Name, { value: 'host' });
        const made = await instantiatePrefab(w, outer, { assets, parent: host });
        expect(under(w, made.root)).toEqual(['outer', 'plain', 'inner']);        // the inner prefab is its root only
        const inner = find(w, 'inner');
        expect(deferredRecord(w, inner)!.prefab).toBe('inner');

        const pages = new UIPages(w, assets);
        pages.register('outer', { prefab: 'outer', parent: host });
        expect(pages.has('inner')).toBe(false);
        const outerPage = await pages.open('outer');
        expect(pages.has('inner')).toBe(true);                                     // adopted when its page was built
        const innerHandle = await pages.open('inner');
        expect(innerHandle.root).toBe(outerPage.find('inner'));                    // the inner root of the page just built, not of the first copy
        expect(under(w, innerHandle.root)).toEqual(['inner', 'i1', 'i2']);
        expect(under(w, inner)).toEqual(['inner']);                                // the first copy was left as it was
    });

    it('makes a nested virtual slot whole when asked to', async () => {
        const outer: PrefabData = { version: '2', name: 'outer', rootEntityId: 'root', entities: [
            ent('root', 'outer', null, ['slot']),
            { prefabEntityId: 'slot', name: 'slot', parent: 'root', children: [], visible: true, components: [], nestedPrefab: { prefabPath: 'inner', overrides: [mark()] } } as never] };
        const prefabs = { outer, inner: prefab('inner', ['i1']) };
        const w = world();
        const made = await instantiatePrefab(w, outer, { assets: assetsFor(prefabs), expandDeferred: true });
        expect(under(w, made.root)).toEqual(['outer', 'inner', 'i1']);
        expect(deferredEntities(w)).toEqual([]);
    });

    it('registers virtual pages already under a mount as well as those built into it', async () => {
        const outer = prefab('outer', ['new slot']);
        outer.entities[1].nestedPrefab = { prefabPath: 'new', overrides: [mark()] };
        const assets = assetsFor({ outer, new: prefab('new page', ['new content']), old: prefab('old page', ['old content']),
            outside: prefab('outside page', []) });
        const app = App.new();
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        const w = app.world;
        try {
            await loadSceneWithAssets(w, sceneOf(entry(2, 'old', [mark()]), { ...entry(3, 'outside', [mark()]), parent: null }), { assets });
            const pages = new UIPages(w, assets);
            pages.register('outer', { prefab: 'outer', mount: find(w, 'canvas') });
            expect(pages.has('old page')).toBe(false);
            await pages.open('outer');
            expect(pages.has('outside page')).toBe(false);
            const old = find(w, 'old page'), fresh = find(w, 'new page');
            expect(deferredEntities(w, [fresh, old])).toEqual([old, fresh]);
            expect((await pages.open('old page')).has('old content')).toBe(true);
            expect((await pages.open('new page')).has('new content')).toBe(true);
        } finally { app.quit(); }
    });

    it.each(['parent', 'mount', 'deferred mount'] as const)('rolls back a page with conflicting nested IDs at a %s', async placement => {
        const outer = prefab('outer', ['first slot', 'second slot']);
        outer.entities[0].components.push({ type: 'UIWorldAnchor', data: { target: 'e-first slot/root' } });
        outer.entities[1].nestedPrefab = { prefabPath: 'first', overrides: [mark()] };
        outer.entities[2].nestedPrefab = { prefabPath: 'second', overrides: [mark()] };
        const conflicting = prefab('reserved page', []);
        const assets = assetsFor({ outer, first: prefab('first page', []), second: conflicting });
        const app = App.new();
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        const w = app.world;
        try {
            const deferred = placement === 'deferred mount';
            if (deferred) await loadSceneWithAssets(w, sceneOf(entry(2, 'outer', [mark()])), { assets });
            const host = deferred ? find(w, 'outer') : w.spawn();
            if (!deferred) w.insert(host, Name, { value: 'host' });
            const existing = w.spawn();
            w.insert(existing, Name, { value: 'existing' });
            w.setParent(existing, host);
            if (deferred) w.update(host, UIWorldAnchor, draft => { draft.target = existing; });
            const pages = new UIPages(w, assets);
            pages.register('reserved page', { prefab: 'first', parent: host });
            if (deferred) expect(pages.registerDeferred(host)).toBe('outer');
            else pages.register('outer', { prefab: 'outer', [placement]: host });
            await expect(pages.open('outer')).rejects.toThrow(/already registered/);
            expect(pages.isBuilt('outer')).toBe(false);
            expect(pages.has('first page')).toBe(false);
            expect(deferredEntities(w)).toEqual(deferred ? [host] : []);
            expect(under(w, host)).toEqual([deferred ? 'outer' : 'host', 'existing']);
            if (deferred) expect(w.get(host, UIWorldAnchor).target).toBe(existing);

            conflicting.entities[0].name = 'second page';
            const handle = await pages.open('outer');
            expect(handle.has('first page')).toBe(true);
            expect(handle.has('second page')).toBe(true);
            expect(pages.has('first page')).toBe(true);
            expect(pages.has('second page')).toBe(true);
            if (deferred) expect(w.get(host, UIWorldAnchor).target).toBe(handle.find('first page'));
        } finally { app.quit(); }
    });

    it('forgets a virtual instance with its entity', async () => {
        const prefabs = { p: prefab('p', ['a']) };
        const w = world();
        await loadSceneWithAssets(w, sceneOf(entry(2, 'p', [mark()])), { assets: assetsFor(prefabs) });
        const p = find(w, 'p');
        expect(deferredRecord(w, p)).toBeDefined();
        w.despawn(p);
        expect(deferredRecord(w, p)).toBeUndefined(); expect(deferredEntities(w)).toEqual([]);
    });

    it('retires virtual pages when a replacement registry reuses their entity handles', async () => {
        const prefabs = { page: prefab('page', ['old']), other: prefab('other', ['new']) };
        const w = new World(), first = new engine.Registry(), second = new engine.Registry();
        const assets = assetsFor(prefabs);
        w.connectCpp(first, engine);
        try {
            const pages = new UIPages(w, assets);
            await loadSceneWithAssets(w, sceneOf(entry(2, 'page', [mark()])), { assets });
            const old = find(w, 'page');
            expect(pages.registerDeferredAll()).toEqual(['page']);
            await pages.open('page');

            w.disconnectCpp();
            w.connectCpp(second, engine);
            w.spawn();
            const reused = w.spawn();
            expect(reused).toBe(old);
            expect(deferredRecord(w, reused)).toBeUndefined();
            expect(deferredEntities(w)).toEqual([]);
            expect(pages.has('page')).toBe(false);
            await expect(pages.open('page')).rejects.toThrow(/no page/);

            await loadSceneWithAssets(w, sceneOf(entry(2, 'other', [mark()])), { assets });
            expect(pages.registerDeferredAll()).toEqual(['other']);
            const current = await pages.open('other');
            expect(current.find('new')).toBeDefined();
            expect(current.find('old')).toBeUndefined();
        } finally { w.disconnectCpp(); first.delete(); second.delete(); }
    });

    it('a page that is not a virtual instance, or has no name, cannot be registered as one', async () => {
        const w = world();
        const pages = new UIPages(w, assetsFor({}));
        const plain = w.spawn(); w.insert(plain, Name, { value: 'plain' });
        expect(pages.registerDeferred(plain)).toBeNull();
    });

    it('cancels an opening page while its asset is pending across registry replacement', async () => {
        const asset = prefab('page', ['stale child']);
        const assets = assetsFor({ page: asset });
        const data = await assets.loadPrefab('page');
        const request = reservePromise<typeof data>();
        const w = new World(), first = new engine.Registry(), second = new engine.Registry();
        w.connectCpp(first, engine);
        try {
            await loadSceneWithAssets(w, sceneOf(entry(2, 'page', [mark()])), { assets });
            const old = find(w, 'page'), pages = new UIPages(w, assets);
            const load = vi.spyOn(assets, 'loadPrefab').mockReturnValueOnce(request.promise);
            expect(pages.registerDeferred(old)).toBe('page');
            const opening = expect(pages.open('page')).rejects.toThrow(/cancelled/);
            expect(load).toHaveBeenCalledWith('page');

            w.disconnectCpp();
            w.connectCpp(second, engine);
            w.spawn();
            const reused = w.spawn();
            expect(reused).toBe(old);
            await opening;
            request.resolve(data);
            await request.promise;
            expect(w.getAllEntities()).toHaveLength(2);
            expect(pages.has('page')).toBe(false);
        } finally { request.resolve(data); w.disconnectCpp(); first.delete(); second.delete(); }
    });

    it('cancels a page waiting on a nested prefab and releases the late acquisition', async () => {
        const page = prefab('page', ['slot', 'other']);
        page.entities[1].nestedPrefab = { prefabPath: 'nested', overrides: [] };
        page.entities[2].nestedPrefab = { prefabPath: 'other', overrides: [] };
        const assets = assetsFor({ page, nested: prefab('nested', ['child']), other: prefab('other', []) });
        const lease = await assets.acquireTyped('prefab', 'nested');
        const release = vi.spyOn(lease, 'release');
        const request = reservePromise<typeof lease>();
        const started = reservePromise<void>();
        const acquire = vi.spyOn(assets, 'acquireTyped').mockImplementationOnce(() => {
            started.resolve();
            return request.promise;
        });
        const app = App.new();
        app.connectCpp(new engine.Registry() as unknown as CppRegistry, engine, { ownedRegistry: true });
        const w = app.world, mount = w.spawn(), pages = new UIPages(w, assets);
        pages.register('page', { prefab: 'page', mount });

        try {
            const opening = pages.open('page').then(() => 'opened', (error: Error) => error.message);
            await started.promise;
            pages.close('page');
            const result = await Promise.race([opening, new Promise(resolve => setTimeout(() => resolve('pending'), 0))]);
            expect(result).toMatch(/cancelled/);

            request.resolve(lease);
            await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
            expect(acquire.mock.calls).toEqual([['prefab', 'nested']]);
            expect(w.getAllEntities()).toEqual([mount]);
            expect((await pages.open('page')).has('child')).toBe(true);
        } finally { request.resolve(lease); app.quit(); }
    });
});
