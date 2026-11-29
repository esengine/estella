// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * A scene is validated by the same pass a prefab is, and the loader refuses what
 * it cannot honour. Each test pins one code, so they stay stable for readers.
 */
import { describe, it, expect, vi } from 'vitest';
import type { SceneData, DocumentDiagnostic } from '../src/index';
import { validateScene, SCENE_FORMAT_VERSION, loadSceneData, resetWorldTo } from '../src/index';
import { World } from '../src/ecs/world';
import { defineComponent, ensureBuiltinComponentsRegistered } from '../src/ecs/component';
import { log } from '../src/util/logger';
import type { PrefabInstanceEntry } from '../src/prefab/sceneInstance';

function clean(): SceneData {
    return {
        version: SCENE_FORMAT_VERSION,
        name: 'Main',
        entities: [
            { id: 1, name: 'Player', parent: null, children: [2], components: [{ type: 'Transform', data: {} }] },
            { id: 2, name: 'Sword', parent: 1, children: [], components: [] },
        ],
    };
}

const codes = (d: DocumentDiagnostic[]): string[] => d.map((x) => x.code);

describe('validateScene', () => {
    it('checks scene addresses in compact prefab overrides and added members', () => {
        defineComponent('CompactSceneRoutes', { targets: [] as number[], destination: 0 }, { entityFields: ['targets', 'destination'] });
        const scene = clean();
        const entry: PrefabInstanceEntry = { id: 3, prefab: 'mechanism.esprefab', parent: null, removed: [], overrides: [
            { type: 'property', prefabEntityId: 'root', componentType: 'CompactSceneRoutes', propertyName: 'targets', value: [2, 'bolt', 88, 100, 0] },
            { type: 'component_replaced', prefabEntityId: 'arm', componentData: { type: 'CompactSceneRoutes', data: { destination: 89 } } },
        ], added: [{ prefabEntityId: 'new-arm', name: 'New arm', parentId: 'root', visible: true,
            components: [{ type: 'CompactSceneRoutes', data: { targets: [90] } }] }],
        };
        scene.entities.push(entry as unknown as SceneData['entities'][number]);
        expect(validateScene(scene, new Set([100]))).toEqual([
            expect.objectContaining({ code: 'dangling-entity-ref', entityId: 3, field: 'CompactSceneRoutes.targets[2]', message: expect.stringContaining('member "root"') }),
            expect.objectContaining({ code: 'dangling-entity-ref', entityId: 3, field: 'CompactSceneRoutes.destination', message: expect.stringContaining('member "arm"') }),
            expect.objectContaining({ code: 'dangling-entity-ref', entityId: 3, field: 'CompactSceneRoutes.targets[0]', message: expect.stringContaining('member "new-arm"') }),
        ]);
    });

    it.each([
        [null, 'malformed-entity', /entities\[0\]/],
        [{ id: 1, components: [null] }, 'malformed-component', /components\[0\]/],
        [{ id: 1, children: [{ toString: null }], components: [] }, 'malformed-entity', /children/],
        [{ id: 1, prefab: 'assets/widget.esprefab' }, 'malformed-entity', /overrides/],
        [{ id: 1, prefab: 'assets/widget.esprefab', overrides: [], added: [null], removed: [] }, 'malformed-entity', /added\[0\]/],
    ] as const)('reports a malformed scene record (%j) before replacing a world', (entry, code, message) => {
        const scene = { ...clean(), entities: [entry] } as unknown as SceneData;
        expect(validateScene(scene)).toEqual([expect.objectContaining({ code, severity: 'error', message: expect.stringMatching(message) })]);
        const world = new World();
        const entity = world.spawn();
        expect(() => resetWorldTo(world, scene)).toThrow(message);
        expect(world.getAllEntities()).toEqual([entity]);
    });

    it('returns no diagnostics for a well-formed scene', () => {
        expect(validateScene(clean())).toEqual([]);
    });

    it('validates ordinary, legacy and compact rows together without rewriting them', () => {
        const scene = { version: 4, name: 'Mixed', entities: [
            { id: 1, children: [2], components: [] },
            { id: 2, parent: 1, prefab: 'panel.esprefab', overrides: [], added: [], removed: [], components: [null] },
            { id: 3, parent: null, children: [], components: [{ type: 'Transform', data: {} }] },
        ] } as unknown as SceneData;
        const before = structuredClone(scene);
        for (const row of scene.entities) Object.freeze(row);
        Object.freeze(scene.entities);
        expect(validateScene(scene)).toEqual([]);
        expect(scene).toEqual(before);
    });

    it('accepts legacy compact parents with an omitted child list', () => {
        const scene = { version: 4, name: 'Prefab attachments', entities: [
            { id: 2, parent: 1, children: [], components: [] },
            { id: 1, parent: null, prefab: 'panel.esprefab', overrides: [], added: [], removed: [] },
            { id: 3, parent: 1, children: [], components: [] },
        ] } as unknown as SceneData;
        expect(validateScene(scene)).toEqual([]);
        expect(scene.entities[1]).not.toHaveProperty('children');

        scene.entities[1].children = [2, 99];
        expect(validateScene(scene).map(d => [d.code, d.entityId])).toEqual([
            ['missing-child', 1], ['inconsistent-topology', 3],
        ]);
    });

    it('flags a duplicate id', () => {
        const s = clean();
        s.entities.push({ id: 1, name: 'Impostor', parent: null, children: [], components: [] });
        expect(codes(validateScene(s))).toContain('duplicate-id');
    });

    it('flags an entity carrying the same component twice', () => {
        const s = clean();
        s.entities[0].components.push({ type: 'Transform', data: {} });
        expect(codes(validateScene(s))).toContain('duplicate-component');
    });

    it('reports repeated component types separately for each entity in document order', () => {
        const s = clean();
        s.entities[0].components.push({ type: 'Sprite', data: {} }, { type: 'Transform', data: {} },
            { type: 'MeshRenderer', data: {} }, { type: 'Transform', data: {} });
        s.entities[1].components.push({ type: 'Transform', data: {} }, { type: 'Sprite', data: {} },
            { type: 'Sprite', data: {} });
        expect(validateScene(s).map(d => [d.code, d.entityId, d.field])).toEqual([
            ['duplicate-component', 1, 'Transform'],
            ['duplicate-component', 1, 'Transform'],
            ['duplicate-component', 2, 'Sprite'],
        ]);
    });

    it('flags a parent that does not exist', () => {
        const s = clean();
        s.entities[1].parent = 99;
        expect(codes(validateScene(s))).toContain('missing-parent');
    });

    it('flags parent and children disagreeing', () => {
        const s = clean();
        s.entities[0].children = [];
        expect(codes(validateScene(s))).toContain('inconsistent-topology');
    });

    it.each([10, 40])('reports broken links in document order with %d siblings', siblings => {
        const scene = clean();
        const parent = scene.entities[0];
        for (let id = 3; id <= siblings + 1; id++) {
            scene.entities.push({ id, name: `Child ${id}`, parent: 1, children: [], components: [] });
            parent.children.push(id);
        }
        expect(validateScene(scene)).toEqual([]);
        parent.children.splice(1, 1, 99);
        expect(validateScene(scene)).toEqual([
            { code: 'missing-child', severity: 'error', entityId: 1, field: '99', message: 'entity 1 lists child 99 which does not exist' },
            { code: 'inconsistent-topology', severity: 'error', entityId: 3, message: "entity 3 claims parent 1 but that parent's children omit it" },
        ]);
    });

    it('flags a parent cycle', () => {
        const s = clean();
        s.entities[0].parent = 2;
        s.entities[1].children = [1];
        s.entities[1].children.push(3);
        s.entities.unshift({ id: 3, name: 'Branch', parent: 2, children: [], components: [] });
        expect(validateScene(s)).toEqual([{
            code: 'parent-cycle', severity: 'error', entityId: 2, message: 'parent cycle detected: 2 → 1 → 2',
        }]);
    });

    it('reports the first cycle using the original record for a repeated ID', () => {
        const scene = clean();
        scene.entities[0].parent = 1;
        scene.entities[0].children = [1, 2];
        scene.entities.push({ id: 3, name: 'Other cycle', parent: 3, children: [3], components: [] });
        scene.entities.push({ id: 1, name: 'Duplicate root', parent: null, children: [], components: [] });
        expect(validateScene(scene).filter(d => d.code === 'parent-cycle')).toEqual([{
            code: 'parent-cycle', severity: 'error', entityId: 1, message: 'parent cycle detected: 1 → 1',
        }]);
    });

    it('accepts a forest — a scene has no single root', () => {
        const s = clean();
        s.entities.push({ id: 3, name: 'Camera', parent: null, children: [], components: [] });
        expect(validateScene(s)).toEqual([]);
    });

    it('warns, not errors, on a reference to an entity that is gone', () => {
        defineComponent('Follower', { target: 0 }, { entityFields: ['target'] });
        const s = clean();
        s.entities[1].components.push({ type: 'Follower', data: { target: 42 } });
        const found = validateScene(s).filter((d) => d.code === 'dangling-entity-ref');
        expect(found).toHaveLength(1);
        expect(found[0].severity).toBe('warning');
    });

    it('reads 0 as "no reference" rather than a dangling one', () => {
        defineComponent('Watcher', { target: 0 }, { entityFields: ['target'] });
        const s = clean();
        s.entities[1].components.push({ type: 'Watcher', data: { target: 0 } });
        expect(validateScene(s)).toEqual([]);
    });

    it('identifies missing slots in a skin without changing valid joints or empty entries', () => {
        ensureBuiltinComponentsRegistered();
        const scene = clean();
        const joints = Object.freeze([2, 0, 41, 2, -1, 42]);
        scene.entities[0].components.push({ type: 'MeshSkin', data: { joints } });
        expect(validateScene(scene)).toEqual([
            expect.objectContaining({ code: 'dangling-entity-ref', severity: 'warning', entityId: 1, field: 'MeshSkin.joints[2]' }),
            expect.objectContaining({ code: 'dangling-entity-ref', severity: 'warning', entityId: 1, field: 'MeshSkin.joints[5]' }),
        ]);
        expect(joints).toEqual([2, 0, 41, 2, -1, 42]);
    });

    it('recognizes external IDs while binding a scene reference list', () => {
        const routes = defineComponent('ExternalRoutes', { targets: [] as number[] }, { entityFields: ['targets'] });
        const scene = clean();
        scene.entities[0].components.push({ type: 'ExternalRoutes', data: { targets: [2, 50, 51] } });
        const world = new World();
        const shared = world.spawn();
        const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
        try {
            const loaded = loadSceneData(world, scene, new Map([[50, shared]]));
            expect(world.get(loaded.get(1)!, routes).targets).toEqual([loaded.get(2), shared, 0]);
            const warnings = warn.mock.calls.filter(([, message]) => message.startsWith('dangling-entity-ref'));
            expect(warnings).toEqual([['scene', expect.stringContaining('ExternalRoutes.targets[2]')]]);
        } finally {
            warn.mockRestore();
        }
    });

    it('reports malformed UI reference slots separately from missing numeric IDs', () => {
        const tabTargets = defineComponent('SceneTabTargets', { pages: [] as number[] }, { entityFields: ['pages'] });
        const scene = clean();
        const pages = [2, '2', null, -1, {}, 1.5, 41];
        scene.entities[0].components.push({ type: 'SceneTabTargets', data: { pages } });
        const world = new World();
        const diagnostics = validateScene(scene);
        const loaded = loadSceneData(world, scene);

        expect(diagnostics.map(d => [d.code, d.field])).toEqual([
            ['invalid-entity-ref', 'SceneTabTargets.pages[1]'],
            ['invalid-entity-ref', 'SceneTabTargets.pages[4]'],
            ['invalid-entity-ref', 'SceneTabTargets.pages[5]'],
            ['dangling-entity-ref', 'SceneTabTargets.pages[6]'],
        ]);
        expect(world.get(loaded.get(1)!, tabTargets).pages).toEqual([loaded.get(2), 0, 0, 0, 0, 0, 0]);
        expect(pages).toEqual([2, '2', null, -1, {}, 1.5, 41]);
    });
});

