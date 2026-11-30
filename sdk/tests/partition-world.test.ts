// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What the cook does to one authored world, and what it refuses.
 *
 * The two claims that matter most are negative. A subtree cannot be split
 * across cells no matter where a child ends up in the world, because only
 * top-level entities are ever placed; and a hard reference that crosses a
 * residency boundary fails the build rather than shipping a handle that dangles
 * the first time a player walks away.
 */
import { describe, it, expect } from 'vitest';
import { partitionWorld, type PartitionOptions } from '../src/residency/partitionWorld';
import { createStreamedWorldDetector, cutWorld, resolvePrefabRoots } from '../src/residency/cutWorld';
import { farProxySettings } from '../src/residency/farProxy';
import { RuntimeConfig } from '../src/defaults';
import { StreamPlane } from '../src/residency/components';
import { desiredResidency, manifestPlane, planeSecond } from '../src/residency/cells';
import { expandScenePrefabs, loadSceneData, migrateSceneData, type SceneData } from '../src/scene/scene';
import { migratePrefabData } from '../src/prefab/migrate';
import { validateScene } from '../src/scene/validateScene';
import { Transform, ensureBuiltinComponentsRegistered } from '../src/ecs/component';
import { World } from '../src/ecs/world';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

const SIZE = 1000;

type Component = { type: string; data: Record<string, unknown> };

function entity(
    id: number, name: string, at: [number, number, number] | null,
    extra: { parent?: number | null; components?: Component[] } = {},
): Record<string, unknown> {
    const components: Component[] = [...(extra.components ?? [])];
    if (at !== null) {
        components.unshift({ type: 'Transform', data: { position: { x: at[0], y: at[1], z: at[2] } } });
    }
    return { id, name, parent: extra.parent ?? null, children: [], visible: true, components };
}

const declaration: Component = { type: 'StreamedWorld', data: { cellSize: SIZE } };

function scene(...entities: Array<Record<string, unknown>>): SceneData {
    return { version: 4, name: 'main', entities } as unknown as SceneData;
}

const options: PartitionOptions = {
    entityFieldsOf: (type) => (type === 'ThirdPersonCamera' ? ['target'] : []),
};

const cut = (data: SceneData): ReturnType<typeof partitionWorld> =>
    partitionWorld(data, 'main', options);

const names = (document: SceneData): string[] =>
    (document.entities as unknown as Array<{ name: string }>).map((e) => e.name);

it('resolves repeated and inherited prefab roots from one read per document and isolates missing roots', async () => {
    const refs = ['variant-a', 'unavailable', 'variant-b', 'variant-a', 'base'];
    const data = scene(entity(0, 'World', null, { components: [declaration] }),
        ...refs.map((prefab, index) => ({ id: index + 1, prefab, parent: null, overrides: [] })));
    const reads: string[] = [];
    const resolvePrefab = await resolvePrefabRoots(data, async ref => {
        reads.push(ref);
        if (ref === 'unavailable') throw new Error('asset missing');
        if (ref === 'base') return {
            rootEntityId: 'r', entities: [{ prefabEntityId: 'r', ...entity(0, 'Base', [500, 0, 500]) }],
        };
        return {
            rootEntityId: 'r', basePrefab: 'base', entities: [],
            overrides: [{ type: 'property', prefabEntityId: 'r', componentType: 'Transform',
                propertyName: 'position', value: { x: ref === 'variant-a' ? 1500 : 2500, y: 0, z: 500 } }],
        };
    });
    expect(reads.sort()).toEqual(['base', 'unavailable', 'variant-a', 'variant-b']);
    expect(refs.map(ref => resolvePrefab(ref)?.position.x ?? null)).toEqual([1500, null, 2500, 1500, 500]);
    const partition = cutWorld(data, 'main', { ...options, resolvePrefab })!;
    expect(partition.manifest.cells.map(({ x, rootCount }) => [x, rootCount])).toEqual([[0, 2], [1, 2], [2, 1]]);
    expect(partition.errors).toHaveLength(1);
    expect(partition.errors[0]).toContain('(unavailable)');
});

it('overlaps prefab reads within the asset preload limit', async () => {
    const limit = RuntimeConfig.preloadConcurrency;
    const refs = Array.from({ length: limit + 3 }, (_, index) => `prefab-${index}`);
    const data = scene(...refs.map((prefab, index) => ({ id: index + 1, prefab, overrides: [] })));
    let active = 0;
    let peak = 0;
    const resolvePrefab = await resolvePrefabRoots(data, async ref => {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        return { rootEntityId: ref, entities: [{ prefabEntityId: ref, components: [] }] };
    });
    expect(peak).toBe(limit);
    expect(refs.map(ref => resolvePrefab(ref)?.rootId)).toEqual(refs);
});

