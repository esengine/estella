// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    validate.ts
 * @brief   Structural prefab validation and stale-override detection.
 */
import type {
    PrefabData,
    PrefabEntityData,
    PrefabEntityId,
    PrefabOverride,
} from './types';
import { isPrefabChildOrder, PREFAB_ADDRESS_SEP } from './types';
import { canonicalComponentType } from '../scene/legacyComponents';
import { matchesOverrideComponent } from './override';
import {
    checkDocumentIds,
    checkDocumentTopology,
    checkParentCycle,
    checkEntityRefs,
    createEntityRefChecker,
    type DiagnosticSink,
    type DocumentDiagnostic,
    type DocumentDiagnosticSeverity,
    type DocumentNode,
} from '../document/diagnostics';

export interface StaleOverride {
    override: PrefabOverride;
    reason: string;
    site: 'variant' | 'nested' | 'instance';
    /** For nested sites, the nested prefab's entity id whose overrides list it came from. */
    nestedAt?: PrefabEntityId;
}

export interface ValidateResult {
    stale: StaleOverride[];
    /** Ids listed in `children` with no entity entry. This and the fields below are soft checks of what flatten throws on. */
    orphanedChildren: PrefabEntityId[];
    /** Ids on more than one entry, so overrides and diffs could address the wrong one. */
    duplicateIds: PrefabEntityId[];
    /** Ids containing the reserved address separator. */
    invalidIds: PrefabEntityId[];
}

interface OverrideEntityIndex {
    byId: Map<PrefabEntityId, PrefabEntityData>;
    firstDuplicates: Map<PrefabEntityId, PrefabEntityData> | undefined;
}

function indexOverrideEntities(prefab: PrefabData, duplicateIds?: PrefabEntityId[]): OverrideEntityIndex {
    const byId = new Map<PrefabEntityId, PrefabEntityData>();
    let firstDuplicates: OverrideEntityIndex['firstDuplicates'];
    for (const entity of prefab.entities) {
        const id = entity.prefabEntityId;
        const previous = byId.get(id);
        if (previous) {
            duplicateIds?.push(id);
            firstDuplicates ??= new Map();
            if (!firstDuplicates.has(id)) firstDuplicates.set(id, previous);
        }
        byId.set(id, entity);
    }
    return { byId, firstDuplicates };
}

function createOverrideLookup(prefab: PrefabData, ownIndex: OverrideEntityIndex, load?: (ref: string) => PrefabData | null) {
    let dependencyIndexes: WeakMap<PrefabData, OverrideEntityIndex | null> | undefined;
    const indexFor = (target: PrefabData): OverrideEntityIndex => {
        if (target === prefab) return ownIndex;
        const indexes = dependencyIndexes ??= new WeakMap();
        let index = indexes.get(target);
        if (!index) {
            index = indexOverrideEntities(target);
            indexes.set(target, index);
        }
        return index;
    };
    const readDependencyEntity = (target: PrefabData, id: PrefabEntityId): PrefabEntityData | undefined => {
        let index = ownIndex;
        if (target !== prefab) {
            const indexes = dependencyIndexes ??= new WeakMap();
            const cached = indexes.get(target);
            if (cached === undefined) {
                // A document consulted only once does not pay to build an index.
                indexes.set(target, null);
                return target.entities.find(entity => entity.prefabEntityId === id);
            }
            index = cached ?? indexFor(target);
        }
        // Preserve which record a dependency lookup reads in a malformed document.
        return index.firstDuplicates?.get(id) ?? index.byId.get(id);
    };
    return (target: PrefabData, address: string) =>
        overrideTarget(target, indexFor(target).byId, address, readDependencyEntity, load);
}

/**
 * Find overrides whose entity or component no longer exists, without flattening.
 * Without `options.loadPrefab`, nested overrides cannot be verified and are skipped.
 */
