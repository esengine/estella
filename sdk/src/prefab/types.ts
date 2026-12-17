import type { DeferredRecord } from './deferred';
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    types.ts
 * @brief   Prefab asset, override and flattened-entity data shapes.
 */
export interface ComponentData {
    type: string;
    data: Record<string, unknown>;
}

/**
 * Opaque per-entity identity inside a prefab file (UUID, or a stringified
 * integer in migrated files). It is never reassigned or reused for the life of
 * the prefab, or existing instance overrides silently hit the wrong target.
 */
export type PrefabEntityId = string;

/**
 * Joins a flattened entity's address: `slotId/…/localId` across nesting
 * boundaries, so addresses stay unique within one instance even when a prefab
 * is mounted in several sibling slots. Authored ids must not contain it.
 */
export const PREFAB_ADDRESS_SEP = '/';

/** Shared by dependency discovery and prefab assembly. */
export const MAX_PREFAB_NESTING_DEPTH = 10;

export interface PrefabData {
    version: string;
    name: string;
    rootEntityId: PrefabEntityId;
    entities: PrefabEntityData[];
    /**
     * Makes this prefab a variant: its `entities` replace base entries with the
     * same `prefabEntityId` or add new ones, and `overrides` apply to the merge.
     */
    basePrefab?: string;
    /** Edits authored in this asset's address space, including targets inside mounted prefabs. */
    overrides?: PrefabOverride[];
}

export interface PrefabEntityData {
    prefabEntityId: PrefabEntityId;
    name: string;
    parent: PrefabEntityId | null;
    children: PrefabEntityId[];
    components: ComponentData[];
    visible: boolean;
    /**
     * Editor state that survives the prefab round trip (asset refs such as
     * `asset:Comp.field` → uuid, selection markers). The runtime ignores it.
     */
    metadata?: Record<string, unknown>;
    nestedPrefab?: NestedPrefabRef;
}

export interface NestedPrefabRef {
    prefabPath: string;
    overrides: PrefabOverride[];
}

/**
 * One edit to one entity of a prefab instance, and the on-disk shape a scene
 * stores it in. `component_added` inserts only when absent; `component_replaced`
 * upserts. `parent` (stable id, or null for the instance root) is applied by the
 * expand/collapse code, not `applyOverrides`, and never moves the instance root.
 *
 * @beta
 */
export interface PrefabOverride {
    prefabEntityId: PrefabEntityId;
    type:
        | 'property'
        | 'component_added'
        | 'component_replaced'
        | 'component_removed'
        | 'name'
        | 'visibility'
        | 'parent'
        | 'children_order'
        | 'metadata_set'
        | 'metadata_removed';
    componentType?: string;
    propertyName?: string;
    metadataKey?: string;
    value?: unknown;
    componentData?: ComponentData;
}

/** A `children_order` value. Children it does not list keep their relative order after the listed ones; listed ids that are missing are ignored. */
export function isPrefabChildOrder(value: unknown): value is readonly PrefabEntityId[] {
    return Array.isArray(value) && value.every(id => typeof id === 'string' && id.length > 0);
}

export interface ProcessedEntity {
    /** Runtime entity id assigned by the flatten allocator. */
    id: number;
    /** Stable identity from the source prefab; preserved for diff/override matching. */
    prefabEntityId: PrefabEntityId;
    name: string;
    parent: number | null;
    children: number[];
    components: ComponentData[];
    visible: boolean;
    metadata?: Record<string, unknown>;
}

export interface FlattenContext {
    allocateId: () => number;
    /** A scene entry may reserve its root id. Its allocator must return other, fresh ids. */
    rootId?: number;
    loadPrefab: (path: string) => PrefabData | null;
    visited?: Set<string>;
    depth?: number;
    /** When present, a virtual nested instance (see deferred.ts) is flattened to its root and recorded here; absent, all are whole. */
    deferred?: DeferredRecord[];
}

export interface FlattenResult {
    entities: ProcessedEntity[];
    rootId: number;
    /** Overrides that name no entity of the prefab; they change nothing and the caller reports them. */
    unresolved: PrefabOverride[];
}
