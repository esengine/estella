// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    entityRef.ts
 * @brief   Translate entity-reference fields between prefab-local and runtime ids.
 */
import type { ComponentData, PrefabEntityId, PrefabOverride } from './types';
import { getComponent } from '../ecs/component';
import { mapEntityRefField } from '../ecs/entityRefField';
import { INVALID_ENTITY } from '../types';
import { hasOwn } from '../util/ownProperties';
import { canonicalComponentType } from '../scene/legacyComponents';

type RefMapper = (value: unknown, field: string, index?: number) => unknown;
export type PrefabEntityFields = (type: string) => readonly string[];
export const registeredPrefabEntityFields: PrefabEntityFields = type => getComponent(type)?.entityFields ?? [];

/** Translate only declared fields present on this component. The caller owns its data. */
export function mapComponentRefs(component: ComponentData, map: RefMapper, fieldsOf = registeredPrefabEntityFields): void {
    for (const field of fieldsOf(canonicalComponentType(component.type))) {
        if (hasOwn(component.data, field)) component.data[field] = mapEntityRefField(component.data[field], (v, i) => map(v, field, i));
    }
}

/** Translate the references written by one edit, leaving the input and inherited fields alone. */
export function mapOverrideRefs(patch: PrefabOverride, map: RefMapper, fieldsOf = registeredPrefabEntityFields): PrefabOverride {
    if (patch.type === 'property' && patch.componentType && patch.propertyName !== undefined
        && fieldsOf(canonicalComponentType(patch.componentType)).includes(patch.propertyName)) {
        const field = patch.propertyName;
        return { ...patch, value: mapEntityRefField(patch.value, (v, i) => map(v, field, i)) };
    }
    if ((patch.type === 'component_added' || patch.type === 'component_replaced') && patch.componentData) {
        const componentData = { ...patch.componentData, data: { ...patch.componentData.data } };
        mapComponentRefs(componentData, map, fieldsOf);
        return { ...patch, componentData };
    }
    return patch;
}

/** Asset files may use numeric local ids. Scene deltas use strings for local links and numbers for scene links. */
export function prefabRef(value: unknown, ids: ReadonlyMap<PrefabEntityId, number>): unknown {
    if (typeof value === 'string') return ids.get(value);
    if (typeof value === 'number' && value !== INVALID_ENTITY) {
        return ids.get(String(value)) ?? (ids as ReadonlyMap<unknown, number>).get(value) ?? value;
    }
    return value;
}

export function instanceRef(value: unknown, ids: ReadonlyMap<PrefabEntityId, number>): unknown {
    return typeof value === 'string' ? ids.get(value) ?? INVALID_ENTITY : value;
}

/**
 * Remap entity fields from prefab-local ids to runtime ids. Strings, and numbers
 * that name a prefab entity, resolve through `idMapping`; any other number is
 * taken as a runtime id and kept, so partly remapped components round-trip.
 */
export function remapComponentEntityRefs(
    components: ComponentData[],
    idMapping: Map<PrefabEntityId, number>,
    entityFieldsOf?: PrefabEntityFields,
): void {
    remapPrefabReferences(components, idMapping, entityFieldsOf);
}

export function remapPrefabReferences(components: ComponentData[], idMapping: Map<PrefabEntityId, number>, fieldsOf?: PrefabEntityFields): void {
    const resolve = (value: unknown) => typeof value === 'string' ? instanceRef(value, idMapping) : prefabRef(value, idMapping);
    for (const comp of components) mapComponentRefs(comp, resolve, fieldsOf);
}
