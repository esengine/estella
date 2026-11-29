// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * Rigor suite for the prefab data model:
 *   - UUID identity + legacy migration round-trip
 *   - Per-entity metadata through flatten + overrides
 *   - Variant additions (new entities contributed by variant)
 *   - diffAgainstSource inverse of applyOverrides
 *   - validateOverrides catches stale refs
 *   - parent/children consistency invariant
 *   - O(N+M) override application (correctness under bucketed path)
 *
 * Covers the gaps flagged during the editor-readiness audit. Numeric-id
 * existing tests stay in `prefab.test.ts`; this file targets the new
 * surface introduced for editor authoring.
 */

import { describe, it, expect, vi } from 'vitest';
import type { PrefabData, PrefabOverride, ProcessedEntity } from '../src/prefab';
import {
    migratePrefabData,
    diffAgainstSource,
    validateOverrides,
    PREFAB_FORMAT_VERSION,
} from '../src/prefab';
import {
    flattenPrefab,
    bucketOverridesByEntity,
    expandInstance,
    collapseInstance,
    rebuildChildren,
    applyDeltaToSource,
    validatePrefab,
} from '../src/prefab/index';
import type { FlattenContext, PrefabInstanceDelta } from '../src/prefab/index';
import { createPrefabSourceReader } from '../src/prefab/source';
import { defineComponent } from '../src/ecs/component';

// ─── Shared fixtures for hierarchical-address / structural-deletion suites ───

/** A tiny 2-entity prefab: root '0' + child '1' (ids two prefabs will reuse). */
function leafPrefab(name: string): PrefabData {
    return {
        version: PREFAB_FORMAT_VERSION,
        name,
        rootEntityId: '0',
        entities: [
            { prefabEntityId: '0', name: `${name}Root`, parent: null, children: ['1'], components: [{ type: 'Transform', data: { x: 0 } }], visible: true },
            { prefabEntityId: '1', name: `${name}Child`, parent: '0', children: [], components: [], visible: true },
        ],
    };
}

/** An outer prefab mounting `slots` as nested-prefab children under its root. */
function shipWithSlots(slots: Array<{ id: string; path: string }>): PrefabData {
    return {
        version: PREFAB_FORMAT_VERSION,
        name: 'Ship',
        rootEntityId: 'ship',
        entities: [
            { prefabEntityId: 'ship', name: 'Ship', parent: null, children: slots.map((s) => s.id), components: [], visible: true },
            ...slots.map((s) => ({
                prefabEntityId: s.id, name: `Slot_${s.id}`, parent: 'ship', children: [], components: [], visible: true,
                nestedPrefab: { prefabPath: s.path, overrides: [] },
            })),
        ],
    };
}

function ctxWith(prefabs: Record<string, PrefabData>): FlattenContext {
    let n = 0;
    return { allocateId: () => n++, loadPrefab: (p) => prefabs[p] ?? null, visited: new Set() };
}
const loaderFor = (prefabs: Record<string, PrefabData>) => (p: string) => prefabs[p] ?? null;

function uuidPrefab(): PrefabData {
    return {
        version: PREFAB_FORMAT_VERSION,
        name: 'Hero',
        rootEntityId: 'root',
        entities: [
            {
                prefabEntityId: 'root',
                name: 'Hero',
                parent: null,
                children: ['weapon'],
                components: [
                    { type: 'Transform', data: { x: 0, y: 0 } },
                    { type: 'Sprite', data: { texture: 'hero.png', color: 'white' } },
                ],
                visible: true,
                metadata: { 'asset:Sprite.texture': 'uuid-hero-png' },
            },
            {
                prefabEntityId: 'weapon',
                name: 'Weapon',
                parent: 'root',
                children: [],
                components: [
                    { type: 'Sprite', data: { texture: 'sword.png' } },
                ],
                visible: true,
            },
        ],
    };
}

function freshCtx(): FlattenContext {
    let n = 0;
    return {
        allocateId: () => n++,
        loadPrefab: () => null,
        visited: new Set(),
    };
}

// ─── Migration + round-trip ────────────────────────────────────