export function validateOverrides(
    prefab: PrefabData,
    options?: {
        instanceOverrides?: readonly PrefabOverride[];
        loadPrefab?: (path: string) => PrefabData | null;
    },
): ValidateResult {
    const stale: StaleOverride[] = [];
    const orphanedChildren: PrefabEntityId[] = [];
    const duplicateIds: PrefabEntityId[] = [];
    const invalidIds: PrefabEntityId[] = [];

    const ownIndex = indexOverrideEntities(prefab, duplicateIds);
    const resolveOverride = createOverrideLookup(prefab, ownIndex, options?.loadPrefab);

    for (const e of prefab.entities) {
        if (e.prefabEntityId.includes(PREFAB_ADDRESS_SEP)) invalidIds.push(e.prefabEntityId);
        for (const childId of e.children) {
            if (!ownIndex.byId.has(childId)) orphanedChildren.push(childId);
        }
    }

    const checkAgainst = (
        overrides: readonly PrefabOverride[],
        target: PrefabData,
        site: StaleOverride['site'],
        nestedAt?: PrefabEntityId,
    ): void => {
        for (const o of overrides) {
            const entity = resolveOverride(target, o.prefabEntityId);
            if (entity === undefined) continue;
            if (!entity) {
                stale.push({
                    override: o,
                    reason: `entity "${o.prefabEntityId}" not found in "${target.name}"`,
                    site,
                    ...(nestedAt !== undefined ? { nestedAt } : {}),
                });
                continue;
            }
            const reason = reasonForOverride(o, entity);
            if (reason) {
                stale.push({
                    override: o,
                    reason,
                    site,
                    ...(nestedAt !== undefined ? { nestedAt } : {}),
                });
            }
        }
    };

    if (prefab.overrides) {
        checkAgainst(prefab.overrides, prefab, 'variant');
    }
    if (options?.instanceOverrides) {
        checkAgainst(options.instanceOverrides, prefab, 'instance');
    }

    if (options?.loadPrefab) {
        const loader = options.loadPrefab;
        for (const e of prefab.entities) {
            if (!e.nestedPrefab) continue;
            const nested = loader(e.nestedPrefab.prefabPath);
            if (!nested) continue;
            checkAgainst(e.nestedPrefab.overrides, nested, 'nested', e.prefabEntityId);
        }
    }

    return { stale, orphanedChildren, duplicateIds, invalidIds };
}

/** Missing documents are unverifiable. A missing member in a resolved asset is stale. */
function overrideTarget(prefab: PrefabData, index: Map<PrefabEntityId, PrefabEntityData>, address: string,
    readDependencyEntity: (document: PrefabData, id: PrefabEntityId) => PrefabEntityData | undefined,
    load?: (ref: string) => PrefabData | null): PrefabEntityData | null | undefined {
    let document = prefab, id = address;
    const seen = new Set<string>();
    for (;;) {
        const separator = id.indexOf(PREFAB_ADDRESS_SEP);
        const localId = separator < 0 ? id : id.slice(0, separator);
        const entity = document === prefab ? index.get(localId) : readDependencyEntity(document, localId);
        if (separator < 0 && entity && !entity.nestedPrefab) return entity;
        const ref = entity ? entity.nestedPrefab?.prefabPath : document.basePrefab;
        if (!ref) return null;
        if (!load || seen.has(ref)) return undefined;
        const next = load(ref);
        if (!next) return undefined;
        seen.add(ref);
        if (entity) id = separator < 0 ? next.rootEntityId : id.slice(separator + 1);
        document = next;
    }
}

function reasonForOverride(
    override: PrefabOverride,
    entity: PrefabEntityData,
): string | null {
    switch (override.type) {
        case 'property':
        case 'component_removed': {
            const type = override.componentType;
            if (!type) return 'missing componentType';
            const canonical = canonicalComponentType(type);
            const exists = entity.components.some(c => matchesOverrideComponent(c, canonical));
            return exists ? null : `component "${type}" not present on "${entity.prefabEntityId}"`;
        }
        case 'component_replaced':
        case 'component_added':
            // Both insert when absent, so they cannot be stale.
            return null;
        case 'metadata_removed': {
            const key = override.metadataKey;
            if (!key) return 'missing metadataKey';
            const present = entity.metadata && Object.prototype.hasOwnProperty.call(entity.metadata, key);
            return present ? null : `metadata key "${key}" not present on "${entity.prefabEntityId}"`;
        }
        case 'metadata_set':
        case 'name':
        case 'visibility':
        case 'children_order':
        case 'parent':
            // Assembly reconciles these edits against the surviving topology.
            return null;
    }
}

