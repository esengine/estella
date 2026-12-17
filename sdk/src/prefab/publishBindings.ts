// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    publishBindings.ts
 * @brief   Split a scene delta into edits an asset can hold and bindings kept on the instance.
 */
import { INVALID_ENTITY } from '../types';
import { canonicalComponentType, upgradeEntityComponents } from '../scene/legacyComponents';
import { baselineRefIds, type DiffBaselineEntity } from './diff';
import { mapComponentRefs, mapOverrideRefs, type PrefabEntityFields } from './entityRef';
import type { SourceDelta } from './sceneInstance';
import type { PrefabOverride } from './types';
import { isPrefabChildOrder, PREFAB_ADDRESS_SEP } from './types';

type AssetEdits = Pick<SourceDelta, 'overrides' | 'added'>;

/** A collapsed scene delta uses strings for prefab links and numbers for live scene targets. */
export function isSceneTarget(value: unknown): value is number {
    return typeof value === 'number' && value > 0 && value !== 0xffffffff;
}

/** Keep each external binding on the scene instance. A shared list keeps its local entries and order. */
export function sharedPrefabEdits(delta: AssetEdits, readBaseline: () => {
    entities: readonly DiffBaselineEntity[];
    addresses?: ReadonlyMap<string, number>;
}, entityFieldsOf?: PrefabEntityFields): AssetEdits {
    // An asset's entity table can attach children only to its own authored ids.
    // A scene attachment below a mounted member, and its subtree, stay on the instance.
    const local = new Set<string>();
    if (delta.added.some(a => a.parentId?.includes(PREFAB_ADDRESS_SEP))) {
        const children = new Map<string, string[]>();
        for (const a of delta.added) {
            if (!a.parentId) continue;
            if (a.parentId.includes(PREFAB_ADDRESS_SEP)) local.add(a.prefabEntityId);
            const group = children.get(a.parentId);
            if (group) group.push(a.prefabEntityId);
            else children.set(a.parentId, [a.prefabEntityId]);
        }
        for (const parent of local) for (const child of children.get(parent) ?? []) local.add(child);
    }
    const privateTarget = (v: unknown) => isSceneTarget(v) || (typeof v === 'string' && local.has(v));
    let entities: Map<string, DiffBaselineEntity> | undefined;
    let addresses: ReadonlyMap<string, number> | undefined;
    let ids: Map<number, string>;
    const sourceField = (entity: string, type: string, field: string): unknown => {
        if (!entities) {
            const baseline = readBaseline();
            addresses = baseline.addresses;
            entities = new Map(baseline.entities.map(e => [e.prefabEntityId, e]));
            ids = baselineRefIds(baseline.entities);
        }
        const id = addresses?.get(entity);
        const resolved = id === undefined ? entity : ids.get(id) ?? entity;
        const canonical = canonicalComponentType(type);
        return entities.get(resolved)?.components.find(c => canonicalComponentType(c.type) === canonical)?.data[field];
    };
    const stableRef = (ref: unknown) => typeof ref === 'string' ? ref : typeof ref === 'number' ? ids.get(ref) ?? INVALID_ENTITY : INVALID_ENTITY;

    const overrides: PrefabOverride[] = [];
    for (const patch of delta.overrides) {
        if (patch.type === 'parent' && typeof patch.value === 'string' && local.has(patch.value)) continue;
        if (patch.type === 'children_order' && isPrefabChildOrder(patch.value)) {
            if (!local.has(patch.prefabEntityId)) {
                const value = patch.value.filter(id => !local.has(id));
                if (value.length > 1) overrides.push({ ...patch, value });
            }
            continue;
        }
        let privateBinding = false;
        const next = mapOverrideRefs(patch, (v, field, index) => {
            if (!privateTarget(v)) return typeof v === 'number' ? INVALID_ENTITY : v;
            privateBinding = true;
            if (patch.type === 'property' && index === undefined) return INVALID_ENTITY;
            const value = sourceField(patch.prefabEntityId, patch.componentData?.type ?? patch.componentType!, field);
            return stableRef(index === undefined ? value : Array.isArray(value) ? value[index] : undefined);
        }, entityFieldsOf);
        if (privateBinding && patch.type === 'property') {
            if (!Array.isArray(patch.value) || patch.value.every(privateTarget)) continue;
            const base = sourceField(patch.prefabEntityId, patch.componentType!, patch.propertyName!);
            if (Array.isArray(base) && Array.isArray(next.value) && base.length === next.value.length
                && next.value.every((v, i) => v === stableRef(base[i]))) continue;
        }
        overrides.push(next);
    }
    const added = delta.added.filter(entity => !local.has(entity.prefabEntityId)).map(entity => {
        const member = { ...entity, components: entity.components.map(comp => ({ ...comp, data: { ...comp.data } })) };
        upgradeEntityComponents(member);
        for (const comp of member.components) {
            mapComponentRefs(comp, v => typeof v === 'number' || privateTarget(v) ? INVALID_ENTITY : v, entityFieldsOf);
        }
        return member;
    });
    return { overrides, added };
}