describe('loadSceneData refuses what it cannot honour', () => {
    it('keeps diagnostic order and the existing world when fatal findings accompany broken links', () => {
        const world = new World();
        const retained = world.spawn();
        const scene = clean();
        scene.entities[0].children.push(99);
        scene.entities[1].parent = 50;
        scene.entities.push({ id: 1, name: 'Duplicate', parent: null, children: [], components: [] });
        const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
        try {
            expect(() => resetWorldTo(world, scene)).toThrow(/duplicate-id/);
            expect(warn.mock.calls.map(([, message]) => message.split(':')[0])).toEqual([
                'inconsistent-topology', 'missing-child', 'missing-parent',
            ]);
            expect(world.getAllEntities()).toEqual([retained]);
        } finally { warn.mockRestore(); }
    });

    it('refuses a duplicate id rather than keeping whichever came last', () => {
        const world = new World();
        const s = clean();
        s.entities.push({ id: 1, name: 'Impostor', parent: null, children: [], components: [] });
        expect(() => loadSceneData(world, s)).toThrow(/duplicate-id/);
    });

    it('refuses a parent cycle', () => {
        const world = new World();
        const s = clean();
        s.entities[0].parent = 2;
        s.entities[1].children = [1];
        expect(() => loadSceneData(world, s)).toThrow(/parent-cycle/);
    });

    it('loads a scene whose findings are only warnings', () => {
        defineComponent('Chaser', { target: 0 }, { entityFields: ['target'] });
        const world = new World();
        const s = clean();
        s.entities[1].components.push({ type: 'Chaser', data: { target: 77 } });
        expect(loadSceneData(world, s).size).toBe(2);
    });

    it('rolls back a load when the world rejects a parent link', () => {
        const world = new World();
        const prior = world.spawn();
        vi.spyOn(world, 'trySetParent').mockReturnValueOnce(false);
        expect(() => loadSceneData(world, clean())).toThrow(/Sword.*Player/);
        expect(world.getAllEntities()).toEqual([prior]);
    });

    it('rolls back if an entity is removed at the last load phase', () => {
        const world = new World();
        const prior = world.spawn();
        expect(() => loadSceneData(world, clean(), undefined, phase => {
            if (phase === 'spawn.hierarchy') world.despawn(world.getAllEntities().at(-1)!);
        })).toThrow(/removed during scene load/);
        expect(world.getAllEntities()).toEqual([prior]);
    });

    it.each(['duplicate', 'cycle', 'future'] as const)('preserves the current world when a replacement has a %s', (problem) => {
        const world = new World();
        const entity = world.spawn();
        const State = defineComponent('ReplacementTestState', { value: 0 });
        world.insert(entity, State, { value: 17 });
        const replacement = clean();
        if (problem === 'duplicate') replacement.entities.push(replacement.entities[0]!);
        if (problem === 'cycle') replacement.entities[0]!.parent = 2;
        if (problem === 'future') replacement.version = SCENE_FORMAT_VERSION + 1;
        expect(() => resetWorldTo(world, replacement)).toThrow();
        expect(world.getAllEntities()).toEqual([entity]);
        expect(world.get(entity, State).value).toBe(17);
    });
});
