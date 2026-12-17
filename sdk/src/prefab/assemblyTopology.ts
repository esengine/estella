// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    assemblyTopology.ts
 * @brief   Parent/child topology checks and reparenting for prefab assembly.
 */
import { createChildLookup } from '../document/diagnostics';
import { checkParentCycle, duplicateDocumentIdMessage } from '../document/topology';
import { orderChildren } from '../ecs/hierarchy';
import { PREFAB_ADDRESS_SEP, type PrefabData, type PrefabEntityData, type PrefabEntityId, type PrefabOverride, type ProcessedEntity } from './types';

export class PrefabParentCycle extends Error {}

export function requireAcyclicPrefabTopology(
    byId: ReadonlyMap<PrefabEntityId, { parent?: PrefabEntityId | null }>, prefabName: string,
): void {
    checkParentCycle(byId, (_code, _severity, message) => {
        throw new PrefabParentCycle(`Prefab "${prefabName}" ${message}`);
    });
}

/** Validate the effective parent links, identifying members by their authored addresses. */
export function requireAcyclicPrefabParents(entities: readonly ProcessedEntity[], prefabName: string): void {
    const addresses = new Map(entities.map(entity => [entity.id, entity.prefabEntityId]));
    const links = new Map(entities.map(entity => [entity.prefabEntityId, {
        parent: entity.parent === null ? null : addresses.get(entity.parent),
    }]));
    requireAcyclicPrefabTopology(links, prefabName);
}

/** Move members using their stable addresses. The first scene-delta pass can leave missing targets for the added rows. */
export function applyParentOverrides(
    entities: ProcessedEntity[], overrides: readonly PrefabOverride[], rootId: number, fallbackToRoot: boolean,
): boolean {
    const parents = overrides.filter(override => override.type === 'parent');
    if (parents.length === 0) return false;
    const members = new Map(entities.map(entity => [entity.prefabEntityId, entity]));
    let changed = false;
    for (const override of parents) {
        const entity = members.get(override.prefabEntityId);
        if (!entity || entity.id === rootId) continue;
        const parent = override.value == null ? rootId
            : members.get(String(override.value))?.id ?? (fallbackToRoot ? rootId : undefined);
        if (parent !== undefined && parent !== entity.parent) {
            entity.parent = parent;
            changed = true;
        }
    }
    return changed;
}

/** Reconcile parent links with the prefab's child order. New children follow existing siblings. */
export function rebuildChildren(entities: ProcessedEntity[]): void {
    const childrenOf = new Map<number, number[]>();
    for (const e of entities) {
        if (e.parent == null) continue;
        const siblings = childrenOf.get(e.parent);
        if (siblings) siblings.push(e.id);
        else childrenOf.set(e.parent, [e.id]);
    }
    for (const e of entities) {
        const current = childrenOf.get(e.id);
        if (current) e.children = orderChildren(current, e.children);
        else if (e.children.length > 0) e.children = [];
    }
}

export function duplicatePrefabId(prefab: PrefabData, id: PrefabEntityId): Error {
    return new Error(`Prefab "${prefab.name}" ${duplicateDocumentIdMessage(id)}`);
}

/** Check the source records before assembling them or projecting only their root. */
export function validatePrefabAssemblyTopology(prefab: PrefabData): ReadonlyMap<PrefabEntityId, PrefabEntityData> {
    const byId = new Map<PrefabEntityId, PrefabEntityData>();
    for (const e of prefab.entities) {
        if (byId.has(e.prefabEntityId)) throw duplicatePrefabId(prefab, e.prefabEntityId);
        byId.set(e.prefabEntityId, e);
    }
    const hasChild = createChildLookup<PrefabEntityId>();

    for (const e of prefab.entities) {
        // The address separator is reserved so flatten can compose `slot/localId`
        // paths unambiguously — an authored id must never contain it.
        if (e.prefabEntityId.includes(PREFAB_ADDRESS_SEP)) {
            throw new Error(
                `Prefab "${prefab.name}" entity id "${e.prefabEntityId}" contains the ` +
                `reserved separator "${PREFAB_ADDRESS_SEP}". Authored prefab entity ids ` +
                `must not contain it.`,
            );
        }
        if (e.parent !== null) {
            const parent = byId.get(e.parent);
            if (!parent) {
                throw new Error(
                    `Prefab "${prefab.name}" entity "${e.prefabEntityId}" parent ` +
                    `"${e.parent}" does not exist.`,
                );
            }
            if (!hasChild(parent.children, e.prefabEntityId)) {
                throw new Error(
                    `Prefab "${prefab.name}" inconsistent topology: entity ` +
                    `"${e.prefabEntityId}" claims parent "${e.parent}" but the ` +
                    `parent's children list does not contain it. children is ` +
                    `the source of truth — fix by adding the child id there.`,
                );
            }
        }
        for (const childId of e.children) {
            const child = byId.get(childId);
            if (!child) {
                throw new Error(
                    `Prefab "${prefab.name}" entity "${e.prefabEntityId}" lists ` +
                    `child "${childId}" which does not exist.`,
                );
            }
            if (child.parent !== e.prefabEntityId) {
                throw new Error(
                    `Prefab "${prefab.name}" inconsistent topology: entity ` +
                    `"${e.prefabEntityId}" lists "${childId}" as a child but ` +
                    `the child's parent points elsewhere ("${child.parent ?? 'null'}").`,
                );
            }
        }
    }
    requireAcyclicPrefabTopology(byId, prefab.name);
    return byId;
}