describe('partitionWorld', () => {
    it('clears member addresses when a missing parent promotes a scene entry to a cell root', async () => {
        const prefab = migratePrefabData({ rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', ...entity(1, 'Prefab attachment', [1100, 0, 0]) },
        ] }).data;
        const document = scene(
            entity(0, 'World', null, { components: [declaration] }),
            { ...entity(1, 'Scene attachment', [100, 0, 0], { parent: 99 }), parentPrefabMember: 'socket' },
            { id: 2, prefab: 'attachment', parent: 99, parentPrefabMember: 'socket', overrides: [], added: [], removed: [] },
        );
        const resolvePrefab = await resolvePrefabRoots(document, async () => prefab);
        const cut = cutWorld(document, 'main', { ...options, resolvePrefab })!;
        expect(cut.errors).toEqual([]);
        expect(cut.warnings).toEqual([
            'entity 1 names a parent (99) the scene does not hold',
            'entity 2 names a parent (99) the scene does not hold',
        ]);
        expect(cut.manifest.cells.map(cell => cell.rootCount)).toEqual([1, 1]);
        for (const cell of cut.documents.values()) {
            expect(validateScene(cell)).toEqual([]);
            expect(cell.entities[0]?.parent).toBeNull();
            expect(cell.entities[0]).not.toHaveProperty('parentPrefabMember');
            const expanded = await expandScenePrefabs(cell, async () => prefab);
            expect(loadSceneData(new World(), expanded).size).toBe(1);
        }
        expect(document.entities[1]).toMatchObject({ parent: 99, parentPrefabMember: 'socket' });
        expect(document.entities[2]).toMatchObject({ parent: 99, parentPrefabMember: 'socket' });
    });

    it.each([StreamPlane.Screen, StreamPlane.Ground])('keeps a member attachment in its host cell and includes its composed bounds in plane %s', async plane => {
        const prefab = migratePrefabData({ rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', ...entity(1, 'Host', [900, 500, 500]), children: ['socket'] },
            { prefabEntityId: 'socket', ...entity(2, 'Socket', [200, 100, 100]), parent: 'root' },
        ] }).data;
        const document = scene(
            entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }),
            { id: 1, prefab: 'host', parent: null, overrides: [], added: [], removed: [] },
            { ...entity(2, 'Attachment', [400, 600, 600], { parent: 1 }), parentPrefabMember: 'socket' },
        );
        const compact = cutWorld(document, 'main', { ...options, resolvePrefab: await resolvePrefabRoots(document, async () => prefab) })!;
        const expanded = cutWorld(await expandScenePrefabs(document, async () => prefab), 'main', options)!;
        expect(compact.errors).toEqual([]);
        expect(compact.manifest.cells).toHaveLength(1);
        expect(compact.manifest.cells[0]).toMatchObject({ x: 0, z: 0, maxX: 1500, maxZ: 1200 });
        expect(compact.manifest.cells[0].maxX).toBe(expanded.manifest.cells[0].maxX);
        expect(compact.manifest.cells[0].maxZ).toBe(expanded.manifest.cells[0].maxZ);
        const cell = compact.documents.get('main.cell_0_0')!;
        expect(cell.entities[1]).toMatchObject({ parent: 1, parentPrefabMember: 'socket' });
        expect(validateScene(cell)).toEqual([]);
    });

    it('keeps bounds and links specific to each placed prefab instance', async () => {
        const prefab = migratePrefabData({ rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', ...entity(1, 'Root', [0, 0, 0]), children: ['child'] },
            { prefabEntityId: 'child', ...entity(2, 'Child', [300, 0, 0]), parent: 'root' },
        ] }).data;
        const edit = (prefabEntityId: string, propertyName: string, value: unknown) => ({
            type: 'property', prefabEntityId, componentType: 'Transform', propertyName, value,
        });
        const instance = (id: number, x: number, ...overrides: unknown[]) => ({
            id, prefab: 'prefab', parent: null, added: [], removed: [], overrides: [
                edit('root', 'position', { x, y: 0, z: 0 }), ...overrides,
            ],
        });
        const document = scene(
            entity(0, 'World', null, { components: [declaration] }),
            instance(1, 900), instance(2, 1900, edit('root', 'scale', { x: 2, y: 1, z: 1 })),
            instance(3, 2900, edit('child', 'position', { x: 500, y: 0, z: 0 }), {
                type: 'component_added', prefabEntityId: 'child', componentData: { type: 'ThirdPersonCamera', data: { target: 4 } },
            }),
            entity(4, 'Persistent target', null),
        );
        const resolvePrefab = await resolvePrefabRoots(document, async () => prefab);
        const compact = cutWorld(document, 'main', { ...options, resolvePrefab })!;
        expect(compact.errors).toEqual([]);
        expect(compact.manifest.persistentRefs).toEqual([4]);
        expect(compact.manifest.cells.map(cell => [cell.name, cell.maxX])).toEqual([
            ['main.cell_0_0', 1200], ['main.cell_1_0', 2500], ['main.cell_2_0', 3400],
        ]);
    });

    it('resolves attachments against the effective members of each prefab projection', async () => {
        const prefab = migratePrefabData({ rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', ...entity(1, 'Host', [800, 0, 0]), children: ['left', 'right'] },
            { prefabEntityId: 'left', ...entity(2, 'Left', [150, 0, 0]), parent: 'root' },
            { prefabEntityId: 'right', ...entity(3, 'Right', [50, 0, 0]), parent: 'root' },
        ] }).data;
        const place = (id: number, x: number, removed: string[] = []) => ({
            id, prefab: 'rig', parent: null, added: [], removed, overrides: [{
                type: 'property', prefabEntityId: 'root', componentType: 'Transform', propertyName: 'position',
                value: { x, y: 0, z: 0 },
            }],
        });
        const attached = (id: number, parent: number, parentPrefabMember: string) => ({
            ...entity(id, 'Attachment', [300, 0, 0], { parent }), parentPrefabMember,
        });
        const document = scene(
            entity(0, 'World', null, { components: [declaration] }),
            place(1, 800), place(2, 1800), place(3, 2800, ['left']),
            attached(4, 1, 'left'), attached(5, 2, 'right'), attached(6, 3, 'left'),
        );
        const resolvePrefab = await resolvePrefabRoots(document, async () => prefab);
        const cut = cutWorld(document, 'main', { ...options, resolvePrefab })!;
        expect(cut.errors).toEqual([]);
        expect(cut.manifest.cells.map(({ maxX, entityCount }) => [maxX, entityCount])).toEqual([[1250, 2], [2150, 2], [3100, 2]]);
    });

    it('recognizes a world declaration on an inherited or added prefab child and rejects it', async () => {
        const outer = migratePrefabData({ rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', ...entity(1, 'Root', [0, 0, 0]), children: ['mount'] },
            { prefabEntityId: 'mount', ...entity(2, 'Mount', null), parent: 'root',
                nestedPrefab: { prefabPath: 'inner', overrides: [] } },
        ] }).data;
        const inner = migratePrefabData({ rootEntityId: 'settings', entities: [
            { prefabEntityId: 'settings', ...entity(1, 'Settings', null, { components: [declaration] }) },
        ] }).data;
        const read = async (ref: string) => ref === 'outer' ? outer : ref === 'inner' ? inner : null;
        const test = async (document: SceneData, address: string) => {
            const expanded = cutWorld(await expandScenePrefabs(document, read), 'main', options)!;
            expect(expanded.errors).toHaveLength(1);
            expect(await createStreamedWorldDetector(read)(document)).toBe(true);
            const resolvePrefab = await resolvePrefabRoots(document, read);
            const compact = cutWorld(document, 'main', { ...options, resolvePrefab });
            expect(compact?.errors).toHaveLength(1);
            expect(compact?.errors[0]).toContain(address);
        };
        const instance = { id: 1, name: 'Instance', prefab: 'outer', parent: null, added: [], removed: [], overrides: [] };
        await test(scene(instance), 'mount/settings');
        const withoutMarker = { ...instance, overrides: [{ type: 'component_removed', componentType: 'StreamedWorld', prefabEntityId: 'mount' }] };
        const ordinary = scene(withoutMarker);
        expect(await createStreamedWorldDetector(read)(ordinary)).toBe(false);
        expect(cutWorld(ordinary, 'main', { ...options, resolvePrefab: await resolvePrefabRoots(ordinary, read) })).toBeNull();
        await test(scene({ ...withoutMarker, added: [{ prefabEntityId: 'extra', name: 'Extra', parentId: null, visible: true,
            components: [declaration] }] }), 'extra');
        await test(scene(entity(0, 'World', null, { components: [declaration] }), instance), 'mount/settings');
    });

    it.each([false, true])('rejects a persistent prefab member after expansion (persistent root: %s)', async persistentRoot => {
        const marker = { type: 'WorldPersistent', data: {} };
        const wrapper = migratePrefabData({ version: '2', rootEntityId: 'slot', entities: [
            { prefabEntityId: 'slot', name: 'Mount', parent: null, children: [], components: [], visible: true,
                nestedPrefab: { prefabPath: 'inner', overrides: [] } },
        ] }).data;
        const inner = migratePrefabData({ version: '2', rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', name: 'Root', parent: null, children: ['light'], visible: true, components: [
                { type: 'Transform', data: { position: { x: 200, y: 0, z: 200 } } }, ...(persistentRoot ? [marker] : []),
            ] },
            { prefabEntityId: 'light', name: 'Light', parent: 'root', children: [], visible: true, components: [marker] },
        ] }).data;
        const read = async (ref: string) => ref === 'outer' ? wrapper : ref === 'inner' ? inner : null;
        const instance = { id: 1, name: 'House', prefab: 'outer', parent: null, added: [], removed: [], overrides: [] };
        const authored = (entry: Record<string, unknown>) => scene(entity(0, 'World', null, { components: [declaration] }), entry);
        const compare = async (input: SceneData, valid: boolean) => {
            const expanded = cutWorld(await expandScenePrefabs(input, read), 'main', options)!;
            const resolvePrefab = await resolvePrefabRoots(input, read);
            const compact = cutWorld(input, 'main', { ...options, resolvePrefab })!;
            expect(expanded.errors).toHaveLength(valid ? 0 : 1);
            expect(compact.errors).toHaveLength(expanded.errors.length);
            return compact;
        };
        const invalid = await compare(authored(instance), false);
        expect(invalid.errors[0]).toMatch(/entity 1 \("House"\).*"slot\/light".*WorldPersistent but is not top-level/);
        await compare(authored({ ...instance, overrides: [{ type: 'component_removed', componentType: 'WorldPersistent', prefabEntityId: 'slot/light' }] }), true);
        await compare(authored({ ...instance, removed: ['slot/light'] }), true);
    });

    it.each([StreamPlane.Screen, StreamPlane.Ground])('includes compact prefab descendants in cell bounds after instance edits (plane %s)', async plane => {
        const wrapper = migratePrefabData({ version: '2', rootEntityId: 'mount', entities: [
            { prefabEntityId: 'mount', name: 'Mount', parent: null, children: [], components: [], visible: true,
                nestedPrefab: { prefabPath: 'inner', overrides: [] } },
        ] }).data;
        const transform = (x: number, y: number, z: number) => ({ type: 'Transform', data: { position: { x, y, z } } });
        const inner = migratePrefabData({ version: '2', rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', name: 'Root', parent: null, children: ['door', 'removed'], visible: true, components: [
                { type: 'Transform', data: { position: { x: 100, y: 200, z: 300 }, scale: { x: 1, y: 2, z: 3 } } },
            ] },
            { prefabEntityId: 'door', name: 'Door', parent: 'root', children: [], visible: true, components: [transform(10, 20, 30)] },
            { prefabEntityId: 'removed', name: 'Removed', parent: 'root', children: [], visible: true, components: [transform(0, 9000, 9000)] },
        ] }).data;
        const instance = { id: 1, name: 'Instance', prefab: 'outer', parent: null, removed: ['mount/removed'], added: [
            { prefabEntityId: 'added', name: 'Sign', parentId: 'mount/door', visible: true, components: [transform(0, 700, 800)] },
        ], overrides: [
            { type: 'property', prefabEntityId: 'mount/door', componentType: 'Transform', propertyName: 'position', value: { x: 10, y: 400, z: 500 } },
        ] };
        const authored = scene(entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }), instance);
        const read = async (ref: string) => ref === 'outer' ? wrapper : ref === 'inner' ? inner : null;
        const expanded = cutWorld(await expandScenePrefabs(authored, read), 'main', options)!;
        const resolvePrefab = await resolvePrefabRoots(authored, read);
        const compact = cutWorld(authored, 'main', { ...options, resolvePrefab })!;
        const expectedReach = plane === StreamPlane.Screen ? 2400 : 4200;
        expect(expanded.manifest.cells[0].maxZ).toBe(expectedReach);
        expect(compact.manifest.cells[0]).toMatchObject({ name: 'main.cell_0_0', maxZ: expectedReach, entityCount: 1 });
        expect(compact.errors).toEqual([]);
        expect(compact.documents.get('main.cell_0_0')!.entities).toEqual([instance]);
        expect(desiredResidency(compact.manifest.cells, [{ x: 110, z: expectedReach, loadRadius: 0, unloadRadius: 0, prefetchRadius: 0 }],
            new Set()).toLoad).toEqual(['main.cell_0_0']);

        const unedited = { ...instance, added: [], removed: [], overrides: [] };
        const repeated = scene(entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }),
            unedited, { ...unedited, id: 2 });
        const repeatOptions = { ...options, resolvePrefab: await resolvePrefabRoots(repeated, read) };
        const repeatedCut = cutWorld(repeated, 'main', repeatOptions)!;
        expect(repeatedCut.errors).toEqual([]);
        expect(repeatedCut.manifest.cells[0]).toMatchObject({ entityCount: 2, maxZ: plane === StreamPlane.Screen ? 18200 : 27300 });
    });

    it.each([StreamPlane.Screen, StreamPlane.Ground])('matches expanded placement for nested root slot overrides (plane %s)', async plane => {
        const wrapper = migratePrefabData({ version: '2', rootEntityId: 'slot', entities: [
            { prefabEntityId: 'slot', name: 'Mount', parent: null, children: [], components: [], visible: true,
                nestedPrefab: { prefabPath: 'inner', overrides: [] } },
        ] }).data;
        const inner = migratePrefabData({ version: '2', rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', name: 'Root', parent: null, children: [], visible: true, components: [
                { type: 'Transform', data: { position: { x: 50, y: 50, z: 50 } } },
            ] },
        ] }).data;
        const read = async (ref: string) => ref === 'outer' ? wrapper : ref === 'inner' ? inner : null;
        const instance = { id: 1, name: 'Instance', prefab: 'outer', parent: null, added: [], removed: [] };
        const nestedWorld = (overrides: unknown[]) => scene({ ...instance, overrides }, entity(2, 'Prop', [2500, 3500, 4500]));
        const placement = scene(entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }), {
            ...instance, overrides: [
                { type: 'property', prefabEntityId: 'slot/root', componentType: 'Transform', propertyName: 'position',
                    value: { x: 1500, y: 1500, z: 1500 } },
                { type: 'property', prefabEntityId: 'slot', componentType: 'Transform', propertyName: 'position',
                    value: { x: 2500, y: 3500, z: 4500 } },
            ],
        });
        const componentAdded = { type: 'component_added', prefabEntityId: 'slot', componentData: {
            type: 'StreamedWorld', data: { cellSize: 100, plane },
        } };
        const settings = nestedWorld([componentAdded, {
            type: 'property', prefabEntityId: 'slot/root', componentType: 'StreamedWorld', propertyName: 'cellSize', value: SIZE,
        }]);
        const removed = nestedWorld([componentAdded, {
            type: 'component_removed', prefabEntityId: 'slot/root', componentType: 'StreamedWorld',
        }]);
        for (const authored of [placement, settings, removed]) {
            const preview = cutWorld(await expandScenePrefabs(authored, read), 'main', options);
            const resolvePrefab = await resolvePrefabRoots(authored, read);
            const compact = cutWorld(authored, 'main', { ...options, resolvePrefab });
            if (authored === removed) {
                expect(preview).toBeNull();
                expect(compact).toBeNull();
                continue;
            }
            expect(preview?.manifest.cells.map(entry => entry.name)).toEqual([
                plane === StreamPlane.Screen ? 'main.cell_2_3' : 'main.cell_2_4',
            ]);
            expect(compact?.errors).toEqual([]);
            expect(compact?.manifest).toEqual(preview?.manifest);
        }
    });

    it.each([StreamPlane.Screen, StreamPlane.Ground])('cuts legacy scene components the same way as project open (plane %s)', plane => {
        const root = entity(1, 'Old rig', null, { components: [
            { type: 'LocalTransform', data: { position: { x: 1200, y: 2200, z: 3200 } } },
            { type: 'Light2D', data: { type: 1, direction: { x: 1, y: 0 }, directionZ: 0 } },
        ] });
        const authored = { ...scene(
            entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }),
            root, entity(2, 'Child', [0, 0, -2200], { parent: 1 }),
        ), version: '1.0' as const };
        const before = JSON.stringify(authored);
        const expected = cut(migrateSceneData(authored).data)!;
        const actual = cut(authored)!;
        expect(actual.errors).toEqual([]);
        expect(actual.cells.map(cell => [cell.x, cell.z, names(cell.data)]))
            .toEqual([[1, plane === StreamPlane.Screen ? 2 : 3, ['Old rig', 'Child']]]);
        expect(actual.cells.map(({ data: _, ...cell }) => cell)).toEqual(expected.cells.map(({ data: _, ...cell }) => cell));
        expect(actual.cells[0].data.entities).toEqual(expected.cells[0].data.entities);
        expect(JSON.stringify(authored)).toBe(before);
    });

    it('places a plain legacy prefab from the transform its runtime will use', async () => {
        const authored = scene(entity(0, 'World', null, { components: [declaration] }), { id: 1, prefab: 'old', parent: null, overrides: [] });
        const resolvePrefab = await resolvePrefabRoots(authored, async () => ({ version: '1.0', rootEntityId: 'r', entities: [
            { prefabEntityId: 'r', components: [{ type: 'WorldTransform', data: { position: { x: 1700, y: 0, z: -500 } } }] },
        ] }));
        expect(cutWorld(authored, 'main', { ...options, resolvePrefab })!.manifest.cells.map(cell => cell.name))
            .toEqual(['main.cell_1_-1']);
    });

    it('places a numeric-id prefab using the same instance override as the expanded editor scene', async () => {
        const prefab = { version: '1.0', rootEntityId: 7, entities: [
            { prefabEntityId: 7, components: [{ type: 'LocalTransform', data: { position: { x: 500, y: 0, z: 0 } } }] },
        ] };
        const authored = scene(entity(0, 'World', null, { components: [declaration] }), {
            id: 1, name: 'Legacy instance', prefab: 'old', parent: null, added: [], removed: [], overrides: [
                { type: 'property', prefabEntityId: '7', componentType: 'Transform', propertyName: 'position',
                    value: { x: 2500, y: 0, z: 500 } },
            ],
        });
        const expanded = await expandScenePrefabs(authored, async () => migratePrefabData(prefab).data);
        const preview = cutWorld(expanded, 'main', options)!;
        const resolvePrefab = await resolvePrefabRoots(authored, async () => prefab);
        const compact = cutWorld(authored, 'main', { ...options, resolvePrefab })!;
        expect(preview.manifest.cells.map(cell => cell.name)).toEqual(['main.cell_2_0']);
        expect(compact.errors).toEqual([]);
        expect(compact.manifest.cells.map(cell => cell.name)).toEqual(preview.manifest.cells.map(cell => cell.name));
    });

    it.each([
        [StreamPlane.Screen, 'main.cell_2_3'],
        [StreamPlane.Ground, 'main.cell_2_4'],
    ])('matches expanded placement when a legacy instance adds and edits its own transform (plane %s)', async (plane, cell) => {
        const prefab = migratePrefabData({ version: '2', rootEntityId: 'r', entities: [
            { prefabEntityId: 'r', name: 'Root', parent: null, children: [], components: [], visible: true },
        ] }).data;
        const authored = scene(entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }), {
            id: 1, name: 'Legacy instance', prefab: 'old', parent: null, added: [], removed: [], overrides: [
                { type: 'component_added', prefabEntityId: 'r', componentData: { type: 'LocalTransform', data: {
                    position: { x: 500, y: 500, z: 500 },
                } } },
                { type: 'property', prefabEntityId: 'r', componentType: 'LocalTransform', propertyName: 'position',
                    value: { x: 2500, y: 3500, z: 4500 } },
            ],
        });
        const before = JSON.stringify(authored);
        const expanded = migrateSceneData(await expandScenePrefabs(authored, async () => prefab)).data;
        const preview = cutWorld(expanded, 'main', options)!;
        const resolvePrefab = await resolvePrefabRoots(authored, async () => prefab);
        const compact = cutWorld(authored, 'main', { ...options, resolvePrefab })!;

        expect(preview.manifest.cells.map(entry => entry.name)).toEqual([cell]);
        expect(compact.errors).toEqual([]);
        expect(compact.manifest.cells).toEqual(preview.manifest.cells);
        expect(JSON.stringify(authored)).toBe(before);
    });

    it('leaves a scene that never declared itself streamed alone', () => {
        expect(cut(scene(entity(0, 'Ground', [0, 0, 0])))).toBeNull();
    });

    it.each([StreamPlane.Screen, StreamPlane.Ground])('keeps non-spatial prefab roots persistent like expanded entities (plane %s)', async plane => {
        const service = migratePrefabData({ version: '2', rootEntityId: 'r', entities: [
            { prefabEntityId: 'r', ...entity(0, 'Service', null) },
        ] }).data;
        const spatial = migratePrefabData({ version: '2', rootEntityId: 'r', entities: [
            { prefabEntityId: 'r', ...entity(0, 'Origin prop', [0, 0, 0]) },
        ] }).data;
        const read = async (ref: string) => ref === 'service' ? service : spatial;
        const authored = scene(
            entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }),
            { id: 1, name: 'Service', parent: null, prefab: 'service', added: [], removed: [], overrides: [] },
            { id: 2, name: 'Detached from the grid', parent: null, prefab: 'spatial', added: [], removed: [], overrides: [
                { type: 'component_removed', prefabEntityId: 'r', componentType: 'Transform' },
            ] },
            { id: 3, name: 'Origin prop', parent: null, prefab: 'spatial', added: [], removed: [], overrides: [] },
            entity(4, 'Linked prop', [500, 500, 500], { components: [{ type: 'ThirdPersonCamera', data: { target: 1 } }] }),
        );
        const expected = cut(await expandScenePrefabs(authored, read))!;
        const compact = partitionWorld(authored, 'main', { ...options, resolvePrefab: await resolvePrefabRoots(authored, read) })!;

        expect(expected.errors).toEqual([]);
        expect(compact.errors).toEqual([]);
        expect(compact.persistent.entities.map(({ id }) => id)).toEqual([0, 1, 2]);
        expect(compact.persistentRefs).toEqual(expected.persistentRefs);
        expect(compact.persistentRefs).toEqual([1]);
        const cellIds = (partition: NonNullable<ReturnType<typeof partitionWorld>>) => partition.cells.map(cell =>
            [cell.name, cell.data.entities.map(({ id }) => id)]);
        expect(cellIds(compact)).toEqual(cellIds(expected));
        expect(cellIds(compact)).toEqual([['main.cell_0_0', [3, 4]]]);
    });

    it('refuses competing streamed-world declarations before producing any cells', () => {
        const competing = { type: 'StreamedWorld', data: { cellSize: 250, plane: StreamPlane.Screen } };
        const first = entity(1, 'Ground settings', null, { components: [declaration] });
        const second = entity(2, 'Screen settings', null, { components: [competing] });
        const prop = entity(3, 'Prop', [1500, 500, 500]);
        for (const declarations of [[first, second], [second, first]]) {
            const partition = cut(scene(...declarations, prop))!;
            expect(partition.errors.join('\n')).toMatch(/only one StreamedWorld/);
            expect(partition.errors.join('\n')).toContain('Ground settings');
            expect(partition.errors.join('\n')).toContain('Screen settings');
            expect(partition.cells).toEqual([]);
        }
        const duplicate = cut(scene(entity(1, 'World settings', null, { components: [declaration, competing] }), prop))!;
        expect(duplicate.errors.join('\n')).toMatch(/only one StreamedWorld.*World settings/);
        expect(duplicate.cells).toEqual([]);
    });

    it('uses the effective StreamedWorld component added to a prefab instance root', () => {
        const add = { prefabEntityId: 'r', type: 'component_added', componentData: {
            type: 'StreamedWorld', data: { cellSize: 100, plane: StreamPlane.Screen, farProxies: true },
        } };
        const resize = { prefabEntityId: 'r', type: 'property', componentType: 'StreamedWorld', propertyName: 'cellSize', value: 200 };
        const settings = { id: 1, name: 'Settings', prefab: 'settings.esprefab', parent: null, added: [], removed: [], overrides: [add, resize] };
        const prop = entity(2, 'Sprite', [250, 450, 0]);
        const opts = { ...options, resolvePrefab: () => ({ rootId: 'r', position: { x: 700, y: 0, z: 0 } }) };
        const document = scene(settings, prop);
        const partition = partitionWorld(document, 'main', opts)!;
        expect(partition.errors).toEqual([]);
        expect(partition.cellSize).toBe(200);
        expect(partition.plane).toBe('xy');
        expect(partition.cells.map(cell => cell.name)).toEqual(['main.cell_1_2']);
        expect(names(partition.persistent)).toEqual(['Settings']);
        expect(farProxySettings(document)?.farDistance).toBe(8000);

        const child = { ...settings, overrides: [{ ...add, prefabEntityId: 'child' }] };
        expect(partitionWorld(scene(child, prop), 'main', opts)?.errors.join('\n')).toMatch(/StreamedWorld.*prefab root/);
        const removed = { ...settings, overrides: [...settings.overrides,
            { prefabEntityId: 'r', type: 'component_removed', componentType: 'StreamedWorld' }] };
        expect(partitionWorld(scene(removed, prop), 'main', opts)).toBeNull();
    });

    it('places top-level entities by their own position, and keeps the rest persistent', () => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'Player', [10, 0, 10], { components: [{ type: 'WorldPersistent', data: {} }] }),
            entity(2, 'RockA', [500, 0, 500]),
            entity(3, 'RockB', [1500, 0, 500]),
            entity(4, 'Services', null),
        ))!;
        expect(partition.cellSize).toBe(SIZE);
        // A root with no Transform is not anywhere, so it stays with the world.
        expect(names(partition.persistent).sort()).toEqual(['Player', 'Services', 'World']);
        expect(partition.cells.map((c) => [c.x, c.z])).toEqual([[0, 0], [1, 0]]);
        expect(names(partition.cells[0].data)).toEqual(['RockA']);
        expect(names(partition.cells[1].data)).toEqual(['RockB']);
    });

    it('keeps a subtree whole even when a child stands in another cell', () => {
        // The lamp's world position is 1500, which is cell 1 — but residency is a
        // property of the root, so it goes where the house goes. Split by each
        // entity's own position, unloading the house would strand the lamp.
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'House', [500, 0, 500]),
            entity(2, 'Lamp', [1000, 0, 0], { parent: 1 }),
        ))!;
        expect(partition.cells).toHaveLength(1);
        expect(names(partition.cells[0].data)).toEqual(['House', 'Lamp']);
        // …and the box grows to cover it, so the cell is asked for from where its
        // content actually is rather than from the grid square it was cut on.
        expect(partition.cells[0].maxX).toBe(1500);
    });

    it.each([StreamPlane.Screen, StreamPlane.Ground])('preserves valid child order while rebuilding membership for plane %s', plane => {
        const data = scene(
            { ...entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }), children: [1] },
            { ...entity(1, 'Root', [100, 100, 100]), children: [4, 2, 2, 99] },
            entity(3, 'First child', [0, 0, 0], { parent: 1 }),
            entity(2, 'Second child', [0, 0, 0], { parent: 1 }),
            entity(4, 'Other root', [1500, 1500, 1500]),
        );
        const snapshot = JSON.stringify(data);
        const partition = cut(data)!;
        expect(partition.persistent.entities[0].children).toEqual([]);
        expect(partition.cells.map(cell => cell.data.entities.map(row => row.id))).toEqual([[1, 3, 2], [4]]);
        expect(partition.cells[0].data.entities[0].children).toEqual([2, 3]);
        expect([partition.persistent, ...partition.cells.map(cell => cell.data)].flatMap(scene => validateScene(scene))).toEqual([]);
        expect(JSON.stringify(data)).toBe(snapshot);
    });

    it('keeps embedded texture importer settings in the persistent scene and each cell', () => {
        const data = scene(entity(0, 'World', null, { components: [declaration] }), entity(1, 'Sprite', [500, 0, 500]));
        data.textureImporterSettings = { 'assets/art.png': { sRGB: false, maxSize: 128 } };
        const partition = cut(data)!;
        expect(partition.persistent.textureImporterSettings).toEqual(data.textureImporterSettings);
        expect(partition.cells[0].data.textureImporterSettings).toEqual(data.textureImporterSettings);
    });

    it('keeps authored order within each document when parents and cells are interleaved', () => {
        const data = scene(
            entity(14, 'Shop sign', [0, 2, 0], { parent: 4 }),
            entity(0, 'World', null, { components: [declaration] }),
            entity(3, 'Tree', [50, 0, 50]),
            entity(4, 'Shop', [1500, 0, 500]),
            entity(21, 'Services', null),
            entity(1, 'Well', [60, 0, 60]),
            entity(30, 'Tree branch', [0, 2, 0], { parent: 3 }),
            entity(11, 'Counter', [1, 0, 0], { parent: 4 }),
        );
        const partition = cut(data)!;
        expect(partition.errors).toEqual([]);
        expect(names(partition.persistent)).toEqual(['World', 'Services']);
        expect(partition.cells.map(cell => ({ roots: cell.rootCount, names: names(cell.data) }))).toEqual([
            { roots: 2, names: ['Tree', 'Well', 'Tree branch'] },
            { roots: 1, names: ['Shop sign', 'Shop', 'Counter'] },
        ]);
    });

    it('reports entities stuck behind a cyclic parent chain', () => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'A', [0, 0, 0], { parent: 2 }),
            entity(2, 'B', [0, 0, 0], { parent: 1 }),
            entity(3, 'Below the cycle', null, { parent: 2 }),
        ))!;
        expect(partition.errors.join('\n')).toMatch(/3 entities.*parent cycle.*1/);
    });

    it('rejects duplicate ids before building a hierarchy', () => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'First', [0, 0, 0]),
            entity(1, 'Duplicate', [1500, 0, 0]),
        ))!;
        expect(partition.errors.join('\n')).toMatch(/duplicate entity id 1/i);
    });

    it('composes a child through its parent\'s rotation and scale', () => {
        const turned = entity(1, 'Rig', [0, 0, 0]);
        (turned.components as Component[])[0].data.rotation = { x: 0, y: 0.7071067811865476, z: 0, w: 0.7071067811865476 };
        (turned.components as Component[])[0].data.scale = { x: 2, y: 1, z: 1 };
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            turned,
            entity(2, 'Arm', [100, 0, 0], { parent: 1 }),
        ))!;
        // Scaled to 200 along local X, then a quarter turn about Y sends it to -Z.
        expect(partition.cells[0].minZ).toBeCloseTo(-200, 4);
    });

    it.each([
        { plane: StreamPlane.Screen, axis: 'y' as const, rotation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 } },
        { plane: StreamPlane.Ground, axis: 'z' as const, rotation: { x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } },
    ])('matches the composed runtime bounds in the $axis axis', async ({ plane, axis, rotation }) => {
        const root = entity(1, 'Scaled root', [100, 100, 100]);
        root.children = [2];
        (root.components as Component[])[0].data.scale = { x: 1, y: 3, z: 3 };
        const middle = entity(2, 'Rotated pivot', [0, 0, 0], { parent: 1 });
        middle.children = [3];
        (middle.components as Component[])[0].data.rotation = rotation;
        const document = scene(
            entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }),
            root, middle, { ...entity(3, 'Folder', null, { parent: 2 }), children: [4] },
            entity(4, 'Leaf', [450, 0, 0], { parent: 3 }),
        );

        const bounds = cut(document)!.cells[0];
        expect(bounds.maxZ).toBeCloseTo(1450, 4);
        if (HAS_WASM) {
            ensureBuiltinComponentsRegistered();
            const module = await loadWasmModule();
            const registry = new module.Registry();
            const world = new World();
            world.connectCpp(registry, module);
            try {
                const ids = loadSceneData(world, document);
                world.ensureTransformsComposed();
                expect(bounds.maxZ).toBeCloseTo(world.get(ids.get(4)!, Transform).worldPosition[axis], 2);
            } finally { world.disconnectCpp(); registry.delete(); }
        }
    });

    it('refuses WorldPersistent on anything but a root', () => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'House', [500, 0, 500]),
            entity(2, 'Lamp', [0, 0, 0], { parent: 1, components: [{ type: 'WorldPersistent', data: {} }] }),
        ))!;
        expect(partition.errors.join('\n')).toContain('not top-level');
    });

    it('leaves references inside the persistent world alone', () => {
        // Two persistent roots are one document: a camera naming the player it
        // follows comes and goes with it, so nothing can dangle between them.
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'Camera', [0, 0, 0], {
                components: [
                    { type: 'WorldPersistent', data: {} },
                    { type: 'ThirdPersonCamera', data: { target: 2 } },
                ],
            }),
            entity(2, 'Player', [10, 0, 10], { components: [{ type: 'WorldPersistent', data: {} }] }),
        ))!;
        expect(partition.errors).toEqual([]);
        expect(partition.persistentRefs).toEqual([]);
    });

    it('allows references across subtrees in one cell but rejects references into another cell', () => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'Watcher', [500, 0, 500], {
                components: [{ type: 'ThirdPersonCamera', data: { target: 2 } }],
            }),
            entity(2, 'Nearby', [750, 0, 500]),
            entity(3, 'Distant', [1500, 0, 500]),
            entity(4, 'Other Watcher', [600, 0, 500], {
                components: [{ type: 'ThirdPersonCamera', data: { target: 3 } }],
            }),
        ))!;
        expect(partition.errors).toEqual([expect.stringMatching(/entity 3 .*residency may delete one without the other/)]);
        expect(partition.persistentRefs).toEqual([]);
    });

    it('allows a cell to reference the persistent world, and records which rows', () => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'Player', [10, 0, 10], { components: [{ type: 'WorldPersistent', data: {} }] }),
            entity(2, 'Turret', [1500, 0, 500], {
                components: [{ type: 'ThirdPersonCamera', data: { target: 1 } }],
            }),
        ))!;
        expect(partition.errors).toEqual([]);
        expect(partition.persistentRefs).toEqual([1]);
    });

    it('identifies malformed, missing and cross-cell references by their authored slot', () => {
        const document = scene(
            entity(9, 'World', null, { components: [declaration] }),
            entity(1, 'Skin', [500, 0, 500], {
                components: [{ type: 'MeshSkin', data: { joints: [2, null, '2', 55, 3, 4, 0, -1] } }],
            }),
            entity(2, 'Same cell', [600, 0, 500]),
            entity(3, 'Persistent joint', null),
            entity(4, 'Other cell', [2500, 0, 500]),
        );
        const before = structuredClone(document);
        const result = partitionWorld(document, 'main', { entityFieldsOf: () => ['joints'] })!;
        expect(result.errors).toEqual([expect.stringMatching(/MeshSkin\.joints\[5\].*entity 4.*cell 2,0/)]);
        expect(result.warnings).toEqual([
            expect.stringMatching(/MeshSkin\.joints\[2\].*entity 1.*must contain an entity ID/),
            expect.stringMatching(/MeshSkin\.joints\[3\].*entity 1.*entity 55.*not in the document/),
        ]);
        expect(result.persistentRefs).toEqual([3]);
        expect(document).toEqual(before);
    });

    it('names the expanded prefab member on a cross-cell reference', async () => {
        const prefab = migratePrefabData({ rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', ...entity(1, 'Root', [500, 0, 0]), children: ['mesh'] },
            { prefabEntityId: 'mesh', ...entity(2, 'Coat', null, {
                components: [{ type: 'MeshSkin', data: { joints: ['root', 4] } }],
            }), parent: 'root' },
        ] }).data;
        const document = scene(
            entity(9, 'World', null, { components: [declaration] }),
            { id: 1, name: 'Rig', parent: null, prefab: 'rig', overrides: [], added: [], removed: [] },
            entity(4, 'Other cell', [2500, 0, 500]),
        );
        const result = cutWorld(document, 'main', {
            entityFieldsOf: type => type === 'MeshSkin' ? ['joints'] : [],
            resolvePrefab: await resolvePrefabRoots(document, async () => prefab),
        })!;
        expect(result.errors).toEqual([expect.stringMatching(/MeshSkin\.joints\[1\].*prefab member "mesh".*entity 4/)]);
    });

    it('checks a shared prefab projection against each instance cell without ignoring edited references', async () => {
        const prefab = migratePrefabData({ rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', ...entity(1, 'Root', [500, 0, 0]), children: ['mesh'] },
            { prefabEntityId: 'mesh', ...entity(2, 'Coat', null, {
                components: [{ type: 'MeshSkin', data: { joints: ['root', 4, false, 55, 2] } }],
            }), parent: 'root' },
        ] }).data;
        const instance = { prefab: 'rig', parent: null, added: [], removed: [] };
        const document = scene(
            entity(9, 'World', null, { components: [declaration] }),
            { ...instance, id: 10, name: 'Far rig', overrides: [] },
            { ...instance, id: 11, name: 'Near rig', overrides: [
                { type: 'property', prefabEntityId: 'root', componentType: 'Transform', propertyName: 'position',
                    value: { x: 1500, y: 0, z: 0 } },
            ] },
            { ...instance, id: 12, name: 'Edited rig', overrides: [
                { type: 'property', prefabEntityId: 'mesh', componentType: 'MeshSkin', propertyName: 'joints', value: [0] },
            ] },
            entity(2, 'Persistent joint', null),
            entity(4, 'Other cell', [1500, 0, 0]),
        );
        const result = cutWorld(document, 'main', {
            entityFieldsOf: type => type === 'MeshSkin' ? ['joints'] : [],
            resolvePrefab: await resolvePrefabRoots(document, async () => prefab),
        })!;
        expect(result.errors).toEqual([expect.stringMatching(/MeshSkin\.joints\[1\].*entity 10.*prefab member "mesh".*entity 4/)]);
        expect(result.warnings).toEqual([
            expect.stringMatching(/joints\[2\].*entity 10.*must contain/),
            expect.stringMatching(/joints\[3\].*entity 10.*entity 55/),
            expect.stringMatching(/joints\[2\].*entity 11.*must contain/),
            expect.stringMatching(/joints\[3\].*entity 11.*entity 55/),
        ]);
        expect(result.manifest.persistentRefs).toEqual([2]);
    });

    it('checks effective prefab references after overrides and removals using the project schema', async () => {
        const prefab = migratePrefabData({ rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', ...entity(1, 'Root', [500, 0, 0], { components: [
                { type: 'Watchtower', data: { target: 2 } },
            ] }), children: ['2'] },
            { prefabEntityId: '2', ...entity(2, 'Local target', null), parent: 'root' },
        ] }).data;
        const link = (value: number, target = 'root') => ({ type: 'property', prefabEntityId: target,
            componentType: 'Watchtower', propertyName: 'target', value });
        const makeCut = async (overrides: unknown[], removed: string[] = []) => {
            const document = scene(
                entity(9, 'World', null, { components: [declaration] }),
                { id: 1, name: 'Tower', prefab: 'tower', parent: null, added: [], removed, overrides },
                entity(2, 'Other cell', [2500, 0, 0]), entity(3, 'Persistent target', null),
            );
            return cutWorld(document, 'main', {
                entityFieldsOf: type => type === 'Watchtower' ? ['target'] : [],
                resolvePrefab: await resolvePrefabRoots(document, async () => prefab),
            })!;
        };
        expect((await makeCut([])).errors).toEqual([]);
        const replaced = await makeCut([link(2), link(3)]);
        expect(replaced.errors).toEqual([]);
        expect(replaced.manifest.persistentRefs).toEqual([3]);
        const cleared = await makeCut([link(2), { type: 'component_removed', prefabEntityId: 'root', componentType: 'Watchtower' }]);
        expect(cleared.errors).toEqual([]);
        expect(cleared.manifest.persistentRefs).toEqual([]);
        const removed = await makeCut([{ type: 'component_added', prefabEntityId: '2', componentData: {
            type: 'Watchtower', data: { target: 2 },
        } }], ['2']);
        expect(removed.errors).toEqual([]);
        expect((await makeCut([link(2)])).errors.join('\n')).toMatch(/Watchtower\.target.*entity 2.*cell 2,0/);
    });

    it.each(['component_added', 'component_replaced', 'added member'])(
        'checks scene links in prefab %s data, ignoring local ids and the empty reference', kind => {
            const makeInstance = (target: number) => {
                const component = { type: 'MeshSkin', data: { joints: ['2', 0, target, -1] } };
                return {
                    id: 1, name: 'Rig', prefab: 'rig.esprefab', parent: null, removed: [],
                    overrides: kind === 'added member' ? [] : [{ prefabEntityId: 'root', type: kind, componentData: component }],
                    added: kind === 'added member' ? [{ prefabEntityId: 'new', components: [component] }] : [],
                };
            };
            // A legacy scene can have entity zero in a different cell. The
            // sentinel in the joint list still denotes an empty field.
            const declarationAndTargets = [
                entity(9, 'World', null, { components: [declaration] }),
                entity(0, 'Legacy', [2500, 0, 500]),
                entity(2, 'Persistent joint', null),
            ];
            const opts: PartitionOptions = {
                entityFieldsOf: type => type === 'MeshSkin' ? ['joints'] : [],
                resolvePrefab: () => ({ rootId: 'root', position: { x: 500, y: 0, z: 500 } }),
            };
            const valid = partitionWorld(scene(...declarationAndTargets, makeInstance(2)), 'main', opts)!;
            expect(valid.errors).toEqual([]);
            expect(valid.warnings).toEqual([]);
            expect(valid.persistentRefs).toEqual([2]);
            const invalid = partitionWorld(scene(...declarationAndTargets, makeInstance(3),
                entity(3, 'Other cell', [3500, 0, 500])), 'main', opts)!;
            const member = kind === 'added member' ? 'new' : 'root';
            expect(invalid.errors).toEqual([
                expect.stringContaining(`MeshSkin.joints[2] on entity 1 ("Rig") prefab member "${member}" references entity 3 ("Other cell") in cell 3,0`),
            ]);
        },
    );

    it('refuses a persistent entity holding a reference into a cell', () => {
        // The dangerous direction: the holder outlives what it points at.
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'Camera', [0, 0, 0], {
                components: [
                    { type: 'WorldPersistent', data: {} },
                    { type: 'ThirdPersonCamera', data: { target: 2 } },
                ],
            }),
            entity(2, 'Prop', [1500, 0, 500]),
        ))!;
        expect(partition.errors.join('\n')).toContain('cell 1,0');
    });

    it('uses legacy prefab overrides for both placement and streamed entity links', () => {
        const instance = {
            id: 1, name: 'Joint assembly', parent: null, prefab: 'joint.esprefab',
            added: [], removed: [],
            overrides: [
                { prefabEntityId: 'root', type: 'property', componentType: 'LocalTransform', propertyName: 'position',
                    value: { x: 1500, y: 0, z: 500 } },
                { prefabEntityId: 'root', type: 'property', componentType: 'RevoluteJoint', propertyName: 'connectedEntity', value: 2 },
            ],
        };
        const result = partitionWorld(scene(
            entity(9, 'World', null, { components: [declaration] }), entity(2, 'Persistent body', null), instance,
        ), 'main', {
            entityFieldsOf: type => type === 'HingeJoint2D' ? ['connectedEntity'] : [],
            resolvePrefab: () => ({ rootId: 'root', position: { x: 500, y: 0, z: 500 } }),
        })!;
        expect(result.errors).toEqual([]);
        expect(result.cells.map(({ x, z }) => [x, z])).toEqual([[1, 0]]);
        expect(result.persistentRefs).toEqual([2]);
    });

    it('places a prefab instance by its override, and refuses one it cannot read', () => {
        const instance = {
            id: 1, name: 'Coin', parent: null, prefab: '@uuid:abc',
            overrides: [{
                prefabEntityId: '0', type: 'property', componentType: 'Transform',
                propertyName: 'position', value: { x: 2500, y: 0, z: 0 },
            }],
            added: [], removed: [],
        };
        const document = scene(entity(0, 'World', null, { components: [declaration] }), instance);
        const placed = partitionWorld(document, 'main', {
            ...options,
            resolvePrefab: () => ({ rootId: '0', position: { x: 0, y: 0, z: 0 } }),
        })!;
        expect(placed.errors).toEqual([]);
        expect(placed.cells.map((c) => c.x)).toEqual([2]);

        const unread = partitionWorld(document, 'main', options)!;
        expect(unread.errors.join('\n')).toContain('cannot read');
    });

    it('uses the last root position override in authored order', () => {
        const position = (x: number) => ({ prefabEntityId: 'root', type: 'property',
            componentType: 'Transform', propertyName: 'position', value: { x, y: 0, z: 0 } });
        const document = scene(entity(0, 'World', null, { components: [declaration] }), {
            id: 1, name: 'Instance', parent: null, prefab: 'prefab', overrides: [position(1500), position(2500)],
        });
        const partition = partitionWorld(document, 'main', {
            ...options, resolvePrefab: () => ({ rootId: 'root', position: { x: 0, y: 0, z: 0 } }),
        })!;
        expect(partition.cells.map(cell => cell.name)).toEqual(['main.cell_2_0']);
    });

    it.each([StreamPlane.Screen, StreamPlane.Ground])('uses the effective prefab root persistence on plane %s', async plane => {
        const marker = { type: 'WorldPersistent', data: {} };
        const add = { type: 'component_added', prefabEntityId: 'r', componentData: marker };
        const remove = { type: 'component_removed', prefabEntityId: 'r', componentType: marker.type };
        const instance = (id: number, prefab: string, overrides: Array<Record<string, unknown>> = [], parent: number | null = null) =>
            ({ id, name: `Instance ${id}`, prefab, overrides, parent, added: [], removed: [] });
        const document = scene(
            entity(0, 'World', null, { components: [{ type: 'StreamedWorld', data: { cellSize: SIZE, plane } }] }),
            instance(1, 'variant'),
            instance(2, 'variant', [remove]),
            instance(3, 'base', [add]),
            instance(4, 'base', [{ ...add, prefabEntityId: 'child' }]),
            instance(5, 'base', [add, remove]),
            instance(6, 'base', [{ ...add, type: 'component_replaced' }]),
            entity(7, 'Camera', [2500, 0, 0], { components: [{ type: 'ThirdPersonCamera', data: { target: 3 } }] }),
        );
        const resolvePrefab = await resolvePrefabRoots(document, async ref => ref === 'variant'
            ? { rootEntityId: 'r', basePrefab: 'base', overrides: [add], entities: [] }
            : { rootEntityId: 'r', entities: [
                { prefabEntityId: 'r', ...entity(0, 'Root', [1500, 0, 0]), children: ['child'] },
                { prefabEntityId: 'child', ...entity(1, 'Child', null), parent: 'r' },
            ] });
        const result = partitionWorld(document, 'main', { ...options, resolvePrefab })!;
        expect(result.errors).toEqual([expect.stringMatching(/entity 4 .*prefab member "child".*WorldPersistent but is not top-level/)]);
        expect(names(result.persistent)).toEqual(['World', 'Instance 1', 'Instance 3', 'Instance 6']);
        expect(result.cells.map(cell => names(cell.data))).toEqual([['Instance 2', 'Instance 4', 'Instance 5'], ['Camera']]);
        expect(result.persistentRefs).toEqual([3]);

        document.entities.push(instance(8, 'variant', [], 7) as unknown as SceneData['entities'][number]);
        const nested = partitionWorld(document, 'main', { ...options, resolvePrefab })!;
        expect(nested.errors).toEqual([...result.errors, expect.stringMatching(/entity 8 .*WorldPersistent but is not top-level/)]);
    });

    it.each([0, -1, Infinity, NaN])('reports an unusable cell size (%s) before placing any cells', cellSize => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [{ type: 'StreamedWorld', data: { cellSize } }] }),
            entity(1, 'Rock', [500, 0, 500]),
        ))!;
        expect(partition.errors.join('\n')).toContain('cellSize');
        expect(partition.cells).toEqual([]);
    });

    it.each([
        { plane: StreamPlane.Ground, invalid: [0, 0, Infinity], valid: [10, 0, 10] },
        { plane: StreamPlane.Screen, invalid: [0, Number.MAX_VALUE, 0], valid: [10, 10, 0] },
    ] as const)('diagnoses a root outside the representable grid on plane $plane', ({ plane, invalid, valid }) => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: SIZE, plane } }] }),
            entity(1, 'Invalid', [...invalid]),
            entity(2, 'Valid', [...valid]),
        ))!;
        expect(partition.errors.join('\n')).toMatch(/entity 1 .*outside the representable cell grid/);
        expect(partition.cells.map(cell => names(cell.data))).toEqual([['Valid']]);
    });

    it('diagnoses non-finite bounds after composing a streamed child transform', () => {
        const root = entity(1, 'Root', null, { components: [{ type: 'Transform',
            data: { position: { x: 10, y: 0, z: 10 }, scale: { x: Number.MAX_VALUE, y: 1, z: 1 } },
        }] });
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            root,
            entity(2, 'Oversized child', [2, 0, 0], { parent: 1 }),
        ))!;
        expect(partition.errors.join('\n')).toMatch(/cell \(0, 0\).*non-finite bounds/);
        expect(partition.cells).toEqual([]);
    });
});