describe('migratePrefabData', () => {
    it('upgrades numeric ids to strings and preserves cross-references', () => {
        const legacy = {
            version: '1.0',
            name: 'Legacy',
            rootEntityId: 0,
            entities: [
                {
                    prefabEntityId: 0,
                    name: 'Root',
                    parent: null,
                    children: [1],
                    components: [],
                    visible: true,
                },
                {
                    prefabEntityId: 1,
                    name: 'Child',
                    parent: 0,
                    children: [],
                    components: [],
                    visible: true,
                },
            ],
            overrides: [
                { prefabEntityId: 1, type: 'name', value: 'Renamed' },
            ],
        };

        const { data, migrated, fromVersion, toVersion } = migratePrefabData(legacy);
        expect(migrated).toBe(true);
        expect(fromVersion).toBe('1.0');
        expect(toVersion).toBe(PREFAB_FORMAT_VERSION);
        expect(data.rootEntityId).toBe('0');
        expect(data.entities[0].prefabEntityId).toBe('0');
        expect(data.entities[0].children).toEqual(['1']);
        expect(data.entities[1].parent).toBe('0');
        expect(data.overrides![0].prefabEntityId).toBe('1');
    });

    it('is idempotent on already-migrated data', () => {
        const current = uuidPrefab();
        const { data, migrated } = migratePrefabData(current);
        expect(migrated).toBe(false);
        expect(data).toBe(current);
    });

    it('keeps legacy component records private across repeated reads and edits', async () => {
        const raw = {
            version: '1.0', name: 'Lamp', rootEntityId: 0,
            entities: [{ prefabEntityId: 0, name: 'Lamp', parent: null, children: [], visible: true,
                components: [{ type: 'Light2D', data: { intensity: 2, color: { r: 1 } } }],
                metadata: { preview: { visible: true } },
            }],
            overrides: [{ prefabEntityId: 0, type: 'property', componentType: 'Light2D', propertyName: 'color', value: { r: 0.5 } }],
        };
        const original = structuredClone(raw);
        const first = await createPrefabSourceReader(async () => raw).readDocument('lamp.esprefab');
        expect(raw).toEqual(original);
        expect(first.entities[0].components[0].type).toBe('Light');
        (first.entities[0].components[0].data.color as { r: number }).r = 0;
        (first.entities[0].metadata!.preview as { visible: boolean }).visible = false;
        (first.overrides![0].value as { r: number }).r = 0;

        const second = await createPrefabSourceReader(async () => raw).readDocument('lamp.esprefab');
        expect(second.entities[0].components[0].data).toEqual({ intensity: 2, color: { r: 1 } });
        expect(second.entities[0].metadata).toEqual({ preview: { visible: true } });
        expect(second.overrides![0].value).toEqual({ r: 0.5 });
        expect(raw).toEqual(original);
    });

    it('migrates numeric targets inside a nested override even if the owning file has string ids', async () => {
        const outer = {
            version: PREFAB_FORMAT_VERSION, name: 'Outer', rootEntityId: 'slot',
            entities: [{ prefabEntityId: 'slot', name: 'Slot', parent: null, children: [], components: [], visible: true,
                nestedPrefab: { prefabPath: 'inner.esprefab', overrides: [{ prefabEntityId: 0, type: 'name', value: 'Mounted' }] },
            }],
        };
        const inner = {
            version: '1.0', name: 'Inner', rootEntityId: 0,
            entities: [{ prefabEntityId: 0, name: 'Inner', parent: null, children: [], components: [], visible: true }],
        };
        const original = structuredClone(outer);
        const { prefab, dependencies } = await createPrefabSourceReader(async path =>
            path === 'outer.esprefab' ? outer : inner).readSource('outer.esprefab');
        expect(prefab.entities[0].nestedPrefab!.overrides[0].prefabEntityId).toBe('0');
        expect(flattenPrefab(prefab, [], { ...freshCtx(), loadPrefab: path => dependencies.get(path) ?? null })
            .entities[0].name).toBe('Mounted');
        expect(outer).toEqual(original);
    });

    it('upgrades a stale-version file even when its ids are already strings', () => {
        const staleButStringIds = {
            version: '1.0',
            name: 'Stale',
            rootEntityId: '0',
            entities: [{ prefabEntityId: '0', name: 'R', parent: null, children: [], components: [], visible: true }],
        };
        const { data, migrated, toVersion } = migratePrefabData(staleButStringIds);
        expect(migrated).toBe(true);
        expect(toVersion).toBe(PREFAB_FORMAT_VERSION);
        expect(data.version).toBe(PREFAB_FORMAT_VERSION);
        expect(data.rootEntityId).toBe('0'); // string ids preserved, not re-numbered
        expect(data.entities[0].prefabEntityId).toBe('0');
    });

    it('round-trips through JSON without drift', () => {
        const original = uuidPrefab();
        const serialized = JSON.stringify(original);
        const parsed = JSON.parse(serialized);
        const { data } = migratePrefabData(parsed);
        const reSerialized = JSON.stringify(data);
        // parsed path → migrate-no-op → re-stringify must equal original
        expect(JSON.parse(reSerialized)).toEqual(original);
    });

    it('throws on shapes that are not prefab data', () => {
        expect(() => migratePrefabData(null)).toThrow(/must be an object/);
        expect(() => migratePrefabData({})).toThrow(/entities/);
        expect(() => migratePrefabData({ entities: [], rootEntityId: null })).toThrow(
            /rootEntityId/,
        );
    });
});

// ─── Metadata carries through flatten ─────────────────────────

describe('prefab metadata', () => {
    it('flatten preserves per-entity metadata on ProcessedEntity', () => {
        const { entities } = flattenPrefab(uuidPrefab(), [], freshCtx());
        const root = entities.find(e => e.prefabEntityId === 'root');
        expect(root?.metadata).toEqual({ 'asset:Sprite.texture': 'uuid-hero-png' });
    });

    it('metadata_set override adds a new key to an entity without existing metadata', () => {
        const prefab = uuidPrefab();
        const overrides: PrefabOverride[] = [
            { prefabEntityId: 'weapon', type: 'metadata_set', metadataKey: 'debug:autoSpin', value: true },
        ];
        const { entities } = flattenPrefab(prefab, overrides, freshCtx());
        const weapon = entities.find(e => e.prefabEntityId === 'weapon');
        expect(weapon?.metadata).toEqual({ 'debug:autoSpin': true });
    });

    it('metadata_set override replaces an existing key', () => {
        const prefab = uuidPrefab();
        const overrides: PrefabOverride[] = [
            {
                prefabEntityId: 'root',
                type: 'metadata_set',
                metadataKey: 'asset:Sprite.texture',
                value: 'uuid-different',
            },
        ];
        const { entities } = flattenPrefab(prefab, overrides, freshCtx());
        const root = entities.find(e => e.prefabEntityId === 'root');
        expect(root?.metadata?.['asset:Sprite.texture']).toBe('uuid-different');
    });

    it('metadata_removed drops the key and clears the object when empty', () => {
        const prefab = uuidPrefab();
        const overrides: PrefabOverride[] = [
            { prefabEntityId: 'root', type: 'metadata_removed', metadataKey: 'asset:Sprite.texture' },
        ];
        const { entities } = flattenPrefab(prefab, overrides, freshCtx());
        const root = entities.find(e => e.prefabEntityId === 'root');
        expect(root?.metadata).toBeUndefined();
    });

    it('cloneMetadata is deep (mutating the source does not leak into flatten result)', () => {
        const prefab = uuidPrefab();
        const original = prefab.entities[0].metadata!['asset:Sprite.texture'];
        const { entities } = flattenPrefab(prefab, [], freshCtx());
        prefab.entities[0].metadata!['asset:Sprite.texture'] = 'MUTATED';
        const root = entities.find(e => e.prefabEntityId === 'root');
        expect(root?.metadata?.['asset:Sprite.texture']).toBe(original);
    });
});

// ─── Variant additions ────────────────────────────────────────

