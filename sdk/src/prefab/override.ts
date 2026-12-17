// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    override.ts
 * @brief   Apply prefab overrides to instance entities or to a prefab source.
 */
import type {
    ComponentData,
    PrefabData,
    PrefabEntityId,
    PrefabOverride,
} from './types';
import { cloneComponentData } from './clone';
import { setOwn } from '../util/ownProperties';
import { canonicalComponentType } from '../scene/legacyComponents';

/** The edit and its target may have been written under different component names. */
export function matchesOverrideComponent(component: ComponentData, canonicalType: string): boolean {
    return component.type === canonicalType || canonicalComponentType(component.type) === canonicalType;
}

/** Satisfied by both `ProcessedEntity` and `PrefabEntityData`, so one routine edits instances and sources. */
export interface OverrideTarget {
    prefabEntityId: PrefabEntityId;
    name: string;
    visible: boolean;
    components: ComponentData[];
    metadata?: Record<string, unknown>;
}

export function bucketOverridesByEntity(
    overrides: readonly PrefabOverride[],
): Map<PrefabEntityId, PrefabOverride[]> {
    const buckets = new Map<PrefabEntityId, PrefabOverride[]>();
    for (const o of overrides) {
        const list = buckets.get(o.prefabEntityId);
        if (list) list.push(o);
        else buckets.set(o.prefabEntityId, [o]);
    }
    return buckets;
}

export function applyOverrides(
    entity: OverrideTarget,
    overrides: readonly PrefabOverride[] | undefined,
): void {
    if (!overrides || overrides.length === 0) return;
    for (const override of overrides) {
        // Callers may pass an unbucketed list.
        if (override.prefabEntityId !== entity.prefabEntityId) continue;

        switch (override.type) {
            case 'property':
                if (override.componentType && override.propertyName !== undefined) {
                    const type = canonicalComponentType(override.componentType);
                    const comp = entity.components.find(c => matchesOverrideComponent(c, type));
                    if (comp) {
                        setOwn(comp.data, override.propertyName, cloneComponentData({ value: override.value }).value);
                    }
                }
                break;
            case 'name':
                if (typeof override.value === 'string') {
                    entity.name = override.value;
                }
                break;
            case 'visibility':
                if (typeof override.value === 'boolean') {
                    entity.visible = override.value;
                }
                break;
            case 'component_added':
                if (override.componentData) {
                    const type = canonicalComponentType(override.componentData.type);
                    const exists = entity.components.some(c => matchesOverrideComponent(c, type));
                    if (!exists) {
                        entity.components.push({
                            type,
                            data: cloneComponentData(override.componentData.data),
                        });
                    }
                }
                break;
            case 'component_replaced':
                if (override.componentData) {
                    const type = canonicalComponentType(override.componentData.type);
                    const existing = entity.components.find(c => matchesOverrideComponent(c, type));
                    if (existing) {
                        existing.data = cloneComponentData(override.componentData.data);
                    } else {
                        entity.components.push({
                            type,
                            data: cloneComponentData(override.componentData.data),
                        });
                    }
                }
                break;
            case 'component_removed':
                if (override.componentType) {
                    const type = canonicalComponentType(override.componentType);
                    entity.components = entity.components.filter(c => !matchesOverrideComponent(c, type));
                }
                break;
            case 'metadata_set':
                if (typeof override.metadataKey === 'string') {
                    if (!entity.metadata) entity.metadata = {};
                    setOwn(entity.metadata, override.metadataKey, cloneComponentData({ value: override.value }).value);
                }
                break;
            case 'metadata_removed':
                if (typeof override.metadataKey === 'string' && entity.metadata) {
                    Reflect.deleteProperty(entity.metadata, override.metadataKey);
                    if (Object.keys(entity.metadata).length === 0) {
                        delete entity.metadata;
                    }
                }
                break;
        }
    }
}

/**
 * A copy of `source` with `overrides` baked in as its base ("Apply to Prefab");
 * `source` is not mutated. Entities the instance added or removed are not
 * folded in; the caller handles those.
 */
export function applyOverridesToSource(
    source: PrefabData,
    overrides: readonly PrefabOverride[],
): PrefabData {
    const next = JSON.parse(JSON.stringify(source)) as PrefabData;
    if (overrides.length === 0) return next;
    const buckets = bucketOverridesByEntity(overrides);
    for (const entity of next.entities) {
        const bucket = buckets.get(entity.prefabEntityId);
        if (bucket) applyOverrides(entity, bucket);
    }
    return next;
}
