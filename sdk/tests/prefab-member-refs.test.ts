// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    prefab-member-refs.test.ts
 * @brief   A field that names a member inside a prefab instance finds that member after a load.
 *
 *          The file gives a member no id - the loader allocates one, and keeps clear of every id a field names - so a
 *          field that held the member's id named nothing once the scene was opened again. The field now holds the
 *          instance's id and the row says which member, and the loader points the field at the member it made.
 */
import { describe, it, expect } from 'vitest';
import { expandScenePrefabs, type SceneData } from '../src/scene/scene';
import type { PrefabData } from '../src/prefab/types';
import { validateScene } from '../src/scene/validateScene';
import '../src/physics/PhysicsComponents';

const REF = 'mechanism.esprefab';
const prefab: PrefabData = { version: '2', name: 'Mechanism', rootEntityId: 'root', entities: [
    { prefabEntityId: 'root', name: 'Root', parent: null, children: ['body'], visible: true,
        components: [{ type: 'HingeJoint2D', data: { connectedEntity: 'body' } }] },
    { prefabEntityId: 'body', name: 'Body', parent: 'root', children: [], visible: true, components: [] },
] };
const load = async (ref: string) => (ref === REF ? structuredClone(prefab) : null);
const instance = (id: number, extra: Record<string, unknown> = {}) =>
    ({ id, parent: null, prefab: REF, overrides: [], added: [], removed: [], ...extra });
const scene = (entities: unknown[]): SceneData => ({ version: 1, name: 'test', entities } as unknown as SceneData);
const joint = (row: SceneData['entities'][number] | undefined) =>
    row?.components.find(c => c.type === 'HingeJoint2D')?.data.connectedEntity;
const memberOf = (out: SceneData, root: number, name: string) =>
    out.entities.find(e => e.name === name && (e.id === root || e.parent === root))!.id;

describe('a field naming a prefab member', () => {
    it('from an ordinary entity finds the member the loader made', async () => {
        const out = await expandScenePrefabs(scene([
            instance(5),
            { id: 9, name: 'Holder', parent: null, children: [],
                components: [{ type: 'HingeJoint2D', data: { connectedEntity: 5 } }],
                prefabMemberRefs: [{ component: 'HingeJoint2D', field: 'connectedEntity', member: 'body' }] },
        ]), load);
        const holder = out.entities.find(e => e.id === 9)!;
        expect(joint(holder)).toBe(memberOf(out, 5, 'Body'));
        expect(joint(holder)).not.toBe(5);
        expect(holder).not.toHaveProperty('prefabMemberRefs');
    });

    it('from a member of another instance finds it too', async () => {
        const out = await expandScenePrefabs(scene([
            instance(5),
            instance(6, {
                overrides: [{ type: 'property', prefabEntityId: 'root', componentType: 'HingeJoint2D', propertyName: 'connectedEntity', value: 5 }],
                prefabMemberRefs: [{ component: 'HingeJoint2D', field: 'connectedEntity', member: 'body', holder: 'root' }],
            }),
        ]), load);
        expect(joint(out.entities.find(e => e.id === 6))).toBe(memberOf(out, 5, 'Body'));
        // The instance's own link inside the prefab still finds its own member.
        expect(joint(out.entities.find(e => e.id === 5))).toBe(memberOf(out, 5, 'Body'));
    });

    it('names no entity when the instance no longer has the member', async () => {
        const out = await expandScenePrefabs(scene([
            instance(5, { removed: ['body'] }),
            { id: 9, name: 'Holder', parent: null, children: [],
                components: [{ type: 'HingeJoint2D', data: { connectedEntity: 5 } }],
                prefabMemberRefs: [{ component: 'HingeJoint2D', field: 'connectedEntity', member: 'body' }] },
        ]), load);
        expect(joint(out.entities.find(e => e.id === 9))).toBe(0);
    });

    it('is checked by the file validator', () => {
        const issues = validateScene(scene([
            instance(6, { prefabMemberRefs: [{ component: 'HingeJoint2D', field: 'connectedEntity', member: 'body' }] }),
        ]));
        expect(issues).toEqual([expect.objectContaining({ code: 'malformed-entity' })]);
    });
});