describe('variant additions', () => {
    it.each(['standalone', 'base', 'variant', 'inherited variant'] as const)(
        'rejects duplicate authored ids (%s) before allocating instance ids', source => {
            const base = uuidPrefab();
            const variant: PrefabData = { ...base, name: 'Variant', basePrefab: 'base', entities: [] };
            const leaf: PrefabData = { ...variant, name: 'Leaf', basePrefab: 'variant' };
            const damaged = source === 'standalone' || source === 'base' ? base : variant;
            const weapon = base.entities[1];
            damaged.entities.push(weapon, { ...weapon, name: 'Duplicate weapon' });
            const input = source === 'standalone' ? base : source === 'inherited variant' ? leaf : variant;
            const allocateId = vi.fn(() => 1);
            const visited = new Set(['outer']);
            expect(() => flattenPrefab(input, [], { allocateId, visited, loadPrefab: loaderFor({ base, variant }) }))
                .toThrow(`Prefab "${damaged.name}" entity id "weapon" appears more than once`);
            expect(allocateId).not.toHaveBeenCalled();
            expect(visited).toEqual(new Set(['outer']));
        },
    );

    it('variant entities with new ids get added to base with parent wiring', () => {
        const base = uuidPrefab();
        const variant: PrefabData = {
            version: PREFAB_FORMAT_VERSION,
            name: 'HeroWithShield',
            rootEntityId: 'root',
            basePrefab: 'base.esprefab',
            entities: [
                {
                    prefabEntityId: 'shield',
                    name: 'Shield',
                    parent: 'root',
                    children: [],
                    components: [{ type: 'Sprite', data: { texture: 'shield.png' } }],
                    visible: true,
                },
            ],
        };
        const ctx: FlattenContext = {
            allocateId: (() => { let n = 0; return () => n++; })(),
            loadPrefab: (path) => path === 'base.esprefab' ? base : null,
            visited: new Set(),
        };
        const { entities } = flattenPrefab(variant, [], ctx);
        expect(entities.some(e => e.prefabEntityId === 'shield')).toBe(true);
        expect(entities.some(e => e.prefabEntityId === 'weapon')).toBe(true);
        expect(entities.some(e => e.prefabEntityId === 'root')).toBe(true);

        // Shield must be a child of root in the runtime tree.
        const root = entities.find(e => e.prefabEntityId === 'root')!;
        const shield = entities.find(e => e.prefabEntityId === 'shield')!;
        expect(root.children).toContain(shield.id);
    });

    it('rejects variant additions with unknown parent', () => {
        const base = uuidPrefab();
        const variant: PrefabData = {
            version: PREFAB_FORMAT_VERSION,
            name: 'Broken',
            rootEntityId: 'root',
            basePrefab: 'base.esprefab',
            entities: [
                {
                    prefabEntityId: 'floater',
                    name: 'Floater',
                    parent: 'ghost',
                    children: [],
                    components: [],
                    visible: true,
                },
            ],
        };
        const ctx: FlattenContext = {
            allocateId: (() => { let n = 0; return () => n++; })(),
            loadPrefab: (path) => path === 'base.esprefab' ? base : null,
            visited: new Set(),
        };
        expect(() => flattenPrefab(variant, [], ctx)).toThrow(/parent "ghost" not found/);
    });

    it('variant entry with a known id replaces the base authored data', () => {
        const base = uuidPrefab();
        const variant: PrefabData = {
            version: PREFAB_FORMAT_VERSION,
            name: 'HeroReskin',
            rootEntityId: 'root',
            basePrefab: 'base.esprefab',
            entities: [
                {
                    prefabEntityId: 'weapon',
                    name: 'BigWeapon',
                    parent: 'root',
                    children: [],
                    components: [{ type: 'Sprite', data: { texture: 'greatsword.png' } }],
                    visible: true,
                },
            ],
        };
        const ctx: FlattenContext = {
            allocateId: (() => { let n = 0; return () => n++; })(),
            loadPrefab: (path) => path === 'base.esprefab' ? base : null,
            visited: new Set(),
        };
        const { entities } = flattenPrefab(variant, [], ctx);
        const weapon = entities.find(e => e.prefabEntityId === 'weapon')!;
        expect(weapon.name).toBe('BigWeapon');
        expect(weapon.components[0].data['texture']).toBe('greatsword.png');
    });

    it('rejects variants whose rootEntityId disagrees with base', () => {
        const base = uuidPrefab();
        const variant: PrefabData = {
            version: PREFAB_FORMAT_VERSION,
            name: 'BadVariant',
            rootEntityId: 'different-root',
            basePrefab: 'base.esprefab',
            entities: [],
        };
        const ctx: FlattenContext = {
            allocateId: (() => { let n = 0; return () => n++; })(),
            loadPrefab: (path) => path === 'base.esprefab' ? base : null,
            visited: new Set(),
        };
        expect(() => flattenPrefab(variant, [], ctx)).toThrow(/rootEntityId/);
    });
});

// ─── Parent/children invariant ────────────────────────────────

describe('parent/children consistency', () => {
    it('throws when a child points at a missing entity', () => {
        const broken: PrefabData = {
            version: PREFAB_FORMAT_VERSION,
            name: 'Broken',
            rootEntityId: 'root',
            entities: [
                {
                    prefabEntityId: 'root',
                    name: 'Root',
                    parent: null,
                    children: ['phantom'],
                    components: [],
                    visible: true,
                },
            ],
        };
        expect(() => flattenPrefab(broken, [], freshCtx())).toThrow(/child "phantom" which does not exist/);
    });

    it('throws when a parent pointer disagrees with children lists', () => {
        const broken: PrefabData = {
            version: PREFAB_FORMAT_VERSION,
            name: 'Broken',
            rootEntityId: 'root',
            entities: [
                {
                    prefabEntityId: 'root',
                    name: 'Root',
                    parent: null,
                    children: [],
                    components: [],
                    visible: true,
                },
                {
                    prefabEntityId: 'orphan',
                    name: 'Orphan',
                    parent: 'root',
                    children: [],
                    components: [],
                    visible: true,
                },
            ],
        };
        expect(() => flattenPrefab(broken, [], freshCtx())).toThrow(
            /parent's children list does not contain it/,
        );
    });
});

// ─── diffAgainstSource ─────────────────────────────────────────

