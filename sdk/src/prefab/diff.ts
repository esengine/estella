// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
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
 * An entity-typed field on an instance holds a numeric runtime id; the source
 * prefab stores the prefab-local string id. Translate the runtime id back to its
 * prefab-local id (inverse of {@link remapComponentEntityRefs}) so an UNCHANGED
 * intra-instance ref diffs equal — otherwise every such field produces a spurious
 * override carrying a session-specific number that dangles on save+reload. A ref
 * that points outside the instance (unmapped) stays numeric, best-effort.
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
    /**
     * Metadata keys whose presence/value should not produce diffs. Editor
     * selection markers, per-panel UI state, and prefab-tracking metadata
     * that belongs on the *instance root* rather than the prefab itself
     * typically live here (e.g. `prefab:source`, `prefab:overrides`).
     */
    ignoreMetadataKeys?: readonly string[];
    /**
     * Entity names whose children should be excluded from the diff entirely
     * (useful for editor-only scaffolding entities).
     */
    ignoreEntityNames?: readonly string[];
    /**
     * Optional numeric tolerance for float equality checks. Defaults to 0
     * (exact equality). Raise to tame small FP drift from Transform math.
     */
    floatEpsilon?: number;
}

/**
 * Compute the minimal `PrefabOverride[]` that, applied to `source`, produces
 * the `instance` state. The editor calls this on every change to an instance
 * to keep `prefab:overrides` accurate.
 *
 * Contract:
 *   applyOverrides(flattenPrefab(source, [], ctx), diffAgainstSource(source, instance))
 *   reproduces `instance` modulo runtime id remapping.
 *
 * Current scope:
 *   - Handles property / component_added / component_replaced / component_removed
 *     / name / visibility / metadata_set / metadata_removed
 *   - Handles instance entities that are NEW relative to source (reports them
 *     via `untracked` — caller decides whether to surface as variant additions
 *     or error)
 *   - Does NOT yet emit "entity_removed" overrides (entity deletion from an
 *     instance has no override type today); missing entities are reported via
 *     `orphanedSourceIds`.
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
    // A flat prefab's own `entities` list IS its pristine baseline (entity-ref
    // fields already in prefab-local id space). Nested prefabs must diff against
    // a flattened baseline instead — {@link diffEntities} — since their children
    // are not present in `source.entities`.
    return diffEntities(source.entities, instance, options);
}

/** The subset of an entity {@link diffEntities} reads. `PrefabEntityData` (raw
 *  source, string entity-refs, no `id`) and `ProcessedEntity` (flattened
 *  baseline / instance, numeric entity-refs + `id`) both satisfy it. */
export interface DiffBaselineEntity {
    prefabEntityId: PrefabEntityId;
    name: string;
    visible: boolean;
    components: ComponentData[];
    metadata?: Record<string, unknown>;
    /** Runtime id — present on flattened baselines so their entity-ref fields
     *  normalise to stable-id space; absent on raw source entities. */
    id?: number;
    /** Parent for structural (re-parent) diffing. A raw source entity carries a
     *  stable `PrefabEntityId` string; a flattened baseline carries the runtime
     *  number (normalised through the baseline's own id map). `undefined` means a
     *  caller didn't supply it — parent diffing is then skipped for that entity. */
    parent?: PrefabEntityId | number | null;
}

/** Translate a parent link to stable-id space. Strings are already stable (raw
 *  source); numbers map through the side's runtime→stable map (a target outside
 *  the instance is unmapped → null). */
function toStableParent(
    parent: PrefabEntityId | number | null | undefined,
    refMap: Map<number, PrefabEntityId>,
): PrefabEntityId | null {
    if (parent === null || parent === undefined) return null;
    if (typeof parent === 'string') return parent;
    return refMap.get(parent) ?? null;
}

/**
 * Diff an `instance` against a `baseline` (both keyed by the stable
 * `prefabEntityId` — a composed `slot/localId` address once nesting is
 * involved). Entity-ref component fields are normalised on BOTH sides to their
 * own runtime-id→stable-id space, so an unchanged cross-reference diffs equal
 * regardless of which side carries volatile runtime numbers.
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

    // Each side's runtime id → its stable id, so entity-ref fields diff in
    // stable-id space instead of against volatile runtime numbers.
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

        // Structural re-parent: compare both parents in stable-id space. Skip when
        // the baseline didn't carry a parent (legacy caller). The instance root's
        // parent points OUTSIDE the instance (unmapped → null) and the prefab root's
        // baseline parent is null, so the root never diffs — its attach point is the
        // instance entry's own `parent`, not a prefab override.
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

        // Per-property diff keeps override list small and human-readable,
        // and lets Inspector "revert this field" work without dragging the
        // whole component along.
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
            // Entity refs diff (and store) in stable-id space so an unchanged
            // cross-reference isn't logged as a dangling numeric override — both
            // sides normalise through their own runtime-id→stable-id map.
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
