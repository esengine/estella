// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sceneEntry.ts
 * @brief   The two kinds of scene-file entity row, shared by the loader and the validator.
 */
import type { PrefabInstanceEntry } from '../prefab/sceneInstance';
import type { SceneComponentData, SceneEntityData } from './scene';
import { canonicalComponentType } from './legacyComponents';

/**
 * A prefab-instance entry is a delta over a `.esprefab` asset. The runtime
 * expands it through the same `flattenPrefab` core the editor uses, so a saved
 * prefab scene loads identically in both.
 */
export type SceneEntry = SceneEntityData | PrefabInstanceEntry;

export function isPrefabEntry(e: SceneEntry): e is PrefabInstanceEntry {
    return typeof (e as PrefabInstanceEntry | null)?.prefab === 'string';
}

/** Visit references authored in one scene row, including the scene-side parts of a prefab instance. */
export function visitSceneEntryEntityReferences(
    entry: SceneEntry, entityFieldsOf: (type: string) => readonly string[],
    visit: (type: string, field: string, reference: unknown, index?: number, member?: string) => void,
): void {
    const field = (type: string, key: string, value: unknown, member?: string): void => {
        if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) visit(type, key, value[i], i, member);
        } else visit(type, key, value, undefined, member);
    };
    const component = ({ type, data }: SceneComponentData, member?: string): void => {
        for (const key of entityFieldsOf(canonicalComponentType(type))) field(type, key, data?.[key], member);
    };
    if (!isPrefabEntry(entry)) {
        for (const row of entry.components ?? []) component(row);
        return;
    }
    for (const override of entry.overrides) {
        const { type, componentType, propertyName, componentData } = override;
        if (type === 'property' && componentType && propertyName !== undefined
            && entityFieldsOf(canonicalComponentType(componentType)).includes(propertyName)) {
            field(componentType, propertyName, override.value, override.prefabEntityId);
        } else if ((type === 'component_added' || type === 'component_replaced') && componentData) {
            component(componentData, override.prefabEntityId);
        }
    }
    for (const member of entry.added ?? []) {
        for (const row of member.components ?? []) component(row, member.prefabEntityId);
    }
}