describe('diffAgainstSource', () => {
    function cloneForInstance(prefab: PrefabData): ProcessedEntity[] {
        // Runtime ids in entity order; carry the source's parent topology so the
        // diff isolates the field under test (a null-parent fixture would now
        // spuriously trip the structural re-parent diff).
        const idByPid = new Map<string, number>();
        prefab.entities.forEach((e, i) => idByPid.set(e.prefabEntityId, i));
        return prefab.entities.map((e, i) => {
            const out: ProcessedEntity = {
                id: i,
                prefabEntityId: e.prefabEntityId,
                name: e.name,
                parent: e.parent != null ? (idByPid.get(e.parent) ?? null) : null,
                children: [],
                components: e.components.map(c => ({
                    type: c.type,
                    data: { ...c.data },
                })),
                visible: e.visible,
            };
            if (e.metadata) out.metadata = { ...e.metadata };
            return out;
        });
    }

    it('returns an empty override list when instance equals source', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        const result = diffAgainstSource(prefab, instance);
        expect(result.overrides).toEqual([]);
        expect(result.untracked).toEqual([]);
        expect(result.orphanedSourceIds).toEqual([]);
    });

    it('emits property override for changed field', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        instance[0].components[0].data = { x: 50, y: 0 };
        const { overrides } = diffAgainstSource(prefab, instance);
        expect(overrides).toContainEqual({
            prefabEntityId: 'root',
            type: 'property',
            componentType: 'Transform',
            propertyName: 'x',
            value: 50,
        });
    });

    // The trap: `JSON.stringify(undefined)` is `undefined`, so diffing a key only
    // the source carries threw `"undefined" is not valid JSON` out of save, for
    // good. A re-imported model an open scene instances is the path there.
    it('inherits a source key the instance does not carry, rather than throwing', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        delete (instance[0].components[1].data as Record<string, unknown>).color;
        const { overrides } = diffAgainstSource(prefab, instance);
        expect(overrides).toEqual([]);
    });

    it('still emits a property override for a key only the instance carries', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        (instance[0].components[1].data as Record<string, unknown>).flipX = true;
        const { overrides } = diffAgainstSource(prefab, instance);
        expect(overrides).toContainEqual({
            prefabEntityId: 'root',
            type: 'property',
            componentType: 'Sprite',
            propertyName: 'flipX',
            value: true,
        });
    });

    it('compares own JSON fields and keeps baseline order before instance additions', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        prefab.entities[0].components[0].data = JSON.parse('{"y":1,"x":2,"constructor":"kept"}');
        instance[0].components[0].data = JSON.parse('{"extra":true,"x":5,"y":3,"__proto__":{"label":"own data"}}');
        const { overrides } = diffAgainstSource(prefab, instance);
        expect(overrides.map(override => [override.propertyName, override.value])).toEqual([
            ['y', 3], ['x', 5], ['extra', true], ['__proto__', { label: 'own data' }],
        ]);
    });

    it('emits component_added for new component and component_removed for missing one', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        instance[0].components.push({ type: 'Velocity', data: { linear: { x: 1, y: 0, z: 0 } } });
        instance[0].components = instance[0].components.filter(c => c.type !== 'Sprite');
        const { overrides } = diffAgainstSource(prefab, instance);
        expect(overrides).toContainEqual(
            expect.objectContaining({ type: 'component_added', componentData: expect.objectContaining({ type: 'Velocity' }) }),
        );
        expect(overrides).toContainEqual({
            prefabEntityId: 'root',
            type: 'component_removed',
            componentType: 'Sprite',
        });
    });

    it('emits name + visibility overrides', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        instance[0].name = 'Hero#42';
        instance[1].visible = false;
        const { overrides } = diffAgainstSource(prefab, instance);
        expect(overrides).toContainEqual({ prefabEntityId: 'root', type: 'name', value: 'Hero#42' });
        expect(overrides).toContainEqual({ prefabEntityId: 'weapon', type: 'visibility', value: false });
    });

    it('emits metadata_set for new/changed and metadata_removed for dropped keys', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        // Change existing key
        instance[0].metadata!['asset:Sprite.texture'] = 'uuid-different';
        // Add new key
        instance[0].metadata!['debug:autoSpin'] = true;
        // Drop on weapon (wasn't there) — no diff expected
        const { overrides } = diffAgainstSource(prefab, instance);
        expect(overrides).toContainEqual({
            prefabEntityId: 'root',
            type: 'metadata_set',
            metadataKey: 'asset:Sprite.texture',
            value: 'uuid-different',
        });
        expect(overrides).toContainEqual({
            prefabEntityId: 'root',
            type: 'metadata_set',
            metadataKey: 'debug:autoSpin',
            value: true,
        });
    });

    it('honours ignoreMetadataKeys', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        instance[0].metadata!['prefab:source'] = '@uuid:abc';
        const { overrides } = diffAgainstSource(prefab, instance, {
            ignoreMetadataKeys: ['prefab:source'],
        });
        expect(overrides).toEqual([]);
    });

    it('reports untracked entities and orphaned source ids', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        instance.push({
            id: 99,
            prefabEntityId: 'new-entity',
            name: 'Adhoc',
            parent: null,
            children: [],
            components: [],
            visible: true,
        });
        instance.shift(); // drop the root so it's orphaned from source POV
        const { untracked, orphanedSourceIds } = diffAgainstSource(prefab, instance);
        expect(untracked.map(e => e.prefabEntityId)).toEqual(['new-entity']);
        expect(orphanedSourceIds).toContain('root');
    });

    it('round-trip: applyOverrides(flatten(source), diffAgainstSource(source, instance)) reproduces instance', () => {
        const prefab = uuidPrefab();
        const instance = cloneForInstance(prefab);
        instance[0].name = 'Modified';
        instance[0].components[0].data = { x: 99, y: 0 };
        instance[1].visible = false;
        if (!instance[1].metadata) instance[1].metadata = {};
        instance[1].metadata['custom'] = 42;

        const { overrides } = diffAgainstSource(prefab, instance);

        const { entities: reflattened } = flattenPrefab(prefab, overrides, freshCtx());
        const reRoot = reflattened.find(e => e.prefabEntityId === 'root')!;
        const reWeapon = reflattened.find(e => e.prefabEntityId === 'weapon')!;
        expect(reRoot.name).toBe('Modified');
        expect(reRoot.components.find(c => c.type === 'Transform')?.data).toEqual({ x: 99, y: 0 });
        expect(reWeapon.visible).toBe(false);
        expect(reWeapon.metadata?.['custom']).toBe(42);
    });
});

// ─── validateOverrides ────────────────────────────────────────

