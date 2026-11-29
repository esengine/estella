// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    component-rename-upgrade.test.ts
 * @brief   A file written under a component's old name loads under its new one.
 *
 *          A component's name is the key its data is stored under, so renaming
 *          one is a change to every file that holds it. A scene and a prefab go
 *          through the same door, and both are checked here: an upgrade that ran
 *          on only one of the two leaves the other naming a component the engine
 *          no longer has, which loads as a scene with no lights in it.
 */
import { describe, it, expect } from 'vitest';
import { expandScenePrefabs, migrateSceneData, SCENE_FORMAT_VERSION, type SceneData } from '../src/scene/scene';
import { migratePrefabData } from '../src/prefab/migrate';
import { applyDeltaToSource, buildVariant, expandEntry, type PrefabInstanceEntry, type SourceDelta } from '../src/prefab/sceneInstance';
import type { PrefabData } from '../src/prefab/types';
import { validateOverrides, validatePrefab } from '../src/prefab/validate';
import { validateScene } from '../src/scene/validateScene';
import { needsComponentUpgrade, RENAMED_COMPONENT_TYPES } from '../src/scene/legacyComponents';
import '../src/physics/PhysicsComponents';

const sceneWith = (components: { type: string; data: Record<string, unknown> }[]): SceneData =>
    ({
        version: 1,
        name: 'test',
        entities: [{ id: 0, name: 'Entity', parent: null, children: [], components }],
    } as unknown as SceneData);

const componentsOf = (scene: SceneData) => scene.entities[0]!.components;

function jointPrefab(): PrefabData {
    return { version: '2', name: 'Mechanism', rootEntityId: 'root', entities: [
        { prefabEntityId: 'root', name: 'Root', parent: null, children: ['body'], visible: true,
            components: [{ type: 'HingeJoint2D', data: { connectedEntity: 'body' } }] },
        { prefabEntityId: 'body', name: 'Body', parent: 'root', children: [], visible: true, components: [] },
    ] };
}

