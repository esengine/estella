// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    diff.ts
 * @brief   Diff instance entities against a prefab baseline into overrides.
 */
import type {
    ComponentData,
    PrefabData,
    PrefabEntityId,
    PrefabOverride,
    ProcessedEntity,
} from './types';
import { mapEntityRefField } from '../ecs/entityRefField';
import { mapComponentRefs, registeredPrefabEntityFields, type PrefabEntityFields } from './entityRef';
import { canonicalComponentType } from '../scene/legacyComponents';
import { INVALID_ENTITY } from '../types';
import { hasOwn } from '../util/ownProperties';

/**
 * Inverse of {@link remapComponentEntityRefs}: an unchanged intra-instance ref
 * must diff equal, or it becomes an override holding a session-specific runtime
 * id that dangles after reload. Refs outside the instance stay numeric.
 */
function normalizeEntityRef(value: unknown, runtimeToPrefabId: Map<number, PrefabEntityId>): unknown {
    return mapEntityRefField(value, (ref) => {
        if (typeof ref === 'number') {
            const prefabId = runtimeToPrefabId.get(ref);
            if (prefabId !== undefined) return prefabId;
        }
        return ref;
    });
}

export interface DiffOptions {
    /** Reference fields for the caller's component schema. Defaults to the runtime registry. */
    entityFieldsOf?: PrefabEntityFields;
    /** Metadata keys that never diff, such as selection markers or `prefab:source` on the instance root. */
    ignoreMetadataKeys?: readonly string[];
    /** Names of instance entities left out of the diff, such as editor-only scaffolding. */
    ignoreEntityNames?: readonly string[];
    /** Float equality tolerance; 0 (the default) is exact. */
    floatEpsilon?: number;
}

/**
 * The minimal overrides that turn a flat `source` into `instance`: applying them
 * to `flattenPrefab(source)` reproduces `instance` up to runtime ids. Entities
 * new to the instance come back in `untracked`, and source entities missing from
 * it in `orphanedSourceIds`, since no override type removes an entity.
 */
export function diffAgainstSource(
    source: PrefabData,
    instance: readonly ProcessedEntity[],
    options?: DiffOptions,
): {
    overrides: PrefabOverride[];
    untracked: ProcessedEntity[];
    orphanedSourceIds: PrefabEntityId[];
} {
    // Only a flat prefab's `entities` are its baseline; a nested prefab's mounted
    // children are absent there, so diff it with diffEntities on a flattened one.
    return diffEntities(source.entities, instance, options);
}

/** What {@link diffEntities} reads: raw `PrefabEntityData` (string refs) or a flattened `ProcessedEntity` (runtime refs). */
export interface DiffBaselineEntity {
    prefabEntityId: PrefabEntityId;
    name: string;
    visible: boolean;
    components: ComponentData[];
    metadata?: Record<string, unknown>;
    /** Present on flattened baselines so their entity refs map back to stable ids. */
    id?: number;
    /** Stable id (raw) or runtime id (flattened); `undefined` skips parent diffing for the entity. */
    parent?: PrefabEntityId | number | null;
}

/** A parent outside the instance maps to null. */
function toStableParent(
    parent: PrefabEntityId | number | null | undefined,
    refMap: Map<number, PrefabEntityId>,
): PrefabEntityId | null {
    if (parent === null || parent === undefined) return null;
    if (typeof parent === 'string') return parent;
    return refMap.get(parent) ?? null;
}

/**
 * Diff `instance` against `baseline` by stable address. Entity refs on both
 * sides are mapped to stable ids first, so an unchanged reference diffs equal
 * whichever side holds runtime numbers.
 */
export function diffEntities(
    baseline: readonly DiffBaselineEntity[],
    instance: readonly ProcessedEntity[],
    options?: DiffOptions,
): {
    overrides: PrefabOverride[];
    untracked: ProcessedEntity[];
    orphanedSourceIds: PrefabEntityId[];
} {
    const baselineById = new Map<PrefabEntityId, DiffBaselineEntity>();
    for (const e of baseline) baselineById.set(e.prefabEntityId, e);

    const instanceByPrefabId = new Map<PrefabEntityId, ProcessedEntity>();
    for (const e of instance) instanceByPrefabId.set(e.prefabEntityId, e);

    const baseRefMap = baselineRefIds(baseline);
    const instRefMap = new Map<number, PrefabEntityId>();
    for (const e of instance) instRefMap.set(e.id, e.prefabEntityId);

    const ignoredMeta = new Set(options?.ignoreMetadataKeys ?? []);
    const ignoredNames = new Set(options?.ignoreEntityNames ?? []);
    const eps = options?.floatEpsilon ?? 0;
    const fieldsOf = options?.entityFieldsOf ?? registeredPrefabEntityFields;

    const overrides: PrefabOverride[] = [];
    const untracked: ProcessedEntity[] = [];
    const orphanedSourceIds: PrefabEntityId[] = [];

    for (const instEntity of instance) {
        if (ignoredNames.has(instEntity.name)) continue;
        const base = baselineById.get(instEntity.prefabEntityId);
        if (!base) {
            untracked.push(instEntity);
            continue;
        }

        if (instEntity.name !== base.name) {
            overrides.push({
                prefabEntityId: instEntity.prefabEntityId,
                type: 'name',
                value: instEntity.name,
            });
        }
        if (instEntity.visible !== base.visible) {
            overrides.push({
                prefabEntityId: instEntity.prefabEntityId,
                type: 'visibility',
                value: instEntity.visible,
            });
        }

        // The root never diffs: its instance parent lies outside the instance and
        // maps to null like its baseline parent. The scene entry owns its attach point.
        if (base.parent !== undefined) {
            const baseParent = toStableParent(base.parent, baseRefMap);
            const instParent = toStableParent(instEntity.parent, instRefMap);
            if (baseParent !== instParent) {
                overrides.push({
                    prefabEntityId: instEntity.prefabEntityId,
                    type: 'parent',
                    value: instParent,
                });
            }
        }

        diffMetadata(base.metadata, instEntity.metadata, ignoredMeta, instEntity.prefabEntityId, overrides);
        diffComponents(base.components, instEntity.components, instEntity.prefabEntityId, eps, overrides, baseRefMap, instRefMap, fieldsOf);
    }

    for (const [id] of baselineById) {
        if (!instanceByPrefabId.has(id)) orphanedSourceIds.push(id);
    }

    return { overrides, untracked, orphanedSourceIds };
}

