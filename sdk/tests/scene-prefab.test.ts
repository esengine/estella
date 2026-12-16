// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Runtime prefab-instance scene loading (REARCH_PREFABS PF1 — play == ship).
 *
 * A saved scene may carry prefab-instance entries — a minimal delta over a
 * `.esprefab` asset (`{ prefab, overrides, added, removed }`). The runtime
 * loader expands them into ordinary entities via the SAME flattenPrefab core
 * the editor uses, so a prefab scene loads identically in the editor and at
 * runtime. This pins:
 *   - the delta round-trip `collapse(expand) === delta` (the data-loss net),
 *   - `expandScenePrefabs` (scene → plain scene), and
 *   - `loadSceneWithAssets` actually spawning the expanded instance into a World.
 */
import { describe, it, expect, vi } from 'vitest';
import { World } from '../src/ecs/world';
import { createMockModule } from './mocks/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';
import { Children, Name, defineBuiltin, defineComponent } from '../src/ecs/component';
import { INVALID_ENTITY } from '../src/types';
import { ownedAssetLease } from '../src/asset/AssetLease';
import {
    loadSceneData,
    loadSceneWithAssets,
    expandScenePrefabs,
    sceneHasPrefabEntries,
    type SceneData,
} from '../src/scene/scene';
import {
    migratePrefabData,
    capturePrefabSource,
    flattenPrefab,
    expandInstance,
    collapseInstance,
    applyDeltaToSource,
    buildVariant,
    expandEntry,
    collapseEntry,
    extractPrefab,
    collectExternalEntityRefs,
    type PrefabData,
    type PrefabInstanceDelta,
    type PrefabInstanceEntry,
    type ExtractEntity,
    type ProcessedEntity,
} from '../src/prefab/index';

defineBuiltin('Transform', {
    position: { x: 0, y: 0, z: 0 },
    rotation: { w: 1, x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
});
defineBuiltin('Sprite', {
    texture: 0,
    color: { r: 1, g: 1, b: 1, a: 1 },
});

const REF = '@uuid:turret-0000';

function turretPrefab(): PrefabData {
    return migratePrefabData({
        version: '1.0',
        name: 'Turret',
        rootEntityId: 'root',
        entities: [
            {
                prefabEntityId: 'root',
                name: 'Turret',
                parent: null,
                children: ['barrel', 'scope'],
                components: [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 } } }],
                visible: true,
            },
            {
                prefabEntityId: 'barrel',
                name: 'Barrel',
                parent: 'root',
                children: [],
                components: [{ type: 'Sprite', data: { color: { r: 1, g: 1, b: 1, a: 1 } } }],
                visible: true,
            },
            {
                prefabEntityId: 'scope',
                name: 'Scope',
                parent: 'root',
                children: [],
                components: [],
                visible: true,
            },
        ],
    }).data as PrefabData;
}

