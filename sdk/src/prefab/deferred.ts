// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    deferred.ts
 * @brief   Virtual prefab instances: seen when authoring, made when they are used.
 *
 * An instance whose root carries `deferred: true` in its metadata is a virtual node. The editor shows it expanded like any other
 * instance (nothing about authoring changes: it can be looked at, selected and edited without running anything), but a scene
 * that is loaded to run makes only its root, in the place it has, and keeps a record of what the rest would be made from. The
 * contents are made when somebody asks for them (`UIPages`, or `openDeferred`), under that same root.
 *
 * The mark is ordinary prefab metadata, so it can be set where it belongs: on a prefab's root (every use of the prefab is
 * virtual), on a nested slot (that mounting is), or as an override on one instance in a scene (that instance is).
 */
import { isPrefabChildOrder, MAX_PREFAB_NESTING_DEPTH, type PrefabData, type PrefabEntityId, type PrefabOverride, type ProcessedEntity } from './types';
import { mapOverrideRefs, type PrefabEntityFields } from './entityRef';
import { validatePrefabAssemblyTopology } from './assemblyTopology';

/** The metadata key that makes an instance virtual. */
export const DEFERRED_KEY = 'deferred';

/** The metadata key a scene instance carries when it is one layout of a page that has several (a phone's, say): `?expand-virtual` leaves such an instance out, as the layouts would stand side by side. */
export const VARIANT_KEY = 'variant';

/** What stands in for a virtual instance until it is opened. `id` is the entity the root was made as. */
export interface DeferredRecord {
    id: number;
    /** The prefab the contents come from. */
    prefab: string;
    /** The overrides the instance carries, in the prefab's own address space. */
    overrides: PrefabOverride[];
    /** Scene removals to apply when this instance opens, relative to its prefab. */
    removed?: PrefabEntityId[];
    /** Scene source ids needed by the page when it is built later. */
    externalIds?: number[];
}

/** Store local links as prefab addresses. Capture only the scene ids actually referenced by overrides. */
export function deferredBindings(overrides: readonly PrefabOverride[],
    project: (patch: PrefabOverride, value: unknown) => unknown = (_patch, value) => value,
    entityFieldsOf?: PrefabEntityFields): Pick<DeferredRecord, 'overrides' | 'externalIds'> {
    const external = new Set<number>();
    const mapped = overrides.map(patch => {
        if (patch.type === 'children_order' && isPrefabChildOrder(patch.value)) {
            const value = patch.value.map(id => project(patch, id)).filter(id => typeof id === 'string');
            return { ...patch, value };
        }
        return mapOverrideRefs({ ...patch }, value => {
            const ref = project(patch, value);
            if (typeof ref === 'number' && ref > 0 && ref !== 0xffffffff) external.add(ref);
            return ref;
        }, entityFieldsOf);
    });
    return { overrides: mapped, ...(external.size ? { externalIds: [...external] } : {}) };
}

/** Read the effective root marker before choosing how much of a prefab to expand. */
export function isDeferredInstance(prefab: PrefabData, overrides: readonly PrefabOverride[],
    loadPrefab?: (ref: string) => PrefabData | null): boolean {
    const rootId = prefab.rootEntityId;
    const instanceMark = deferredOverride(rootId, overrides);
    if (instanceMark !== undefined) return instanceMark;
    let authored: boolean | undefined;
    let layer: PrefabData | null = prefab;
    for (let depth = 0; layer && depth <= MAX_PREFAB_NESTING_DEPTH; depth++) {
        // A derived patch wins over every base patch and any authored root.
        const mark = layer.overrides && deferredOverride(rootId, layer.overrides);
        if (mark !== undefined) return mark;
        // The nearest authored root replaces the inherited root wholesale.
        if (authored === undefined) {
            const root = layer.entities.find(entity => entity.prefabEntityId === rootId);
            if (root) authored = root.metadata?.[DEFERRED_KEY] === true;
        }
        if (!layer.basePrefab || !loadPrefab) break;
        layer = loadPrefab(layer.basePrefab);
    }
    return authored ?? false;
}

function deferredOverride(rootId: PrefabEntityId, patches: readonly PrefabOverride[]): boolean | undefined {
    for (let i = patches.length - 1; i >= 0; i--) {
        const patch = patches[i];
        if (patch.prefabEntityId !== rootId || patch.metadataKey !== DEFERRED_KEY) continue;
        if (patch.type === 'metadata_set') return patch.value === true;
        if (patch.type === 'metadata_removed') return false;
    }
    return undefined;
}

/** Whether an instance's overrides only touch what a root-only stand-in has. Anything that moves entities about cannot wait. */
export function canDefer(overrides: readonly PrefabOverride[], prefab: PrefabData): boolean {
    return !overrides.some((o) => o.type === 'parent' && o.prefabEntityId !== prefab.rootEntityId);
}

/**
 * The prefab cut down to its root, with no children and no nested slots: what a virtual instance is made as. Null for a variant,
 * whose root is only known once its base has been merged; the caller then flattens it whole and cuts the result.
 */
export function rootOnly(prefab: PrefabData): PrefabData | null {
    if (prefab.basePrefab) return null;
    // Validate the authored graph before projecting it, while its child records are still present.
    const root = validatePrefabAssemblyTopology(prefab).get(prefab.rootEntityId);
    if (!root || root.nestedPrefab) return null;
    return { ...prefab, entities: [{ ...root, children: [] }],
        ...(prefab.overrides ? { overrides: rootOverrides(prefab, prefab.overrides) } : {}) };
}

/** Reuse the validated projection for repeated mounts of the same source in one expansion. */
export function createPrefabRootProjector(): typeof rootOnly {
    let projections: Map<PrefabData, PrefabData | null> | undefined;
    return prefab => {
        projections ??= new Map();
        let root = projections.get(prefab);
        if (root === undefined) {
            root = rootOnly(prefab);
            projections.set(prefab, root);
        }
        return root;
    };
}

/** Overrides that address the root itself: the only ones a root-only stand-in can use. */
export function rootOverrides(prefab: PrefabData, overrides: readonly PrefabOverride[]): PrefabOverride[] {
    return overrides.filter((o) => o.prefabEntityId === prefab.rootEntityId);
}

/** An expanded instance cut down to its root: the same root, no children, nothing else. */
export function cutToRoot(entities: readonly ProcessedEntity[], rootId: number): ProcessedEntity[] {
    const root = entities.find((e) => e.id === rootId);
    return root ? [{ ...root, children: [] }] : [];
}