function diffMetadata(
    srcMeta: Record<string, unknown> | undefined,
    instMeta: Record<string, unknown> | undefined,
    ignored: Set<string>,
    entityId: PrefabEntityId,
    out: PrefabOverride[],
): void {
    const src = srcMeta ?? {};
    const inst = instMeta ?? {};
    const keys = new Set<string>([...Object.keys(src), ...Object.keys(inst)]);
    for (const key of keys) {
        if (ignored.has(key)) continue;
        const inSrc = hasOwn(src, key);
        const inInst = hasOwn(inst, key);
        if (inInst && !inSrc) {
            out.push({ prefabEntityId: entityId, type: 'metadata_set', metadataKey: key, value: inst[key] });
        } else if (!inInst && inSrc) {
            out.push({ prefabEntityId: entityId, type: 'metadata_removed', metadataKey: key });
        } else if (inInst && inSrc && !deepEqual(src[key], inst[key])) {
            out.push({ prefabEntityId: entityId, type: 'metadata_set', metadataKey: key, value: inst[key] });
        }
    }
}

function diffComponents(
    baseComps: readonly ComponentData[],
    instComps: readonly ComponentData[],
    entityId: PrefabEntityId,
    eps: number,
    out: PrefabOverride[],
    baseRefMap: Map<number, PrefabEntityId>,
    instRefMap: Map<number, PrefabEntityId>,
    fieldsOf: PrefabEntityFields,
): void {
    const baseByType = new Map<string, ComponentData>();
    for (const c of baseComps) baseByType.set(c.type, c);
    const instByType = new Map<string, ComponentData>();
    for (const c of instComps) instByType.set(c.type, c);

    for (const [type] of baseByType) {
        if (!instByType.has(type)) {
            out.push({ prefabEntityId: entityId, type: 'component_removed', componentType: type });
        }
    }

    for (const [type, instComp] of instByType) {
        const baseComp = baseByType.get(type);
        if (!baseComp) {
            const componentData = { type, data: deepClone(instComp.data) };
            mapComponentRefs(componentData, ref => typeof ref === 'number' ? instRefMap.get(ref) ?? ref : ref, fieldsOf);
            out.push({
                prefabEntityId: entityId,
                type: 'component_added',
                componentData,
            });
            continue;
        }

        // Per-property overrides let the Inspector revert one field without the whole component.
        const entityFields = fieldsOf(canonicalComponentType(type));
        const baseData = baseComp.data;
        const instData = instComp.data;
        // Preserve source field order before appending instance-only fields.
        const keys = Object.keys(baseData);
        const baseKeyCount = keys.length;
        for (const key of Object.keys(instData)) {
            if (!hasOwn(baseData, key)) keys.push(key);
        }
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]!;
            const fromBase = i < baseKeyCount;
            // Absent instance fields keep their source values, even when the
            // field name also exists on Object.prototype.
            if (fromBase && !hasOwn(instData, key)) continue;
            const baseValue = fromBase ? baseData[key] : undefined;
            const instanceValue = instData[key];
            const isEntityRef = entityFields.includes(key);
            const a = isEntityRef ? normalizeEntityRef(baseValue, baseRefMap) : baseValue;
            const b = isEntityRef ? normalizeEntityRef(instanceValue, instRefMap) : instanceValue;
            if (!deepEqual(a, b, eps)) {
                out.push({
                    prefabEntityId: entityId,
                    type: 'property',
                    componentType: type,
                    propertyName: key,
                    value: deepClone(b),
                });
            }
        }
    }
}

/** Translate flattened ids and numeric ids in older assets back to stable addresses. */
export function baselineRefIds(baseline: readonly DiffBaselineEntity[]): Map<number, PrefabEntityId> {
    const ids = new Map<number, PrefabEntityId>();
    for (const e of baseline) {
        if (e.id !== undefined) ids.set(e.id, e.prefabEntityId);
        else {
            const id = Number(e.prefabEntityId);
            if (Number.isSafeInteger(id) && id !== INVALID_ENTITY && String(id) === e.prefabEntityId) ids.set(id, e.prefabEntityId);
        }
    }
    return ids;
}

function deepEqual(a: unknown, b: unknown, eps = 0): boolean {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number') {
        if (Number.isNaN(a) && Number.isNaN(b)) return true;
        return eps > 0 ? Math.abs(a - b) <= eps : false;
    }
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i], eps)) return false;
        return true;
    }
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const ak = Object.keys(ao);
    const bk = Object.keys(bo);
    if (ak.length !== bk.length) return false;
    for (const k of ak) if (!hasOwn(bo, k) || !deepEqual(ao[k], bo[k], eps)) return false;
    return true;
}

function deepClone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
}