// =============================================================================
// Full asset validation
// =============================================================================

export type PrefabDiagnosticSeverity = DocumentDiagnosticSeverity;
export type PrefabDiagnostic = DocumentDiagnostic;

export interface ValidatePrefabOptions {
    /** Without it, nested overrides and dependency cycles go unchecked. */
    loadPrefab?: (path: string) => PrefabData | null;
    instanceOverrides?: readonly PrefabOverride[];
}

const prefabNode = (e: PrefabEntityData): DocumentNode => ({
    id: e.prefabEntityId,
    parent: e.parent,
    children: e.children,
    components: e.components,
});

/**
 * Every problem in a prefab asset, for each gate (editor open/save, load, cook,
 * CI); it never throws. Errors mean flatten would throw or misbehave; warnings
 * (stale overrides, dangling refs) still load.
 */
export function validatePrefab(
    prefab: PrefabData,
    options?: ValidatePrefabOptions,
): PrefabDiagnostic[] {
    const diags: PrefabDiagnostic[] = [];
    const push: DiagnosticSink = (code, severity, message, entityId, field): void => {
        diags.push({
            code,
            severity,
            message,
            ...(entityId !== undefined ? { entityId } : {}),
            ...(field !== undefined ? { field } : {}),
        });
    };

    const nodes: DocumentNode[] = prefab.entities.map(prefabNode);
    const nodeById = checkDocumentIds(nodes, push);
    const ownIndex = indexOverrideEntities(prefab);
    const { byId } = ownIndex;
    for (const e of prefab.entities) {
        if (e.prefabEntityId.includes(PREFAB_ADDRESS_SEP)) {
            push('invalid-id', 'error', `entity id "${e.prefabEntityId}" contains the reserved separator "${PREFAB_ADDRESS_SEP}"`, e.prefabEntityId);
        }
    }

    if (!byId.has(prefab.rootEntityId)) {
        push('root-missing', 'error', `rootEntityId "${prefab.rootEntityId}" is not an entity in the prefab`, prefab.rootEntityId);
    }

    // A prefab has one root, so a second parentless entity is adrift, not a sibling.
    for (const e of prefab.entities) {
        if (e.parent === null && e.prefabEntityId !== prefab.rootEntityId) {
            push('detached-entity', 'error', `entity "${e.prefabEntityId}" has parent=null but is not the root`, e.prefabEntityId);
        }
    }
    checkDocumentTopology(nodes, nodeById, push);

    checkParentCycle(nodeById, push);

    if (byId.has(prefab.rootEntityId)) {
        const reachable = new Set<PrefabEntityId>();
        const queue: PrefabEntityId[] = [prefab.rootEntityId];
        for (let head = 0; head < queue.length; head++) {
            const cur = queue[head];
            if (reachable.has(cur)) continue;
            reachable.add(cur);
            for (const c of byId.get(cur)?.children ?? []) if (byId.has(c)) queue.push(c);
        }
        for (const e of prefab.entities) {
            if (!reachable.has(e.prefabEntityId)) {
                push('unreachable', 'error', `entity "${e.prefabEntityId}" is not reachable from the root "${prefab.rootEntityId}"`, e.prefabEntityId);
            }
        }
    }

    const resolveOverride = createOverrideLookup(prefab, ownIndex, options?.loadPrefab);
    // Component refs use the same composed addresses as overrides; members of an
    // unresolved dependency are unverifiable.
    checkEntityRefs(nodes, createEntityRefChecker(nodeById, push, (v) => typeof v !== 'string'
        || ((prefab.basePrefab !== undefined || v.includes(PREFAB_ADDRESS_SEP)) && resolveOverride(prefab, v) !== null)));

    const checkOverrides = (
        overrides: readonly PrefabOverride[],
        target: PrefabData,
        site: string,
    ): void => {
        for (const o of overrides) {
            const shape = overrideShapeError(o);
            if (shape) {
                push('invalid-override', 'error', `${site} override on "${o.prefabEntityId}": ${shape}`, o.prefabEntityId);
                continue;
            }
            const entity = resolveOverride(target, o.prefabEntityId);
            if (entity === undefined) continue;
            if (!entity) {
                push('stale-override', 'warning', `${site} override targets "${o.prefabEntityId}", not found in "${target.name}"`, o.prefabEntityId);
                continue;
            }
            const reason = reasonForOverride(o, entity);
            if (reason) push('stale-override', 'warning', `${site} override on "${o.prefabEntityId}": ${reason}`, o.prefabEntityId);
        }
    };
    if (prefab.overrides) checkOverrides(prefab.overrides, prefab, 'variant');
    if (options?.instanceOverrides) checkOverrides(options.instanceOverrides, prefab, 'instance');
    if (options?.loadPrefab) {
        const loader = options.loadPrefab;
        for (const e of prefab.entities) {
            if (!e.nestedPrefab) continue;
            const nested = loader(e.nestedPrefab.prefabPath);
            if (nested) checkOverrides(e.nestedPrefab.overrides, nested, `nested@${e.prefabEntityId}`);
        }
        detectDependencyCycle(prefab, loader, push);
    }

    return diags;
}

