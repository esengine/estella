// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { bench, describe } from 'vitest';
import { flattenPrefab } from '../src/prefab/flatten';
import type { PrefabInstanceEntry } from '../src/prefab/sceneInstance';
import { PREFAB_FORMAT_VERSION, type PrefabData, type PrefabEntityData } from '../src/prefab/types';
import { expandScenePrefabs, SCENE_FORMAT_VERSION, type SceneData } from '../src/scene/scene';

function row(id: string, parent: string | null, i: number): PrefabEntityData {
    return { prefabEntityId: id, name: id, parent, children: [], visible: true,
        components: [{ type: i % 2 === 0 ? 'Sprite' : 'MeshRenderer', data: {} }] };
}

describe('Prefab assembly with mixed 2D and 3D content', () => {
    for (const count of [128, 4096]) {
        const root = row('root', null, 0);
        const originals = Array.from({ length: count }, (_, i) => row(`base-${i}`, 'root', i));
        root.children = originals.map(e => e.prefabEntityId);
        const base: PrefabData = { version: PREFAB_FORMAT_VERSION, name: 'base', rootEntityId: root.prefabEntityId,
            entities: [root, ...originals] };
        const layers = new Map<string, PrefabData>([[base.name, base]]);
        let leaf = base;
        for (let layer = 0; layer < 4; layer++) {
            const overrides = originals.slice(0, count / 4).map(e => ({ ...e, name: `${layer}-${e.name}` }));
            const added = Array.from({ length: count / 4 }, (_, i) => row(`variant-${layer}-${i}`, 'root', i));
            leaf = { ...base, name: `variant-${layer}`, basePrefab: leaf.name, entities: [...overrides, ...added] };
            layers.set(leaf.name, leaf);
        }
        const flatten = () => {
            let nextId = 1;
            return flattenPrefab(leaf, [], { allocateId: () => nextId++, loadPrefab: path => layers.get(path) ?? null });
        };
        bench(`flatten four variants over ${count} siblings`, () => { flatten(); }, {
            setup: () => {
                const { entities, rootId } = flatten();
                const parent = entities.find(e => e.id === rootId);
                if (entities.length !== 2 * count + 1 || parent?.children.length !== 2 * count
                    || !entities.some(e => e.prefabEntityId === 'base-0' && e.name === '3-base-0')) {
                    throw new Error('Prefab assembly lost a replacement or an added child');
                }
            },
            warmupTime: 600, time: 1200,
        });
    }
});

describe('Scene expansion with repeated deferred prefabs', () => {
    const root = { ...row('root', null, 0), metadata: { deferred: true } };
    const children = Array.from({ length: 1024 }, (_, i) => row(`child-${i}`, 'root', i));
    root.children = children.map(e => e.prefabEntityId);
    const prefab: PrefabData = { version: PREFAB_FORMAT_VERSION, name: 'page', rootEntityId: root.prefabEntityId,
        entities: [root, ...children] };
    for (const count of [1, 64]) {
        const mounts: PrefabInstanceEntry[] = Array.from({ length: count }, (_, i) => ({ id: i + 1, parent: null,
            prefab: 'page', overrides: [], added: [], removed: [] }));
        const scene: SceneData = { version: SCENE_FORMAT_VERSION, name: 'Pages', entities: mounts as unknown as SceneData['entities'] };
        const expand = () => expandScenePrefabs(scene, async () => prefab, { expandVirtual: false });
        bench(`expand a deferred 1024-child prefab with ${count} scene instance(s)`, async () => { await expand(); }, {
            setup: async () => {
                const expanded = await expand();
                if (expanded.entities.length !== count || expanded.deferredInstances?.length !== count) {
                    throw new Error('Scene expansion failed to leave the mounted page contents deferred');
                }
            },
            warmupTime: 600, time: 1200,
        });
    }
});
