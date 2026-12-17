// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sceneHierarchy.ts
 * @brief   Parent links, sibling order and unload batches for scene rows and their entities.
 */
import { Parent, SceneOwner } from '../ecs/component';
import { detachPreservingWorldTransform } from '../ecs/entityUtils';
import { detachSurvivingDescendants, orderChildren } from '../ecs/hierarchy';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import type { SceneEntityData } from './scene';
import { isPrefabEntry, type SceneEntry } from './sceneEntry';
import type { PrefabEntityFields } from '../prefab/entityRef';
import { prefabMemberRefInstances } from './prefabMemberRefs';

export type PrefabAttachmentMembers = Map<number, ReadonlyMap<string, number>>;

/**
 * Instances whose members something outside them names - an attachment's parent, a member reference - and instances whose
 * members hold a member reference. They expose their members during scene expansion.
 */
export function prefabAttachmentHosts(authored: readonly SceneEntityData[], fieldsOf?: PrefabEntityFields): ReadonlySet<number> {
    const hosts = new Set<number>();
    for (const row of authored) {
        if (row.parent != null && row.parentPrefabMember !== undefined) hosts.add(row.parent);
    }
    return prefabMemberRefInstances(authored as readonly SceneEntry[], fieldsOf, hosts);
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
    const groups = new Map<number, { children: readonly number[]; matched: number }>();
    for (const row of rows) {
        if (row.children?.length) groups.set(row.id, { children: row.children, matched: 0 });
    }
    if (groups.size === 0) return;

    let repairs: Map<number, {
        slots: number[];
        listed: Map<number, SceneEntityData | undefined>;
        unlisted: SceneEntityData[];
    }> | undefined;
    for (const { id, parent } of rows) {
        if (parent == null) continue;
        const group = groups.get(parent);
        if (!group) continue;
        if (group.matched < group.children.length) {
            if (group.children[group.matched] === id) {
                group.matched++;
            } else {
                const listed = new Map<number, SceneEntityData | undefined>();
                for (const child of group.children) listed.set(child, undefined);
                (repairs ??= new Map()).set(parent, { slots: [], listed, unlisted: [] });
                groups.delete(parent);
                if (groups.size === 0) break;
            }
        }
    }

    if (!repairs) return;
    // The map keeps the first occurrence of each saved ID.
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row.parent == null) continue;
        const repair = repairs.get(row.parent);
        if (!repair) continue;
        repair.slots.push(i);
        if (repair.listed.get(row.id) === undefined && repair.listed.has(row.id)) repair.listed.set(row.id, row);
        else repair.unlisted.push(row);
    }
    for (const { slots, listed, unlisted } of repairs.values()) {
        let next = 0;
        for (const row of listed.values()) {
            if (row) rows[slots[next++]] = row;
        }
        for (const row of unlisted) rows[slots[next++]] = row;
    }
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