describe('validateOverrides', () => {
    it('keeps resolved, missing, and unavailable targets distinct across shared prefab instances', () => {
        const child = uuidPrefab();
        const parent = uuidPrefab();
        parent.entities[0].nestedPrefab = {
            prefabPath: 'shared.esprefab',
            overrides: [{ prefabEntityId: 'absent', type: 'name', value: 'Renamed' }],
        };
        parent.entities[1].nestedPrefab = { prefabPath: 'shared.esprefab', overrides: [] };
        child.entities[1].nestedPrefab = { prefabPath: 'unavailable.esprefab', overrides: [] };
        const available = { prefabEntityId: 'root/weapon', type: 'name', value: 'Found' } as const;
        const missing = { prefabEntityId: 'weapon/absent', type: 'name', value: 'Missing' } as const;
        const unavailable = { prefabEntityId: 'root/weapon/unknown', type: 'name', value: 'Deferred' } as const;
        const options = {
            instanceOverrides: [available, missing, unavailable],
            loadPrefab: (path: string) => path === 'shared.esprefab' ? child : null,
        };
        const { stale } = validateOverrides(parent, options);

        expect(stale.map(({ override, site, nestedAt }) => [override.prefabEntityId, site, nestedAt])).toEqual([
            ['weapon/absent', 'instance', undefined],
            ['absent', 'nested', 'root'],
        ]);
        expect(validatePrefab(parent, options).filter(d => d.code === 'stale-override').map(d => d.entityId))
            .toEqual(['weapon/absent', 'absent']);
    });

    it('preserves duplicate-id findings and target order when an index is reused', () => {
        const child = uuidPrefab();
        child.entities.push({ ...child.entities[1], components: [] });
        const property = { type: 'property', componentType: 'Sprite', propertyName: 'color', value: 'Blue' } as const;
        const nestedEdit = { ...property, prefabEntityId: 'weapon' };
        const parent = uuidPrefab();
        parent.entities[0].nestedPrefab = { prefabPath: 'shared.esprefab', overrides: [nestedEdit] };
        const instanceEdit = { ...property, prefabEntityId: 'root/weapon' };
        const { stale } = validateOverrides(parent, {
            instanceOverrides: [instanceEdit, instanceEdit, instanceEdit],
            loadPrefab: () => child,
        });

        expect(validateOverrides(child).duplicateIds).toEqual(['weapon']);
        expect(stale.map(({ override, site }) => [override, site])).toEqual([[nestedEdit, 'nested']]);
    });

    it('returns empty when all overrides resolve', () => {
        const prefab = uuidPrefab();
        const { stale, orphanedChildren } = validateOverrides(prefab, {
            instanceOverrides: [
                { prefabEntityId: 'root', type: 'name', value: 'X' },
                { prefabEntityId: 'weapon', type: 'visibility', value: false },
            ],
        });
        expect(stale).toEqual([]);
        expect(orphanedChildren).toEqual([]);
    });

    it('flags override pointing at missing entity', () => {
        const prefab = uuidPrefab();
        const { stale } = validateOverrides(prefab, {
            instanceOverrides: [
                { prefabEntityId: 'ghost', type: 'name', value: 'X' },
            ],
        });
        expect(stale).toHaveLength(1);
        expect(stale[0].reason).toMatch(/entity "ghost" not found/);
    });

    it('flags property override for component not present on entity', () => {
        const prefab = uuidPrefab();
        const { stale } = validateOverrides(prefab, {
            instanceOverrides: [
                {
                    prefabEntityId: 'weapon',
                    type: 'property',
                    componentType: 'Physics',
                    propertyName: 'mass',
                    value: 1,
                },
            ],
        });
        expect(stale[0].reason).toMatch(/component "Physics" not present/);
    });

    it('flags metadata_removed when key is not present', () => {
        const prefab = uuidPrefab();
        const { stale } = validateOverrides(prefab, {
            instanceOverrides: [
                { prefabEntityId: 'weapon', type: 'metadata_removed', metadataKey: 'does-not-exist' },
            ],
        });
        expect(stale[0].reason).toMatch(/metadata key "does-not-exist" not present/);
    });

    it('walks nested prefab overrides when a loader is supplied', () => {
        const nested: PrefabData = {
            version: PREFAB_FORMAT_VERSION,
            name: 'Nested',
            rootEntityId: 'n-root',
            entities: [
                {
                    prefabEntityId: 'n-root',
                    name: 'NRoot',
                    parent: null,
                    children: [],
                    components: [],
                    visible: true,
                },
            ],
        };
        const outer: PrefabData = {
            version: PREFAB_FORMAT_VERSION,
            name: 'Outer',
            rootEntityId: 'root',
            entities: [
                {
                    prefabEntityId: 'root',
                    name: 'Root',
                    parent: null,
                    children: [],
                    components: [],
                    visible: true,
                    nestedPrefab: {
                        prefabPath: 'nested.esprefab',
                        overrides: [
                            { prefabEntityId: 'ghost-in-nested', type: 'name', value: 'X' },
                        ],
                    },
                },
            ],
        };
        const { stale } = validateOverrides(outer, {
            loadPrefab: (path) => path === 'nested.esprefab' ? nested : null,
        });
        expect(stale).toHaveLength(1);
        expect(stale[0].site).toBe('nested');
        expect(stale[0].nestedAt).toBe('root');
    });
});

// ─── Bucketing (perf-correctness) ─────────────────────────────

describe('bucketOverridesByEntity', () => {
    it('groups overrides by prefabEntityId preserving order within each bucket', () => {
        const overrides: PrefabOverride[] = [
            { prefabEntityId: 'a', type: 'name', value: 'A1' },
            { prefabEntityId: 'b', type: 'name', value: 'B1' },
            { prefabEntityId: 'a', type: 'visibility', value: true },
            { prefabEntityId: 'c', type: 'name', value: 'C1' },
            { prefabEntityId: 'a', type: 'name', value: 'A2' },
        ];
        const buckets = bucketOverridesByEntity(overrides);
        expect(buckets.get('a')!.map(o => o.value)).toEqual(['A1', true, 'A2']);
        expect(buckets.get('b')!.map(o => o.value)).toEqual(['B1']);
        expect(buckets.get('c')!.map(o => o.value)).toEqual(['C1']);
    });

    it('applied via flatten yields same result as pre-bucketed list', () => {
        const prefab = uuidPrefab();
        const overrides: PrefabOverride[] = [
            { prefabEntityId: 'root', type: 'name', value: 'One' },
            { prefabEntityId: 'weapon', type: 'visibility', value: false },
            { prefabEntityId: 'root', type: 'visibility', value: false },
        ];
        const { entities } = flattenPrefab(prefab, overrides, freshCtx());
        const root = entities.find(e => e.prefabEntityId === 'root')!;
        const weapon = entities.find(e => e.prefabEntityId === 'weapon')!;
        expect(root.name).toBe('One');
        expect(root.visible).toBe(false);
        expect(weapon.visible).toBe(false);
    });
});

// ─── Loader migration log side effect ────────────────────────
// (lightweight — heavier asset-loader integration covered elsewhere)

describe('migration visible to callers', () => {
    it('exposes fromVersion/toVersion so callers can inform the user', () => {
        const { migrated, fromVersion, toVersion } = migratePrefabData({
            version: '1.0',
            name: 'x',
            rootEntityId: 0,
            entities: [{ prefabEntityId: 0, name: 'r', parent: null, children: [], components: [], visible: true }],
        });
        expect(migrated).toBe(true);
        expect(fromVersion).toBe('1.0');
        expect(toVersion).toBe(PREFAB_FORMAT_VERSION);
    });
});

