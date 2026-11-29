// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Parent, SceneOwner } from '../ecs/component';
import { detachPreservingWorldTransform } from '../ecs/entityUtils';
import { detachSurvivingDescendants, orderChildren, orderEntityRowsByChildren } from '../ecs/hierarchy';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import type { SceneEntityData } from './scene';
import { isPrefabEntry } from './sceneEntry';

export type PrefabAttachmentMembers = Map<number, ReadonlyMap<string, number>>;

/** Hosts named by an attachment must expose their members during scene expansion. */
export function prefabAttachmentHosts(authored: readonly SceneEntityData[]): ReadonlySet<number> {
    const hosts = new Set<number>();
    for (const row of authored) {
        if (row.parent != null && row.parentPrefabMember !== undefined) hosts.add(row.parent);
    }
    return hosts;
}

/** Resolve member addresses before rebuilding the links across scene entry boundaries. */
export function joinScenePrefabChildren(rows: SceneEntityData[], authored: readonly SceneEntityData[],
    membersByHost: PrefabAttachmentMembers, keepUnavailableMembers = false): void {
    const prefabRoots = new Map<number, SceneEntityData>();
    for (const entry of authored) {
        if (isPrefabEntry(entry)) prefabRoots.set(entry.id, entry);
    }
    if (prefabRoots.size === 0) return;

    let index: Map<number, number> | undefined;
    const attachments = new Map<number, number[]>();
    for (const { id, parent, parentPrefabMember } of authored) {
        if (parent == null || (!prefabRoots.has(id) && !prefabRoots.has(parent))) continue;
        index ??= new Map(rows.map((row, i) => [row.id, i]));
        const i = index.get(id);
        if (i === undefined) continue;
        const member = parentPrefabMember === undefined ? undefined : membersByHost.get(parent)?.get(parentPrefabMember);
        const target = member ?? parent;
        if (parentPrefabMember !== undefined) {
            const row = { ...rows[i]!, parent: target };
            if (member === undefined && keepUnavailableMembers) row.parentPrefabMember = parentPrefabMember;
            else delete row.parentPrefabMember;
            rows[i] = row;
        }
        const children = attachments.get(target);
        if (children) children.push(id);
        else attachments.set(target, [id]);
    }
    if (!index) return;

    for (const [id, children] of attachments) {
        const i = index.get(id);
        if (i === undefined) continue;
        const row = rows[i]!;
        const saved = prefabRoots.get(id)?.children;
        const ordered = Array.isArray(saved) ? orderChildren(children, saved) : children;
        const linked = new Set(row.children);
        for (const child of ordered) linked.add(child);
        if (linked.size !== (row.children?.length ?? 0)) rows[i] = { ...row, children: [...linked] };
    }
}

/** Apply saved sibling orders in place, preserving unrelated row slots and authoritative parent links. */
export function orderSceneSiblings(rows: SceneEntityData[]): void {
    const groups = new Map<number, { children: readonly number[]; matched: number; members: number[] | null }>();
    for (const row of rows) {
        if (row.children?.length) groups.set(row.id, { children: row.children, matched: 0, members: null });
    }
    if (groups.size === 0) return;

    for (const { id, parent } of rows) {
        if (parent == null) continue;
        const group = groups.get(parent);
        if (!group) continue;
        if (group.members) {
            group.members.push(id);
        } else if (group.matched < group.children.length) {
            if (group.children[group.matched] === id) {
                group.matched++;
            } else {
                // Materialize the already-matched prefix only if this group needs repair.
                group.members = group.children.slice(0, group.matched);
                group.members.push(id);
            }
        }
    }

    let order: Map<number, readonly number[]> | undefined;
    for (const [parent, { children, members }] of groups) {
        if (!members) continue;
        const ordered = orderChildren(members, children);
        if (ordered !== members) (order ??= new Map()).set(parent, ordered);
    }
    if (order) orderEntityRowsByChildren(rows, order);
}

/** Walk through unowned joints to the first scene-owned ancestor. */
export function detachFromSceneParent(world: World, entity: Entity, previous: ReadonlySet<Entity>): void {
    let parent = world.tryGet(entity, Parent)?.entity as Entity | undefined;
    while (parent !== undefined) {
        if (previous.has(parent)) {
            detachPreservingWorldTransform(world, entity);
            return;
        }
        if (world.has(parent, SceneOwner)) return;
        parent = world.tryGet(parent, Parent)?.entity as Entity | undefined;
    }
}

/** Membership can change between the frames of an unload. */
export class SceneEntityBatch {
    private readonly pending: Set<Entity>;
    private readonly activityOwner = Symbol();

    constructor(private readonly world: World, entities: Iterable<Entity>, private readonly lifetime = world.entityLifetime) {
        this.pending = new Set(entities);
    }

    detachSurvivors(roots: Iterable<Entity> = this.pending): void {
        if (this.world.entityLifetime !== this.lifetime) return;
        detachSurvivingDescendants(this.world, roots,
            child => this.world.entityLifetime === this.lifetime && !this.pending.has(child) && this.world.has(child, SceneOwner),
            detachPreservingWorldTransform);
    }

    hideRoots(): void {
        for (const entity of this.pending) {
            if (this.world.entityLifetime !== this.lifetime) return;
            if (this.world.valid(entity)) this.world.setEntityActivityHeld(entity, this.activityOwner, true);
        }
    }

    release(entity: Entity): void {
        if (!this.pending.delete(entity) || this.world.entityLifetime !== this.lifetime) return;
        this.world.setEntityActivityHeld(entity, this.activityOwner, false);
    }

    despawn(entity: Entity): void {
        if (!this.pending.has(entity)) return;
        if (this.world.entityLifetime === this.lifetime && this.world.valid(entity)) {
            this.detachSurvivors([entity]);
            if (this.pending.has(entity) && this.world.entityLifetime === this.lifetime) this.world.despawn(entity);
        }
        this.pending.delete(entity);
    }
}