function overrideShapeError(o: PrefabOverride): string | null {
    switch (o.type) {
        case 'property':
            if (!o.componentType) return 'missing componentType';
            if (o.propertyName === undefined) return 'missing propertyName';
            return null;
        case 'component_added':
        case 'component_replaced':
            if (!o.componentData || typeof o.componentData.type !== 'string') return 'missing componentData.type';
            if (typeof o.componentData.data !== 'object' || o.componentData.data === null) return 'missing componentData.data';
            return null;
        case 'component_removed':
            return o.componentType ? null : 'missing componentType';
        case 'name':
            return typeof o.value === 'string' ? null : 'name value must be a string';
        case 'visibility':
            return typeof o.value === 'boolean' ? null : 'visibility value must be a boolean';
        case 'parent':
            return typeof o.value === 'string' || o.value === null
                ? null
                : 'parent value must be a stable entity id or null';
        case 'children_order':
            return isPrefabChildOrder(o.value) ? null : 'child order must be an array of stable entity IDs';
        case 'metadata_set':
        case 'metadata_removed':
            return typeof o.metadataKey === 'string' ? null : 'missing metadataKey';
        default:
            return `unknown override type "${(o as { type: string }).type}"`;
    }
}

function detectDependencyCycle(
    prefab: PrefabData,
    loadPrefab: (path: string) => PrefabData | null,
    push: (code: string, severity: PrefabDiagnosticSeverity, message: string, entityId?: PrefabEntityId) => void,
): void {
    const stack = new Set<string>();
    let reported = false;

    const depsOf = (p: PrefabData): string[] => {
        const deps: string[] = [];
        if (p.basePrefab) deps.push(p.basePrefab);
        for (const e of p.entities) if (e.nestedPrefab) deps.push(e.nestedPrefab.prefabPath);
        return deps;
    };

    const walk = (p: PrefabData): void => {
        if (reported) return;
        for (const dep of depsOf(p)) {
            if (stack.has(dep)) {
                push('dependency-cycle', 'error', `prefab dependency cycle involving "${dep}"`);
                reported = true;
                return;
            }
            const child = loadPrefab(dep);
            if (!child) continue;
            stack.add(dep);
            walk(child);
            stack.delete(dep);
            if (reported) return;
        }
    };
    walk(prefab);
}