describe('a world cut on the screen plane', () => {
    const screen: Component = { type: 'StreamedWorld', data: { cellSize: SIZE, plane: StreamPlane.Screen } };
    const world = (): SceneData => scene(
        entity(0, 'World', null, { components: [screen] }),
        // A 2D scene lies at z 0 (or a layering depth): only x and y tell the places apart.
        entity(1, 'Near', [500, 500, 0]),
        entity(2, 'East', [1500, 500, 0]),
        entity(3, 'North', [500, 1500, 5]),
        entity(4, 'Far', [500, -1500, 9]),
    );

    it('cuts along x and y, so a scene at z 0 is a grid and not one row', () => {
        const partition = cut(world())!;
        expect(partition.plane).toBe('xy');
        expect(partition.cells.map((c) => [c.x, c.z]).sort()).toEqual([[0, -2], [0, 0], [0, 1], [1, 0]]);
        // The box covers world y, not z: the North entity at y 1500 is inside cell (0, 1).
        const north = partition.cells.find((c) => c.x === 0 && c.z === 1)!;
        expect(north.minZ).toBeLessThanOrEqual(1000);
        expect(north.maxZ).toBeGreaterThanOrEqual(1500);
    });

    it('still cuts the ground by x and z when the world does not say otherwise', () => {
        const partition = cut(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'A', [500, 500, 0]),
            entity(2, 'B', [500, 500, 1500]),
        ))!;
        expect(partition.plane).toBe('xz');
        expect(partition.cells.map((c) => [c.x, c.z])).toEqual([[0, 0], [0, 1]]);
    });

    it('writes the plane into the manifest only for a screen world, and an old manifest reads as the ground', () => {
        expect(cutWorld(world(), 'main', options)!.manifest.plane).toBe('xy');
        const ground = cutWorld(scene(entity(0, 'World', null, { components: [declaration] }), entity(1, 'A', [1, 1, 1])), 'main', options)!;
        expect(ground.manifest.plane).toBeUndefined();
        expect(manifestPlane(ground.manifest)).toBe('xz');
        expect(manifestPlane(null)).toBe('xz');
    });

    it('asks for the cells round a source by its y: a source walking up a 2D world brings in the cells above it', () => {
        const manifest = cutWorld(world(), 'main', options)!.manifest;
        const plane = manifestPlane(manifest);
        const at = { x: 500, y: 1400, z: 0 };
        const sources = [{ x: at.x, z: planeSecond(at, plane), loadRadius: 300, unloadRadius: 400, prefetchRadius: 300 }];
        const wanted = desiredResidency(manifest.cells, sources, new Set()).target;
        expect(wanted).toEqual(['main.cell_0_1']);
    });
});
