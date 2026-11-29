// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Parent, SceneOwner } from '../ecs/component';
import { detachPreservingWorldTransform } from '../ecs/entityUtils';
import { detachSurvivingDescendants, orderChildren, orderEntityRowsByChildren } from '../ecs/hierarchy';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import type { SceneEntityData } from './scene';

/** Apply saved sibling orders in place, preserving unrelated row slots and authoritative parent links. */
export function orderSceneSiblings(rows: SceneEntityData[]): void {
    const order = new Map<number, readonly number[]>();
    for (const row of rows) if (row.children?.length) order.set(row.id, row.children);
    if (order.size === 0) return;

    const members = new Map<number, number[]>();
    for (const { id, parent } of rows) {
        if (parent == null || !order.has(parent)) continue;
        const siblings = members.get(parent);
        if (siblings) siblings.push(id);
        else members.set(parent, [id]);
    }
    for (const [parent, children] of order) {
        const siblings = members.get(parent);
        const ordered = siblings && orderChildren(siblings, children);
        if (ordered && ordered !== siblings) order.set(parent, ordered);
        else order.delete(parent);
    }
    orderEntityRowsByChildren(rows, order);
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