/** A minimal Assets stub: no real asset I/O, just a prefab resolver. */
function mockAssets(prefabs: Record<string, PrefabData | null>) {
    return {
        preloadSceneAssets: vi.fn().mockResolvedValue({
            textureHandles: new Map(),
            materialHandles: new Map(),
            fontHandles: new Map(),
            missing: [],
            releaseCallbacks: [],
        }),
        resolveSceneAssetPaths: vi.fn(),
        trackSceneAssetReferences: vi.fn(),
        acquireTyped: vi.fn(async (_type: string, ref: string) =>
            ownedAssetLease(ref, 1, { data: prefabs[ref] ?? null }, () => {})),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
}

describe('Prefab scene loading (PF1)', () => {
    it('round-trips only the edited sibling order and leaves new source children after it', () => {
        const prefab = turretPrefab();
        const open = (delta: PrefabInstanceDelta, start = 20) => expandInstance(prefab, delta, () => start++);
        const initial = open({ prefab: REF, overrides: [], added: [], removed: [] });
        const parent = initial.entities.find(entity => entity.id === initial.rootId)!;
        parent.children.reverse();
        const delta = collapseInstance(prefab, REF, initial.entities);
        expect(delta.overrides).toEqual([{ prefabEntityId: 'root', type: 'children_order', value: ['scope', 'barrel'] }]);

        const sourceChild = { ...prefab.entities[2], prefabEntityId: 'label', name: 'Label' };
        prefab.entities.push(sourceChild);
        prefab.entities[0].children.push('label');
        const reopened = open(delta, 100);
        const childOrder = (entities: ProcessedEntity[]) => entities.filter(e => e.parent === entities[0].id).map(e => e.prefabEntityId);
        expect(childOrder(reopened.entities)).toEqual(['scope', 'barrel', 'label']);
        expect(reopened.entities[0].children).toEqual(reopened.entities.slice(1).map(e => e.id));

        const variant = buildVariant(prefab, REF, 'Ordered turret', delta);
        const applied = applyDeltaToSource(prefab, delta);
        for (const source of [variant, applied]) {
            let id = 200;
            expect(childOrder(flattenPrefab(source, [], { allocateId: () => id++, loadPrefab: () => prefab }).entities))
                .toEqual(['scope', 'barrel', 'label']);
        }
        expect(prefab.entities[0].children).toEqual(['barrel', 'scope', 'label']);
    });

    it.each([false, true])('projects scoped child order through a nested mount (deferred=%s)', async deferred => {
        const outer = turretPrefab(), nested = turretPrefab();
        outer.entities[2].nestedPrefab = { prefabPath: 'scope', overrides: [] };
        if (deferred) outer.entities[2].metadata = { deferred: true };
        const resolve = (ref: string) => ref === 'scope' ? nested : ref === REF ? outer : null;
        const open = (delta: PrefabInstanceDelta) => {
            let id = 100;
            return expandInstance(outer, delta, () => id++, resolve);
        };
        const initial = open({ prefab: REF, overrides: [], added: [], removed: [] });
        initial.entities.find(entity => entity.prefabEntityId === 'scope/root')!.children.reverse();
        const delta = collapseInstance(outer, REF, initial.entities, resolve);
        const patch = { prefabEntityId: 'scope/root', type: 'children_order', value: ['scope/scope', 'scope/barrel'] };
        expect(delta.overrides).toEqual([patch]);
        const asset = applyDeltaToSource(outer, delta, resolve);
        let next = 1;
        const merged = flattenPrefab(asset, [], { allocateId: () => next++, loadPrefab: resolve });
        const mountedRoot = merged.entities.find(entity => entity.prefabEntityId === 'scope/root')!;
        expect(merged.entities.filter(entity => entity.parent === mountedRoot.id).map(entity => entity.name)).toEqual(['Scope', 'Barrel']);

        const scene = { version: 4, name: 'Mounted order', entities: [{ ...delta, id: 1, parent: null }] } as unknown as SceneData;
        const expanded = await expandScenePrefabs(scene, async ref => resolve(ref), { expandVirtual: false });
        if (deferred) {
            const record = expanded.deferredInstances?.[0];
            expect(record?.overrides).toEqual([{ ...patch, prefabEntityId: 'root', value: ['scope', 'barrel'] }]);
            let id = 200;
            const opened = expandInstance(nested, { ...delta, overrides: record!.overrides }, () => id++);
            expect(opened.entities.slice(1).map(e => e.name)).toEqual(['Scope', 'Barrel']);
        } else {
            const mount = expanded.entities.find(entity => entity.name === 'Turret' && entity.parent === 1)!;
            expect(expanded.entities.filter(entity => entity.parent === mount.id).map(e => e.name)).toEqual(['Scope', 'Barrel']);
        }
    });

    it('retains ordering when an instance-local parent holds an inherited child and a local child', () => {
        const prefab = turretPrefab();
        const open = (delta: PrefabInstanceDelta) => {
            let id = 100;
            return expandInstance(prefab, delta, () => id++);
        };
        const initial = open({ prefab: REF, overrides: [{ type: 'parent', prefabEntityId: 'scope', value: 'holder' }], removed: [],
            added: [
                { prefabEntityId: 'holder', name: 'Holder', parentId: 'root', components: [], visible: true },
                { prefabEntityId: 'label', name: 'Label', parentId: 'holder', components: [], visible: true },
            ],
        });
        initial.entities.find(entity => entity.prefabEntityId === 'holder')!.children.reverse();
        const delta = collapseInstance(prefab, REF, initial.entities);
        expect(delta.overrides).toContainEqual({ prefabEntityId: 'holder', type: 'children_order', value: ['label', 'scope'] });
        const reopened = open(delta);
        expect(reopened.unresolved).toEqual([]);
        const holder = reopened.entities.find(entity => entity.prefabEntityId === 'holder')!;
        expect(reopened.entities.filter(entity => entity.parent === holder.id).map(e => e.name)).toEqual(['Label', 'Scope']);
    });

    // ── The delta round-trip safety net (same invariant the editor pins, now
    //    anchored on the SDK core both sides share). ──
    it('round-trips overrides + added + removed (collapse∘expand = identity)', () => {
        const prefab = turretPrefab();
        const delta: PrefabInstanceDelta = {
            prefab: REF,
            overrides: [
                { prefabEntityId: 'root', type: 'property', componentType: 'Transform', propertyName: 'position', value: { x: 5, y: 0, z: 0 } },
                { prefabEntityId: 'barrel', type: 'name', value: 'BigBarrel' },
                { prefabEntityId: 'barrel', type: 'visibility', value: false },
            ],
            added: [
                { prefabEntityId: 'addon1', name: 'Muzzle', components: [{ type: 'Sprite', data: { color: { r: 0, g: 1, b: 0, a: 1 } } }], visible: true, parentId: 'root' },
            ],
            removed: ['scope'],
        };

        let nid = 0;
        const { entities } = expandInstance(prefab, delta, () => nid++);
        const back = collapseInstance(prefab, REF, entities);

        expect(back.prefab).toBe(REF);
        expect(back.removed.sort()).toEqual(['scope']);
        expect(back.added).toHaveLength(1);
        expect(back.added[0].prefabEntityId).toBe('addon1');
        expect(back.added[0].parentId).toBe('root');
        expect(back.overrides.find((o) => o.type === 'property' && o.prefabEntityId === 'root')?.value).toEqual({ x: 5, y: 0, z: 0 });
        expect(back.overrides.find((o) => o.type === 'name' && o.prefabEntityId === 'barrel')?.value).toBe('BigBarrel');
        expect(back.overrides.find((o) => o.type === 'visibility' && o.prefabEntityId === 'barrel')?.value).toBe(false);
    });

    it('a scene entry round-trips through expandEntry → collapseEntry (root id + parent preserved)', () => {
        const prefab = turretPrefab();
        const entry: PrefabInstanceEntry = {
            id: 100,
            parent: 7,
            prefab: REF,
            overrides: [{ prefabEntityId: 'barrel', type: 'name', value: 'BigBarrel' }],
            added: [],
            removed: ['scope'],
        };
        let nid = 200;
        const { entities, rootId } = expandEntry(prefab, entry, () => nid++);
        const back = collapseEntry(prefab, REF, entities, rootId, entry.parent);
        expect(back.id).toBe(100);
        expect(back.parent).toBe(7);
        expect(back.removed.sort()).toEqual(['scope']);
        expect(back.overrides.find((o) => o.type === 'name')?.value).toBe('BigBarrel');
    });

    // ── expandScenePrefabs: scene file (with a prefab entry) → plain scene. ──
    it('expands a prefab-instance entry into ordinary entities, pinning the root id', async () => {
        const prefab = turretPrefab();
        const scene = {
            version: '1.0',
            name: 's',
            entities: [
                { id: 1, name: 'Ground', parent: null, children: [], components: [], visible: true },
                { id: 2, prefab: REF, parent: 1, overrides: [{ prefabEntityId: 'root', type: 'property', componentType: 'Transform', propertyName: 'position', value: { x: 5, y: 0, z: 0 } }], added: [], removed: ['scope'] },
            ],
        } as unknown as SceneData;

        expect(sceneHasPrefabEntries(scene)).toBe(true);
        const out = await expandScenePrefabs(scene, async (ref) => (ref === REF ? prefab : null));

        // Ground + (root + barrel); scope removed; no prefab entries remain.
        expect(out.entities).toHaveLength(3);
        expect(sceneHasPrefabEntries(out)).toBe(false);
        const root = out.entities.find((e) => e.id === 2)!; // pinned to the entry id
        expect(root.name).toBe('Turret');
        expect(root.parent).toBe(1); // attached under Ground
        // The position override is baked into the expanded root's Transform.
        const transform = root.components.find((c) => c.type === 'Transform')!;
        expect((transform.data.position as { x: number }).x).toBe(5);
        // No expanded internal id collides with the file ids (1, 2).
        const barrel = out.entities.find((e) => e.name === 'Barrel')!;
        expect(barrel.id).toBeGreaterThan(2);
        expect(barrel.parent).toBe(2);
    });

    it('drops an instance whose prefab cannot be resolved (no throw)', async () => {
        const scene = {
            version: '1.0',
            name: 's',
            entities: [
                { id: 1, name: 'Ground', parent: null, children: [], components: [], visible: true },
                { id: 2, prefab: '@uuid:missing', parent: null, overrides: [], added: [], removed: [] },
            ],
        } as unknown as SceneData;
        const out = await expandScenePrefabs(scene, async () => null);
        expect(out.entities.map((e) => e.name)).toEqual(['Ground']);
    });

    it.each([false, true])('keeps the instance root and its scene attachment when a removal names the root (mounted: %s)', async mounted => {
        const turret = turretPrefab();
        const prefab: PrefabData = mounted ? { ...turret, name: 'Mount', rootEntityId: 'mount', entities: [{
            prefabEntityId: 'mount', name: 'Mount', parent: null, children: [], components: [], visible: true,
            nestedPrefab: { prefabPath: 'turret', overrides: [] },
        }] } : turret;
        const removed = mounted ? ['mount', 'mount/root', 'mount/scope'] : ['root', 'scope'];
        const scene = { version: 4, name: 'Attachment', entities: [
            { id: 1, name: 'Ground', parent: null, children: [2], components: [] },
            { id: 2, prefab: REF, parent: 1, overrides: [], added: [], removed },
            { id: 3, name: 'Scene attachment', parent: 2, children: [], components: [] },
        ] } as unknown as SceneData;
        const expanded = await expandScenePrefabs(scene, async ref => ref === REF ? prefab : turret);
        const root = expanded.entities.find(row => row.id === 2);
        expect(root).toMatchObject({ parent: 1 });
        expect(root?.children).toContain(3);
        expect(expanded.entities.find(row => row.name === 'Barrel')?.parent).toBe(2);
        expect(expanded.entities.some(row => row.name === 'Scope')).toBe(false);
    });

    it.each(['left', 'left/root'])('removes a mounted subtree addressed as %s', address => {
        const turret = turretPrefab();
        const links = defineComponent('MountedSubtreeRemovalLinks', { targets: [] as string[] }, { entityFields: ['targets'] });
        const root = { prefabEntityId: 'host', name: 'Host', parent: null, children: ['left', 'right'], visible: true,
            components: [{ type: links._name, data: { targets: ['left', 'left/barrel', 'right'] } }] };
        const slot = (id: string) => ({ ...root, prefabEntityId: id, parent: 'host', children: [], components: [], nestedPrefab: { prefabPath: 'turret', overrides: [] } });
        const prefab: PrefabData = { ...turret, rootEntityId: 'host', entities: [root, slot('left'), slot('right')] };
        let next = 10;
        const result = expandEntry(prefab, { id: 2, parent: null, prefab: REF, overrides: [], added: [], removed: [address] }, () => next++, () => turret);
        expect(result.entities.map(row => row.prefabEntityId)).toEqual(['host', 'right/root', 'right/barrel', 'right/scope']);
        const surviving = result.entities.find(row => row.prefabEntityId === 'right/root')!;
        expect(result.entities[0].components[0].data.targets).toEqual([INVALID_ENTITY, INVALID_ENTITY, surviving.id]);
    });

    it('expands prefab members without exceeding the safe scene ID range', async () => {
        const max = Number.MAX_SAFE_INTEGER;
        const scene = { version: 4, name: 'Imported IDs', entities: [
            { id: 1, name: 'Existing', parent: 2, children: [], components: [] },
            { id: max, parent: null, prefab: REF, overrides: [], added: [], removed: [] },
        ] } as unknown as SceneData;
        const expanded = await expandScenePrefabs(scene, async () => turretPrefab());
        expect(expanded.entities.map(e => e.id)).toEqual([1, max, 3, 4]);
        expect(loadSceneData(new World(), expanded).size).toBe(4);
    });

    it('rejects duplicate authored ids before missing prefab sources can hide them', async () => {
        const scene = {
            version: '1.0',
            name: 'Duplicate prefab root',
            entities: [
                { id: 1, name: 'Ground', parent: null, children: [], components: [] },
                { id: 1, prefab: '@uuid:missing', parent: null, overrides: [], added: [], removed: [] },
            ],
        } as unknown as SceneData;
        const resolve = vi.fn(async () => null);
        const assets = mockAssets({});
        const world = new World();
        const original = world.spawn();

        await expect(expandScenePrefabs(scene, resolve)).rejects.toThrow(/duplicate-id: entity id 1/);
        expect(resolve).not.toHaveBeenCalled();
        await expect(loadSceneWithAssets(world, scene, { assets })).rejects.toThrow(/duplicate-id: entity id 1/);
        expect(assets.acquireTyped).not.toHaveBeenCalled();
        expect(assets.preloadSceneAssets).not.toHaveBeenCalled();
        expect(world.getAllEntities()).toEqual([original]);
    });

    it('rejects an authored parent cycle even if a missing prefab would break the cycle', async () => {
        const scene = {
            version: 4,
            name: 'Cyclic prefab parent',
            entities: [
                { id: 1, name: 'Sprite', parent: 2, children: [2], components: [{ type: 'Sprite', data: {} }] },
                { id: 2, prefab: '@uuid:missing', parent: 1, overrides: [], added: [], removed: [] },
            ],
        } as unknown as SceneData;
        const resolve = vi.fn(async () => null);
        const assets = mockAssets({});
        const world = new World();
        const original = world.spawn();

        await expect(expandScenePrefabs(scene, resolve)).rejects.toThrow(/parent-cycle: parent cycle detected: 1 → 2 → 1/);
        expect(resolve).not.toHaveBeenCalled();
        await expect(loadSceneWithAssets(world, scene, { assets })).rejects.toThrow(/parent-cycle/);
        expect(assets.acquireTyped).not.toHaveBeenCalled();
        expect(assets.preloadSceneAssets).not.toHaveBeenCalled();
        expect(world.getAllEntities()).toEqual([original]);
    });

    it('rejects authored cycles even when virtual layout variants are omitted', async () => {
        const scene = {
            version: 4, name: 'Cyclic alternate layout', entities: [
                { id: 1, prefab: REF, parent: 2, added: [], removed: [],
                    overrides: [{ prefabEntityId: 'root', type: 'metadata_set', metadataKey: 'variant', value: true }] },
                { id: 2, name: 'Layout owner', parent: 1, children: [1], components: [] },
            ],
        } as unknown as SceneData;
        const resolve = vi.fn(async () => turretPrefab());
        await expect(expandScenePrefabs(scene, resolve, { expandVirtual: true })).rejects.toThrow(/parent-cycle/);
        expect(resolve).not.toHaveBeenCalled();
    });

    it('shares source reads across instances and keeps a failed dependency local to this scene read', async () => {
        const prefab = turretPrefab();
        const variant = { ...prefab, entities: [], basePrefab: 'assets/Base.esprefab' };
        const entry = (id: number, ref: string) => ({ id, prefab: ref, parent: null, overrides: [], removed: [], added: [] });
        const scene = { version: 4, name: 'Test', entities: [
            entry(1, 'variant'), entry(2, 'variant'), entry(3, REF), entry(4, REF),
        ] } as unknown as SceneData;
        const load = vi.fn(async (ref: string) => {
            if (ref === 'variant') return variant;
            if (ref === REF) return prefab;
            throw new Error('asset temporarily unavailable');
        });
        const partial = await expandScenePrefabs(scene, load);
        expect(partial.entities.filter(e => e.parent === null).map(e => e.id)).toEqual([3, 4]);
        expect(load.mock.calls.map(([ref]) => ref)).toEqual(['variant', 'assets/Base.esprefab', REF]);
        const restored = await expandScenePrefabs(scene, async ref => ref === 'variant' ? variant : prefab);
        expect(restored.entities.filter(e => e.parent === null).map(e => e.id)).toEqual([1, 2, 3, 4]);
    });

    it('loads inherited mounts after a deep variant chain without counting the inherited layers as mounts', async () => {
        const base = turretPrefab();
        base.entities[2].nestedPrefab = { prefabPath: 'optic', overrides: [] };
        const optic = turretPrefab();
        optic.entities[2].nestedPrefab = { prefabPath: 'lens', overrides: [] };
        const lens = turretPrefab();
        lens.entities[1].name = 'Lens housing';
        const assets = new Map<string, PrefabData>([['base0', base], ['optic', optic], ['lens', lens]]);
        for (let i = 1; i <= 10; i++) {
            assets.set(`base${i}`, { ...base, entities: [], basePrefab: `base${i - 1}` });
        }
        const scene = { version: 4, name: 'Inherited mounts', entities: [
            { id: 1, prefab: 'base10', parent: null, overrides: [], removed: [], added: [] },
        ] } as unknown as SceneData;

        const read = vi.fn(async (ref: string) => assets.get(ref) ?? null);
        const expanded = await expandScenePrefabs(scene, read);
        expect(expanded.entities.some(entity => entity.name === 'Lens housing')).toBe(true);
        expect(read.mock.calls.filter(([ref]) => ref === 'lens')).toHaveLength(1);
    });

    it('ignores mounts replaced by a variant in both editor snapshots and runtime loads', async () => {
        const base = turretPrefab();
        base.entities[2].nestedPrefab = { prefabPath: 'removed-optic', overrides: [] };
        const variant = { ...turretPrefab(), basePrefab: 'base' };
        const assets = new Map([['base', base], ['variant', variant]]);
        const read = vi.fn((ref: string) => assets.get(ref) ?? null);
        const snapshot = capturePrefabSource(variant, read);
        expect([...snapshot.dependencies.keys()]).toEqual(['base']);
        const scene = { version: 4, name: 'Replaced mount', entities: [
            { id: 1, prefab: 'variant', parent: null, overrides: [], removed: [], added: [] },
        ] } as unknown as SceneData;

        const expanded = await expandScenePrefabs(scene, async ref => read(ref));
        expect(expanded.entities.map(entity => entity.name)).toEqual(['Turret', 'Barrel', 'Scope']);
        expect(read).not.toHaveBeenCalledWith('removed-optic');
    });

    it('passes a scene with no prefab instances through unchanged', async () => {
        const scene: SceneData = {
            version: '1.0',
            name: 's',
            entities: [{ id: 1, name: 'A', parent: null, children: [], components: [{ type: 'Transform', data: {} }], visible: true }],
        };
        expect(sceneHasPrefabEntries(scene)).toBe(false);
        const out = await expandScenePrefabs(scene, async () => null);
        expect(out.entities).toHaveLength(1);
        expect(out.entities[0].name).toBe('A');
    });

    // ── loadSceneWithAssets: the play == ship path — a prefab scene spawns into
    //    a real World via the same expansion. ──
    it('loadSceneWithAssets spawns the expanded prefab instance into the World', async () => {
        createMockModule();
        const world = new World();
        const prefab = turretPrefab();
        const scene = {
            version: '1.0',
            name: 's',
            entities: [
                { id: 1, name: 'Ground', parent: null, children: [], components: [{ type: 'Transform', data: {} }], visible: true },
                { id: 2, prefab: REF, parent: null, overrides: [{ prefabEntityId: 'barrel', type: 'name', value: 'BigBarrel' }], added: [], removed: ['scope'] },
            ],
        } as unknown as SceneData;

        const assets = mockAssets({ [REF]: prefab });
        await loadSceneWithAssets(world, scene, { assets });

        expect(assets.acquireTyped).toHaveBeenCalledWith('prefab', REF);
        // Ground + Turret (root) + BigBarrel (barrel); scope removed.
        expect(world.findEntityByName('Ground')).not.toBeNull();
        expect(world.findEntityByName('Turret')).not.toBeNull();
        expect(world.findEntityByName('BigBarrel')).not.toBeNull(); // name override applied
        expect(world.findEntityByName('Scope')).toBeNull(); // removed
    });

    it.skipIf(!HAS_WASM)('keeps prefab sibling order through linked expansion and runtime load', async () => {
        const prefab = turretPrefab();
        prefab.entities[0].children = ['scope', 'barrel'];
        const entry: PrefabInstanceEntry = {
            id: 2, parent: null, prefab: REF, overrides: [], removed: [],
            added: [{ prefabEntityId: 'label', parentId: null, name: 'Label', components: [], visible: true }],
        };
        const scene = { version: 4, name: 'Ordered prefab', entities: [entry] } as unknown as SceneData;
        const expanded = await expandScenePrefabs(scene, async () => prefab);
        const root = expanded.entities.find(entity => entity.id === entry.id)!;
        const childNames = root.children.map(id => expanded.entities.find(entity => entity.id === id)!.name);
        expect(childNames).toEqual(['Scope', 'Barrel', 'Label']);

        const module = await loadWasmModule();
        const registry = new module.Registry();
        const world = new World();
        world.connectCpp(registry, module);
        try {
            const ids = await loadSceneWithAssets(world, scene, { assets: mockAssets({ [REF]: prefab }) });
            const children = world.get(ids.get(entry.id)!, Children).entities;
            expect(children.map(entity => world.get(entity, Name).value)).toEqual(childNames);

            const order = { type: 'children_order', prefabEntityId: 'root', value: ['label', 'barrel', 'scope'] };
            const saved = JSON.parse(JSON.stringify({ ...scene, entities: [{ ...entry, overrides: [order] }] })) as SceneData;
            const updated = await loadSceneWithAssets(world, saved, { assets: mockAssets({ [REF]: prefab }) });
            expect(world.get(updated.get(entry.id)!, Children).entities.map(entity => world.get(entity, Name).value))
                .toEqual(['Label', 'Barrel', 'Scope']);
        } finally {
            world.disconnectCpp();
            registry.delete();
        }
    });

    it('does not allocate prefab members over IDs referenced outside the scene document', async () => {
        createMockModule();
        const world = new World();
        const Links = defineComponent('StreamedPrefabLinks', { targets: [0] }, { entityFields: ['targets'] });
        const first = world.spawn(), second = world.spawn(), reserved = world.spawn();
        const scene = { version: 4, name: 'cell', entities: [{
            id: 1, prefab: REF, parent: null, added: [], removed: [], overrides: [{
                prefabEntityId: 'root', type: 'component_added',
                componentData: { type: 'StreamedPrefabLinks', data: { targets: [2, 3, 'barrel', 0] } },
            }],
        }] } as unknown as SceneData;
        const instances = await loadSceneWithAssets(world, scene, {
            assets: mockAssets({ [REF]: turretPrefab() }), externalEntities: new Map([[2, first], [3, second], [4, reserved]]),
        });
        expect(world.get(instances.get(1)!, Links).targets).toEqual([first, second, world.findEntityByName('Barrel'), 0]);
        expect(instances.has(2)).toBe(false);
        expect(instances.has(3)).toBe(false);
        expect(instances.has(4)).toBe(false);
    });

    // ── extractPrefab: live subtree → a new prefab asset (the authoring path). ──
    it('extractPrefab builds a PrefabData from a subtree (root first, minted ids, detached, deep-cloned)', () => {
        const subtree: ExtractEntity[] = [
            { id: 10, name: 'Turret', parent: 5 /* external scene parent */, children: [11, 12], components: [{ type: 'Transform', data: { position: { x: 3, y: 4, z: 0 } } }], visible: true },
            { id: 11, name: 'Barrel', parent: 10, children: [], components: [{ type: 'Sprite', data: {} }], visible: true },
            { id: 12, name: 'Scope', parent: 10, children: [], components: [], visible: false },
        ];
        // Inject a deterministic id generator so the test can pin identity; the
        // editor uses the default (crypto.randomUUID) for globally-unique ids.
        let n = 0;
        const prefab = extractPrefab(subtree, 10, 'Turret', () => String(n++));

        expect(prefab.name).toBe('Turret');
        expect(prefab.rootEntityId).toBe('0');
        const root = prefab.entities[0];
        expect(root.prefabEntityId).toBe('0');
        expect(root.name).toBe('Turret');
        expect(root.parent).toBeNull(); // detached from the scene parent (5)
        expect(root.children).toHaveLength(2);
        const barrel = prefab.entities.find((e) => e.name === 'Barrel')!;
        expect(barrel.parent).toBe('0'); // remapped within the subtree
        expect(prefab.entities.find((e) => e.name === 'Scope')!.visible).toBe(false);

        // Components are deep-cloned — mutating the source doesn't leak in.
        (subtree[0].components[0].data.position as { x: number }).x = 999;
        expect((root.components[0].data.position as { x: number }).x).toBe(3);
    });

    it('extractPrefab mints a fresh UUID per entity by default (globally-unique identity)', () => {
        const subtree: ExtractEntity[] = [
            { id: 10, name: 'Turret', parent: null, children: [11], components: [], visible: true },
            { id: 11, name: 'Barrel', parent: 10, children: [], components: [], visible: true },
        ];
        const prefab = extractPrefab(subtree, 10, 'Turret');
        const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        for (const e of prefab.entities) expect(e.prefabEntityId).toMatch(UUID);
        expect(prefab.rootEntityId).toBe(prefab.entities[0].prefabEntityId);
        // Two extractions never share an id (the old String(i) counter would).
        const other = extractPrefab(subtree, 10, 'Turret');
        const ids = new Set([...prefab.entities, ...other.entities].map((e) => e.prefabEntityId));
        expect(ids.size).toBe(4);
    });

    // Prefab Mode saves through this; without metadata a root's `deferred` mark was lost on every save.
    it('extractPrefab keeps each entity\'s metadata, and a flatten reads it back', () => {
        const subtree: ExtractEntity[] = [
            { id: 10, name: 'Room', parent: null, children: [11], components: [], visible: true, metadata: { deferred: true } },
            { id: 11, name: 'Chair', parent: 10, children: [], components: [], visible: true, metadata: {} },
        ];
        const prefab = extractPrefab(subtree, 10, 'Room');
        expect(prefab.entities[0].metadata).toEqual({ deferred: true });
        expect(prefab.entities[1]).not.toHaveProperty('metadata');
        let nid = 100;
        const { entities, rootId } = flattenPrefab(prefab, [], { allocateId: () => nid++, loadPrefab: () => null });
        expect(entities.find((e) => e.id === rootId)!.metadata).toEqual({ deferred: true });
    });

    it('extract → flatten round-trips: a created prefab instantiates back to the same entities', () => {
        const subtree: ExtractEntity[] = [
            { id: 10, name: 'Turret', parent: null, children: [11], components: [{ type: 'Transform', data: { position: { x: 1, y: 2, z: 0 } } }], visible: true },
            { id: 11, name: 'Barrel', parent: 10, children: [], components: [{ type: 'Sprite', data: {} }], visible: true },
        ];
        const prefab = extractPrefab(subtree, 10, 'Turret');
        let nid = 100;
        const { entities, rootId } = flattenPrefab(prefab, [], { allocateId: () => nid++, loadPrefab: () => null });
        expect(entities).toHaveLength(2);
        expect(entities.find((e) => e.id === rootId)!.name).toBe('Turret');
        expect(entities.find((e) => e.name === 'Barrel')!.parent).toBe(rootId);
    });

    // ── External entity refs: cleared on extract (never dangle), reportable. ──
    it('extractPrefab remaps in-subtree entity refs and clears external ones', () => {
        defineComponent('Chaser', { target: 0 }, { entityFields: ['target'] });
        const subtree: ExtractEntity[] = [
            // root chases the in-subtree child; child chases an external scene entity (99).
            { id: 10, name: 'Root', parent: null, children: [11], components: [{ type: 'Chaser', data: { target: 11 } }], visible: true },
            { id: 11, name: 'Child', parent: 10, children: [], components: [{ type: 'Chaser', data: { target: 99 } }], visible: true },
        ];
        const prefab = extractPrefab(subtree, 10, 'Squad', (() => { let n = 0; return () => String(n++); })());
        const root = prefab.entities.find((e) => e.name === 'Root')!;
        const child = prefab.entities.find((e) => e.name === 'Child')!;
        // In-subtree ref → the child's prefab-local id ('1'); external ref → cleared.
        expect(root.components[0].data.target).toBe('1');
        expect(child.components[0].data.target).toBe(INVALID_ENTITY);
    });

    it('collectExternalEntityRefs reports only out-of-subtree refs', () => {
        defineComponent('Chaser', { target: 0 }, { entityFields: ['target'] });
        const subtree: ExtractEntity[] = [
            { id: 10, name: 'Root', parent: null, children: [11], components: [{ type: 'Chaser', data: { target: 11 } }], visible: true },
            { id: 11, name: 'Child', parent: 10, children: [], components: [{ type: 'Chaser', data: { target: 99 } }], visible: true },
        ];
        const external = collectExternalEntityRefs(subtree);
        expect(external).toEqual([{ entityId: 11, componentType: 'Chaser', field: 'target', target: 99 }]);
    });

    // ExposeRef: a prefab leaves an external ref UNBOUND, and an instance binds it
    // to a scene entity outside the instance. That binding must survive save (collapse)
    // + load (expand) as a plain override carrying the target's stable scene id.
    it('an instance binding of an exposed entity-ref to an external scene entity round-trips', () => {
        defineComponent('Chaser', { target: 0 }, { entityFields: ['target'] });
        const base: PrefabData = {
            version: '2', name: 'Linker', rootEntityId: '0',
            entities: [
                { prefabEntityId: '0', name: 'Linker', parent: null, children: [], visible: true,
                  components: [{ type: 'Chaser', data: { target: INVALID_ENTITY } }] },
            ],
        };
        // The live instance has its exposed ref bound to scene entity 99 (outside the instance).
        const instance: ProcessedEntity[] = [
            { id: 5, prefabEntityId: '0', name: 'Linker', parent: null, children: [], visible: true,
              components: [{ type: 'Chaser', data: { target: 99 } }] },
        ];
        const delta = collapseInstance(base, '@uuid:linker', instance);
        // Captured verbatim — a raw scene id, NOT normalised to a prefab-local id.
        expect(delta.overrides).toEqual([
            { prefabEntityId: '0', type: 'property', componentType: 'Chaser', propertyName: 'target', value: 99 },
        ]);
        // Expand restores the binding — the instance still points at scene entity 99.
        let n = 100;
        const { entities } = expandInstance(base, delta, () => n++);
        const linker = entities.find((e) => e.prefabEntityId === '0')!;
        expect((linker.components.find((c) => c.type === 'Chaser')!.data as { target: number }).target).toBe(99);
    });

    it('loadSceneData (sync) skips prefab entries without throwing', () => {
        createMockModule();
        const world = new World();
        const scene = {
            version: '1.0',
            name: 's',
            entities: [
                { id: 1, name: 'Ground', parent: null, children: [], components: [{ type: 'Transform', data: {} }], visible: true },
                { id: 2, prefab: REF, parent: null, overrides: [], added: [], removed: [] },
            ],
        } as unknown as SceneData;

        const map = expect(() => loadSceneData(world, scene)).not.toThrow();
        void map;
        expect(world.findEntityByName('Ground')).not.toBeNull();
        // The prefab entry is not spawnable synchronously — it is skipped.
        expect(world.findEntityByName('Turret')).toBeNull();
    });
});