describe('diffAgainstSource — entity-ref fields', () => {
    // A USER component with a SCALAR entity ref. The list-valued shape
    // (MeshSkin.joints) is covered by prefab-entity-ref-list. Registered
    // per-test — the setup clears user components between tests.
    const FOLLOW_META = { entityFields: ['target'] };

    function squad(): PrefabData {
        return {
            version: PREFAB_FORMAT_VERSION,
            name: 'Squad',
            rootEntityId: 'leader',
            entities: [
                { prefabEntityId: 'leader', name: 'Leader', parent: null, children: ['ally', 'follower'], components: [], visible: true },
                { prefabEntityId: 'ally', name: 'Ally', parent: 'leader', children: [], components: [], visible: true },
                {
                    prefabEntityId: 'follower', name: 'Follower', parent: 'leader', children: [],
                    components: [{ type: 'FollowTarget', data: { target: 'leader' } }], visible: true,
                },
            ],
        };
    }

    // Runtime ids assigned in entity order: leader=0, ally=1, follower=2. Parents
    // mirror the source topology so only the ref field under test can diff.
    function instance(prefab: PrefabData, followerTarget: number): ProcessedEntity[] {
        const idByPid = new Map<string, number>();
        prefab.entities.forEach((e, i) => idByPid.set(e.prefabEntityId, i));
        return prefab.entities.map((e, i) => ({
            id: i,
            prefabEntityId: e.prefabEntityId,
            name: e.name,
            parent: e.parent != null ? (idByPid.get(e.parent) ?? null) : null,
            children: [],
            components: e.components.map((c) => ({
                type: c.type,
                data: c.type === 'FollowTarget' ? { target: followerTarget } : { ...c.data },
            })),
            visible: e.visible,
        }));
    }

    it('an unchanged sibling ref produces no override (runtime id normalises to its prefab-local id)', () => {
        defineComponent('FollowTarget', { target: 0 }, FOLLOW_META);
        const prefab = squad();
        // follower.target = 0 = leader's runtime id → normalises to 'leader' === source.
        const { overrides } = diffAgainstSource(prefab, instance(prefab, 0));
        expect(overrides).toEqual([]);
    });

    it('a re-pointed ref stores the prefab-local id, not the volatile runtime number', () => {
        defineComponent('FollowTarget', { target: 0 }, FOLLOW_META);
        const prefab = squad();
        // follower.target = 1 = ally's runtime id → a genuine re-point.
        const { overrides } = diffAgainstSource(prefab, instance(prefab, 1));
        expect(overrides).toContainEqual({
            prefabEntityId: 'follower',
            type: 'property',
            componentType: 'FollowTarget',
            propertyName: 'target',
            value: 'ally', // prefab-local id — survives remapComponentEntityRefs on reload
        });
    });
});

// ─── entity-ref integrity (dangling clear, external-binding no-bake) ───────

describe('entity-ref integrity', () => {
    const REF_META = { entityFields: ['target'] };

    it('a dangling string entity-ref clears to INVALID_ENTITY on flatten (not a raw string)', () => {
        defineComponent('RefHolder', { target: 0 }, REF_META);
        const prefab: PrefabData = {
            version: PREFAB_FORMAT_VERSION, name: 'R', rootEntityId: 'root',
            entities: [
                // `target: 'ghost'` references an id that isn't in the prefab.
                { prefabEntityId: 'root', name: 'Root', parent: null, children: [], visible: true,
                  components: [{ type: 'RefHolder', data: { target: 'ghost' } }] },
            ],
        };
        let n = 0;
        const { entities } = flattenPrefab(prefab, [], { allocateId: () => n++, loadPrefab: () => null });
        const val = (entities[0].components[0].data as { target: unknown }).target;
        expect(val).toBe(0); // INVALID_ENTITY — never a leaked string
    });

    it('applyDeltaToSource bakes an intra-prefab ref (string) but drops an external binding (number)', () => {
        defineComponent('RefHolder', { target: 0 }, REF_META);
        const source: PrefabData = {
            version: PREFAB_FORMAT_VERSION, name: 'R', rootEntityId: 'root',
            entities: [
                { prefabEntityId: 'root', name: 'Root', parent: null, children: ['child'], visible: true, components: [] },
                { prefabEntityId: 'child', name: 'Child', parent: 'root', children: [], visible: true,
                  components: [{ type: 'RefHolder', data: { target: 0 } }] },
            ],
        };
        const baked = applyDeltaToSource(source, {
            overrides: [
                // Intra-prefab ref → stable string id → SHOULD bake into the asset.
                { prefabEntityId: 'child', type: 'property', componentType: 'RefHolder', propertyName: 'target', value: 'root' },
            ],
            added: [], removed: [],
        });
        const childData = (id: string, p: PrefabData) =>
            (p.entities.find((e) => e.prefabEntityId === id)!.components[0].data as { target: unknown }).target;
        expect(childData('child', baked)).toBe('root'); // intra-prefab ref baked

        const bakedExternal = applyDeltaToSource(source, {
            overrides: [
                // External binding (a raw scene id) → per-instance → MUST NOT bake.
                { prefabEntityId: 'child', type: 'property', componentType: 'RefHolder', propertyName: 'target', value: 4242 },
            ],
            added: [], removed: [],
        });
        expect(childData('child', bakedExternal)).toBe(0); // unchanged — scene id not leaked into the asset
    });
});

// ─── Hierarchical addressing (nested identity, sibling repeats) ────────────

