// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Children, Parent } from './component';
import type { World } from './world';
import { isValidEntity, type Entity } from '../types';

type HierarchyReader = Pick<World, 'get' | 'has'> & Partial<Pick<World, 'getCppRegistry' | 'speculating'>>;

/** Read the current relationship even when the core changed it directly. */
export function parentEntity(world: HierarchyReader, entity: Entity): Entity | undefined {
    const core = !world.speculating ? world.getCppRegistry?.() : null;
    const parent = core?.hasParent && core.getParent
        ? core.hasParent(entity) ? core.getParent(entity).entity as Entity : undefined
        : world.has(entity, Parent) ? world.get(entity, Parent).entity : undefined;
    return parent !== undefined && isValidEntity(parent) ? parent : undefined;
}

/** Read sibling order even when a native write bypasses SDK membership caches. */
export function createChildOrderReader(world: World): (parent: Entity) => readonly Entity[] {
    const has = world.resolveHas(Children), read = world.resolveGetter(Children, 'retained');
    return parent => {
        if (has && !has(parent)) return [];
        return ((read ? read(parent) : world.tryGet(parent, Children)) as { entities?: Entity[] } | null)?.entities ?? [];
    };
}

/** Keep the displayed order of valid links and append any unlisted members. */
export function orderChildren<Id extends number>(members: Id[], order: readonly Id[]): Id[] {
    if (members.length < 2 || order.length === 0) return members;
    if (order.length === members.length && order.every((child, index) => child === members[index])) return members;
    const remaining = new Set(members);
    const ordered = order.filter(child => remaining.delete(child));
    for (const child of remaining) ordered.push(child);
    return ordered.every((child, index) => child === members[index]) ? members : ordered;
}

/** Place siblings in the same row slots so readers of legacy row order also see the hierarchy order. */
export function orderEntityRowsByChildren<Id extends number, T extends { id: Id; parent: Id | null }>(
    rows: T[], childrenOf: ReadonlyMap<Id, readonly Id[]>,
): void {
    if (childrenOf.size === 0) return;
    const next = new Map<Id, number>();
    let byId: Map<Id, T> | undefined;
    for (let i = 0; i < rows.length; i++) {
        const { id, parent } = rows[i];
        if (parent === null) continue;
        const siblings = childrenOf.get(parent);
        if (!siblings || siblings.length < 2) continue;
        const index = next.get(parent) ?? 0;
        next.set(parent, index + 1);
        const sibling = siblings[index];
        if (sibling === undefined || sibling === id) continue;
        if (!byId) {
            byId = new Map();
            for (const row of rows) {
                if (row.parent !== null && childrenOf.has(row.parent)) byId.set(row.id, row);
            }
        }
        rows[i] = byId.get(sibling) ?? rows[i];
    }
}

/** Cut surviving subtrees free before a batch of recursive despawns begins. */
export function detachSurvivingDescendants(
    world: World, roots: Iterable<Entity>, survives: (child: Entity) => boolean,
    detach: (world: World, child: Entity) => void,
): void {
    const parents = new Set(roots);
    const core = world.getCppRegistry?.();
    for (const parent of parents) {
        if (!world.valid(parent) || !(core ? core.hasChildren(parent) : world.has(parent, Children))) continue;
        // get() snapshots the native child list. Detaching one sibling can mutate that list.
        for (const child of world.get(parent, Children).entities) {
            if (survives(child)) detach(world, child);
            else parents.add(child);
        }
    }
}
