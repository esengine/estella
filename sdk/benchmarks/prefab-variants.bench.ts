// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { bench, describe } from 'vitest';
import { flattenPrefab } from '../src/prefab/flatten';
import { PREFAB_FORMAT_VERSION, type PrefabData, type PrefabEntityData } from '../src/prefab/types';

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