describe('a component renamed by an engine upgrade', () => {
    it('reports a broken joint reference under its authored name in scenes and prefabs', () => {
        const type = 'RevoluteJoint';
        const scene = sceneWith([{ type, data: { connectedEntity: 9 } }]);
        const prefab: PrefabData = { version: '2', name: 'Mechanism', rootEntityId: 'root', entities: [{
            prefabEntityId: 'root', name: 'Root', parent: null, children: [], visible: true,
            components: [{ type, data: { connectedEntity: 'missing-body' } }],
        }] };
        for (const result of [validateScene(scene), validatePrefab(prefab)]) {
            expect(result).toEqual([expect.objectContaining({ code: 'dangling-entity-ref', field: `${type}.connectedEntity` })]);
        }
        expect(scene.entities[0].components[0].type).toBe(type);
        expect(prefab.entities[0].components[0].type).toBe(type);
    });

    it('arrives under its new name with its data intact', () => {
        const { data, migrated } = migrateSceneData(sceneWith([
            { type: 'Light2D', data: { type: 2, intensity: 0.7 } },
            { type: 'Mesh2D', data: { lit: true, layer: 3 } },
        ]));
        expect(migrated).toBe(true);
        const types = componentsOf(data).map((c) => c.type);
        expect(types).toEqual(['Light', 'MeshRenderer']);
        // The rename must not be a drop-and-recreate: what the file said is what
        // the component holds.
        expect(componentsOf(data)[0]!.data).toEqual({ type: 2, intensity: 0.7 });
        expect(componentsOf(data)[1]!.data).toEqual({ lit: true, layer: 3 });
    });

    it('takes a joint all the way to the current name in one pass', () => {
        // Two generations of spelling in one file, and the map is applied ONCE, so
        // a chain has to be collapsed in it: stopping at the intermediate name
        // leaves a component the loader has never heard of.
        const { data, migrated } = migrateSceneData(sceneWith([
            { type: 'RevoluteJoint', data: { connectedEntity: 4, enableMotor: true } },
            { type: 'WeldJoint2D', data: { linearHertz: 30 } },
            { type: 'PrismaticJoint2D', data: { lowerTranslation: -50 } },
        ]));
        expect(migrated).toBe(true);
        expect(componentsOf(data).map((c) => c.type))
            .toEqual(['HingeJoint2D', 'FixedJoint2D', 'SliderJoint2D']);
        expect(componentsOf(data)[0]!.data).toEqual({ connectedEntity: 4, enableMotor: true });
    });

    it('is idempotent — a file already using the new name is left alone', () => {
        const { migrated } = migrateSceneData(sceneWith([
            { type: 'Light', data: { type: 2 } },
            { type: 'MeshRenderer', data: { lit: true } },
        ]));
        expect(migrated).toBe(false);
    });

    it('is answered by needsComponentUpgrade, which callers ask before copying', () => {
        for (const [before, after] of RENAMED_COMPONENT_TYPES) {
            expect(needsComponentUpgrade({ components: [{ type: before, data: {} }] })).toBe(true);
            expect(needsComponentUpgrade({ components: [{ type: after, data: {} }] })).toBe(false);
        }
    });

    it('upgrades a prefab through the same door', () => {
        const { data, migrated } = migratePrefabData({
            version: '2',
            rootEntityId: 'root',
            entities: [{
                prefabEntityId: 'root',
                name: 'Lamp',
                parent: null,
                children: [],
                visible: true,
                components: [{ type: 'Light2D', data: { intensity: 2 } }],
            }],
        });
        expect(migrated).toBe(true);
        expect(data.entities[0]!.components[0]!.type).toBe('Light');
        expect(data.entities[0]!.components[0]!.data['intensity']).toBe(2);
    });

    it('applies legacy instance edits to migrated prefab components and remaps local joint references', async () => {
        const prefab: PrefabData = {
            version: '2', rootEntityId: 'root', name: 'Assembly',
            entities: [
                { prefabEntityId: 'root', name: 'Root', parent: null, children: ['body'], visible: true,
                    components: [{ type: 'Mesh2D', data: { mesh: 3 } }, { type: 'Light2D', data: { intensity: 2 } },
                        { type: 'RevoluteJoint', data: { connectedEntity: 0 } }] },
                { prefabEntityId: 'body', name: 'Body', parent: 'root', children: [], visible: true, components: [] },
            ],
        };
        const entry: PrefabInstanceEntry = {
            id: 8, parent: null, prefab: 'assembly.esprefab', added: [], removed: [],
            overrides: [
                { prefabEntityId: 'root', type: 'property', componentType: 'RevoluteJoint2D', propertyName: 'connectedEntity', value: 'body' },
                { prefabEntityId: 'root', type: 'component_replaced', componentData: { type: 'Mesh2D', data: { mesh: 7 } } },
                { prefabEntityId: 'root', type: 'component_removed', componentType: 'Light2D' },
                { prefabEntityId: 'root', type: 'component_added', componentData: { type: 'Mesh2D', data: { mesh: 11 } } },
            ],
        };
        const scene = { version: SCENE_FORMAT_VERSION, name: 'Instance', entities: [entry] } as unknown as SceneData;
        const original = structuredClone(entry);
        const expanded = await expandScenePrefabs(scene, async () => prefab);
        const body = expanded.entities.find(entity => entity.name === 'Body')!;
        expect(expanded.entities.find(entity => entity.id === 8)!.components).toEqual([
            { type: 'MeshRenderer', data: { mesh: 7 } },
            { type: 'HingeJoint2D', data: { connectedEntity: body.id } },
        ]);
        expect(validateOverrides(migratePrefabData(prefab).data, { instanceOverrides: entry.overrides }).stale).toEqual([]);
        expect(entry).toEqual(original);
    });

    it('normalizes components added to an instance before exposing its expanded entities', async () => {
        const entry: PrefabInstanceEntry = { id: 8, parent: null, prefab: 'mechanism.esprefab', removed: [], overrides: [], added: [{
            prefabEntityId: 'arm', name: 'Arm', parentId: 'root', visible: true, components: [
                { type: 'RevoluteJoint', data: { connectedEntity: 'body' } },
                { type: 'Mesh2D', data: { mesh: 7 } },
                { type: 'StateMachine', data: {} },
            ],
        }] };
        const scene = { version: SCENE_FORMAT_VERSION, name: 'Instance', entities: [entry] } as unknown as SceneData;
        const original = structuredClone(entry);
        const expanded = await expandScenePrefabs(scene, async () => jointPrefab());
        const body = expanded.entities.find(entity => entity.name === 'Body')!;
        expect(expanded.entities.find(entity => entity.name === 'Arm')?.components).toEqual([
            { type: 'HingeJoint2D', data: { connectedEntity: body.id } },
            { type: 'MeshRenderer', data: { mesh: 7 } },
        ]);
        expect(entry).toEqual(original);
    });

    it.each(['source', 'variant'])('keeps the inherited body when publishing a legacy replacement to a %s', target => {
        const base = jointPrefab();
        const delta: SourceDelta = { removed: [], overrides: [{
            type: 'component_replaced', prefabEntityId: 'root',
            componentData: { type: 'RevoluteJoint', data: { connectedEntity: 70, enableMotor: true } },
        }], added: [{ prefabEntityId: 'arm', name: 'Arm', parentId: 'root', visible: true,
            components: [{ type: 'Mesh2D', data: { mesh: 7 } }] }] };
        const original = structuredClone({ base, delta });
        const asset = target === 'source' ? applyDeltaToSource(base, delta) : buildVariant(base, 'base', 'Variant', delta);
        let id = 100;
        const { entities } = expandEntry(asset, { id: 8, parent: null, prefab: 'result', overrides: [], added: [], removed: [] }, () => id++, () => base);
        const body = entities.find(entity => entity.name === 'Body')!;
        expect(entities.find(entity => entity.id === 8)?.components[0]).toEqual({
            type: 'HingeJoint2D', data: { connectedEntity: body.id, enableMotor: true },
        });
        expect(asset.entities.find(entity => entity.prefabEntityId === 'arm')?.components[0]?.type).toBe('MeshRenderer');
        expect({ base, delta }).toEqual(original);
    });

    it('suffixes the flat physics set without touching the solid one', () => {
        const { data, migrated } = migrateSceneData(sceneWith([
            { type: 'RigidBody', data: { bodyType: 2, gravityScale: 0.5 } },
            { type: 'BoxCollider', data: { halfExtents: { x: 1, y: 2 } } },
            { type: 'CircleCollider', data: { radius: 3 } },
            { type: 'CapsuleCollider', data: { radius: 1, halfHeight: 2 } },
            { type: 'SegmentCollider', data: { density: 4 } },
            { type: 'CharacterController', data: { skinWidth: 2 } },
            { type: 'DistanceJoint', data: { length: 5 } },
            // The names a careless rename eats: every one of these already ends
            // in a plane, and a second suffix is a component nothing can load.
            { type: 'RigidBody3D', data: { gravityScale: 1 } },
            { type: 'BoxCollider3D', data: { isSensor: true } },
            { type: 'CapsuleCollider3D', data: { radius: 1 } },
            { type: 'CharacterController3D', data: { slopeLimit: 45 } },
            { type: 'DistanceJoint3D', data: { minDistance: 1 } },
        ]));
        expect(migrated).toBe(true);
        expect(componentsOf(data).map((c) => c.type)).toEqual([
            'RigidBody2D', 'BoxCollider2D', 'CircleCollider2D', 'CapsuleCollider2D',
            'SegmentCollider2D', 'CharacterController2D', 'DistanceJoint2D',
            'RigidBody3D', 'BoxCollider3D', 'CapsuleCollider3D', 'CharacterController3D',
            'DistanceJoint3D',
        ]);
        expect(componentsOf(data)[0]!.data).toEqual({ bodyType: 2, gravityScale: 0.5 });
        expect(componentsOf(data)[5]!.data).toEqual({ skinWidth: 2 });
    });

    it('stamps the format version that tells an older engine to refuse the file', () => {
        const { data } = migrateSceneData(sceneWith([{ type: 'Light2D', data: {} }]));
        expect(data.version).toBe(SCENE_FORMAT_VERSION);
        expect(() => migrateSceneData({ ...data, version: SCENE_FORMAT_VERSION + 1 } as SceneData))
            .toThrow(/newer than this engine supports/);
    });
});