describe('hierarchical addressing', () => {
    it('mounts the SAME prefab in two sibling slots — distinct composed addresses, no throw', () => {
        const turret = leafPrefab('Turret');
        const ship = shipWithSlots([{ id: 'a', path: 'turret' }, { id: 'b', path: 'turret' }]);
        const { entities } = flattenPrefab(ship, [], ctxWith({ turret }));
        const ids = entities.map((e) => e.prefabEntityId);
        // Each slot namespaces the turret's local ids by the slot it mounted through.
        expect(ids).toEqual(expect.arrayContaining(['ship', 'a/0', 'a/1', 'b/0', 'b/1']));
        // No duplicate stable ids across the whole flattened set (the old global
        // `visited` set forbade this repeat entirely).
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('two DIFFERENT nested prefabs that both use "0"/"1" do not collide', () => {
        const engine = leafPrefab('Engine');
        const wing = leafPrefab('Wing');
        const ship = shipWithSlots([{ id: 'e', path: 'engine' }, { id: 'w', path: 'wing' }]);
        const { entities } = flattenPrefab(ship, [], ctxWith({ engine, wing }));
        const ids = entities.map((e) => e.prefabEntityId);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toEqual(expect.arrayContaining(['e/0', 'e/1', 'w/0', 'w/1']));
    });

    it('still detects a genuine self-cycle (a prefab nesting itself)', () => {
        const self: PrefabData = {
            version: PREFAB_FORMAT_VERSION, name: 'Self', rootEntityId: '0',
            entities: [
                { prefabEntityId: '0', name: 'Root', parent: null, children: ['1'], components: [], visible: true },
                { prefabEntityId: '1', name: 'Slot', parent: '0', children: [], components: [], visible: true, nestedPrefab: { prefabPath: 'self', overrides: [] } },
            ],
        };
        expect(() => flattenPrefab(self, [], ctxWith({ self }))).toThrow(/Circular reference/);
    });

    it('rejects an authored id containing the reserved address separator', () => {
        const bad: PrefabData = {
            version: PREFAB_FORMAT_VERSION, name: 'Bad', rootEntityId: 'a/b',
            entities: [{ prefabEntityId: 'a/b', name: 'X', parent: null, children: [], components: [], visible: true }],
        };
        expect(() => flattenPrefab(bad, [], freshCtx())).toThrow(/reserved separator/);
    });
});

// ─── flatten order-independence (outer child on a later nested slot) ───────

describe('flatten order-independence', () => {
    it('an outer entity parented to a LATER nested slot still resolves (not detached)', () => {
        const turret = leafPrefab('Turret');
        const prefab: PrefabData = {
            version: PREFAB_FORMAT_VERSION, name: 'Ship', rootEntityId: 'ship',
            entities: [
                { prefabEntityId: 'ship', name: 'Ship', parent: null, children: ['slot'], components: [], visible: true },
                // 'badge' is parented to the slot but appears BEFORE it in the array,
                // so the main loop can't resolve the slot's (not-yet-flattened) id.
                { prefabEntityId: 'badge', name: 'Badge', parent: 'slot', children: [], components: [], visible: true },
                { prefabEntityId: 'slot', name: 'Slot', parent: 'ship', children: ['badge'], components: [], visible: true,
                  nestedPrefab: { prefabPath: 'turret', overrides: [] } },
            ],
        };
        const { entities } = flattenPrefab(prefab, [], ctxWith({ turret }));
        const byAddr = new Map(entities.map((e) => [e.prefabEntityId, e]));
        const badge = byAddr.get('badge')!;
        const slotRoot = byAddr.get('slot/0')!; // the nested turret's root = the slot's runtime id
        expect(badge.parent).toBe(slotRoot.id); // healed, not null
        expect(slotRoot.children).toContain(badge.id);
    });
});

// ─── Nested-instance delta round-trip (override on a nested entity) ─────────

describe('nested-instance delta', () => {
    it('routes an override onto a nested entity and round-trips it through collapse', () => {
        const turret = leafPrefab('Turret');
        const ship = shipWithSlots([{ id: 'a', path: 'turret' }]);
        const load = loaderFor({ turret });
        const delta: PrefabInstanceDelta = {
            prefab: '@uuid:ship',
            overrides: [{ prefabEntityId: 'a/1', type: 'name', value: 'CustomChild' }],
            added: [],
            removed: [],
        };
        let nid = 0;
        const { entities } = expandInstance(ship, delta, () => nid++, load);
        // The composed-address override was routed down into the nested flatten.
        expect(entities.find((e) => e.prefabEntityId === 'a/1')?.name).toBe('CustomChild');

        const back = collapseInstance(ship, '@uuid:ship', entities, load);
        expect(back.overrides).toContainEqual({ prefabEntityId: 'a/1', type: 'name', value: 'CustomChild' });
        expect(back.added).toEqual([]);
        expect(back.removed).toEqual([]);
    });
});

// ─── Structural deletion: subtree cascade + minimal recording ──────────────

describe('structural deletion', () => {
    /** root → mid → leaf (a flat 3-generation prefab). */
    function chainPrefab(): PrefabData {
        return {
            version: PREFAB_FORMAT_VERSION, name: 'Chain', rootEntityId: 'root',
            entities: [
                { prefabEntityId: 'root', name: 'Root', parent: null, children: ['mid'], components: [], visible: true },
                { prefabEntityId: 'mid', name: 'Mid', parent: 'root', children: ['leaf'], components: [], visible: true },
                { prefabEntityId: 'leaf', name: 'Leaf', parent: 'mid', children: [], components: [], visible: true },
            ],
        };
    }

    it('removes overlapping subtrees in expansion and apply; collapse records only the subtree root', () => {
        const prefab = chainPrefab();
        const delta: PrefabInstanceDelta = { prefab: '@uuid:chain', overrides: [], added: [], removed: ['mid', 'leaf', 'mid'] };
        let nid = 0;
        const { entities } = expandInstance(prefab, delta, () => nid++);
        const ids = entities.map((e) => e.prefabEntityId);
        expect(ids).toEqual(['root']); // mid + its descendant leaf both gone
        const applied = applyDeltaToSource(prefab, delta);
        expect(applied.entities.map(e => [e.prefabEntityId, e.children])).toEqual([['root', []]]);
        expect(prefab.entities[0].children).toEqual(['mid']);
        // Collapse: both mid and leaf are absent from the instance, but only the
        // subtree root `mid` is recorded (leaf's parent is itself removed).
        const back = collapseInstance(prefab, '@uuid:chain', entities);
        expect(back.removed).toEqual(['mid']);
    });

    it('a leaf deletion still records just the leaf', () => {
        const prefab = chainPrefab();
        const delta: PrefabInstanceDelta = { prefab: '@uuid:chain', overrides: [], added: [], removed: ['leaf'] };
        let nid = 0;
        const { entities } = expandInstance(prefab, delta, () => nid++);
        expect(entities.map((e) => e.prefabEntityId).sort()).toEqual(['mid', 'root']);
        const back = collapseInstance(prefab, '@uuid:chain', entities);
        expect(back.removed).toEqual(['leaf']);
    });

    it('cascades across a nested boundary (remove the nested root)', () => {
        const turret = leafPrefab('Turret');
        const ship = shipWithSlots([{ id: 'a', path: 'turret' }]);
        const load = loaderFor({ turret });
        const delta: PrefabInstanceDelta = { prefab: '@uuid:ship', overrides: [], added: [], removed: ['a/0'] };
        let nid = 0;
        const { entities } = expandInstance(ship, delta, () => nid++, load);
        const ids = entities.map((e) => e.prefabEntityId);
        expect(ids).not.toContain('a/0');
        expect(ids).not.toContain('a/1'); // nested child cascaded away
        expect(ids).toContain('ship');
        const back = collapseInstance(ship, '@uuid:ship', entities, load);
        expect(back.removed).toEqual(['a/0']);
    });
});

// ─── structural re-parenting (parent override) ─────────────────────────────

describe('structural re-parenting', () => {
    /** root → mid → leaf (a flat 3-generation prefab). */
    function chainPrefab(): PrefabData {
        return {
            version: PREFAB_FORMAT_VERSION, name: 'Chain', rootEntityId: 'root',
            entities: [
                { prefabEntityId: 'root', name: 'Root', parent: null, children: ['mid'], components: [], visible: true },
                { prefabEntityId: 'mid', name: 'Mid', parent: 'root', children: ['leaf'], components: [], visible: true },
                { prefabEntityId: 'leaf', name: 'Leaf', parent: 'mid', children: [], components: [], visible: true },
            ],
        };
    }

    /** Expand a baseline instance, mutate it, then collapse it back to a delta. */
    function roundTrip(prefab: PrefabData, mutate: (e: ProcessedEntity[]) => void): PrefabInstanceDelta {
        let nid = 0;
        const { entities } = expandInstance(prefab, { prefab: '@uuid:chain', overrides: [], added: [], removed: [] }, () => nid++);
        mutate(entities);
        rebuildChildren(entities);
        return collapseInstance(prefab, '@uuid:chain', entities);
    }

    it('a pure re-parent collapses to a parent override and expands back faithfully', () => {
        const prefab = chainPrefab();
        // Drag leaf out from under mid, up to root.
        const delta = roundTrip(prefab, (es) => {
            const root = es.find((e) => e.prefabEntityId === 'root')!;
            es.find((e) => e.prefabEntityId === 'leaf')!.parent = root.id;
        });
        expect(delta.overrides).toContainEqual({ prefabEntityId: 'leaf', type: 'parent', value: 'root' });
        expect(delta.removed).toEqual([]);
        expect(delta.added).toEqual([]);

        // Re-expand: leaf is now a child of root, not mid.
        let nid = 0;
        const { entities } = expandInstance(prefab, delta, () => nid++);
        const byAddr = new Map(entities.map((e) => [e.prefabEntityId, e]));
        const leaf = byAddr.get('leaf')!;
        expect(leaf.parent).toBe(byAddr.get('root')!.id);
        expect(byAddr.get('mid')!.children).not.toContain(leaf.id);
        expect(byAddr.get('root')!.children).toContain(leaf.id);
    });

    it('re-parenting OUT of a doomed subtree keeps the moved entity (no data loss)', () => {
        const prefab = chainPrefab();
        // Move leaf up to root, THEN delete mid — leaf must survive.
        const delta: PrefabInstanceDelta = {
            prefab: '@uuid:chain',
            overrides: [{ prefabEntityId: 'leaf', type: 'parent', value: 'root' }],
            added: [],
            removed: ['mid'],
        };
        let nid = 0;
        const { entities } = expandInstance(prefab, delta, () => nid++);
        const ids = entities.map((e) => e.prefabEntityId).sort();
        expect(ids).toEqual(['leaf', 'root']); // mid gone, leaf kept under root
        const byAddr = new Map(entities.map((e) => [e.prefabEntityId, e]));
        expect(byAddr.get('leaf')!.parent).toBe(byAddr.get('root')!.id);
    });

    it('applyDeltaToSource bakes a re-parent into the prefab topology', () => {
        const prefab = chainPrefab();
        const baked = applyDeltaToSource(prefab, {
            overrides: [{ prefabEntityId: 'leaf', type: 'parent', value: 'root' }],
            added: [],
            removed: [],
        });
        const byId = new Map(baked.entities.map((e) => [e.prefabEntityId, e]));
        expect(byId.get('leaf')!.parent).toBe('root');
        expect(byId.get('root')!.children).toContain('leaf');
        expect(byId.get('mid')!.children).not.toContain('leaf');
    });

    it('a re-parent that would create a cycle is refused by applyDeltaToSource', () => {
        const prefab = chainPrefab();
        // Try to make root a child of leaf (its own descendant) — must be a no-op.
        const baked = applyDeltaToSource(prefab, {
            overrides: [{ prefabEntityId: 'root', type: 'parent', value: 'leaf' }],
            added: [],
            removed: [],
        });
        const byId = new Map(baked.entities.map((e) => [e.prefabEntityId, e]));
        expect(byId.get('root')!.parent).toBe(null); // unchanged
    });
});

// ─── added-entity integrity (clone + uniqueness) ───────────────────────────

describe('added-entity integrity', () => {
    function rootWithAdd(): { prefab: PrefabData; delta: PrefabInstanceDelta } {
        const prefab: PrefabData = {
            version: PREFAB_FORMAT_VERSION, name: 'R', rootEntityId: 'root',
            entities: [{ prefabEntityId: 'root', name: 'Root', parent: null, children: [], components: [], visible: true }],
        };
        const delta: PrefabInstanceDelta = {
            prefab: '@uuid:r', overrides: [], removed: [],
            added: [{ prefabEntityId: 'x', name: 'X', parentId: null, visible: true, components: [{ type: 'Transform', data: { x: 1 } }] }],
        };
        return { prefab, delta };
    }

    it('added components are cloned per expansion (no aliasing into the stored delta)', () => {
        const { prefab, delta } = rootWithAdd();
        let a = 0;
        const A = expandInstance(prefab, delta, () => a++);
        let b = 100;
        const B = expandInstance(prefab, delta, () => b++);
        // Mutate expansion A's added component; B and the delta must be untouched.
        (A.entities.find((e) => e.prefabEntityId === 'x')!.components[0].data as { x: number }).x = 999;
        expect((B.entities.find((e) => e.prefabEntityId === 'x')!.components[0].data as { x: number }).x).toBe(1);
        expect((delta.added[0].components[0].data as { x: number }).x).toBe(1);
    });

    it('applyDeltaToSource skips an added id that already exists (no duplicate identity)', () => {
        const { prefab } = rootWithAdd();
        const baked = applyDeltaToSource(prefab, {
            overrides: [], removed: [],
            // 'root' already exists in the source — must not be duplicated.
            added: [{ prefabEntityId: 'root', name: 'Dupe', parentId: null, visible: true, components: [] }],
        });
        expect(baked.entities.filter((e) => e.prefabEntityId === 'root')).toHaveLength(1);
    });
});

// ─── validateOverrides: identity checks ────────────────────────────────────

describe('validateOverrides identity', () => {
    it('flags duplicate ids and ids containing the reserved separator', () => {
        const prefab: PrefabData = {
            version: PREFAB_FORMAT_VERSION, name: 'Dup', rootEntityId: 'root',
            entities: [
                { prefabEntityId: 'root', name: 'Root', parent: null, children: [], components: [], visible: true },
                { prefabEntityId: 'root', name: 'Dupe', parent: null, children: [], components: [], visible: true },
                { prefabEntityId: 'a/b', name: 'Bad', parent: null, children: [], components: [], visible: true },
            ],
        };
        const { duplicateIds, invalidIds } = validateOverrides(prefab);
        expect(duplicateIds).toEqual(['root']);
        expect(invalidIds).toEqual(['a/b']);
    });

    it('is clean for a well-formed prefab', () => {
        const { duplicateIds, invalidIds } = validateOverrides(uuidPrefab());
        expect(duplicateIds).toEqual([]);
        expect(invalidIds).toEqual([]);
    });
});

// ─── Self-smoke ──────────────────────────────────────────────
// Guard against accidentally removing the vi import when trimming.
vi.fn;
