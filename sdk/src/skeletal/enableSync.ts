// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    skeletal/enableSync.ts
 * @brief   Carries a skeletal component's `enabled` field into the manager that draws it.
 *
 * Skeletal managers submit from their own tables, not the World, so without this
 * the field changes nothing.
 */
import type { Entity } from '../types';
import type { AnyComponentDef, ComponentData } from '../ecs/component';

/** The slice of the World this reads: one component's data, or null if absent. */
export interface SkeletalEnableWorld {
    tryGet<C extends AnyComponentDef>(entity: Entity, component: C): ComponentData<C> | null;
}

/** A skeletal runtime's manager, seen as "which entities it holds, and the switch". */
export interface SkeletalEnableTarget {
    /** The entities this manager currently has an instance for. */
    boundEntities(): Iterable<Entity>;
    /** Take an entity out of / put it back into the frame. */
    setEnabled(entity: Entity, enabled: boolean): void;
}

/**
 * Carries `<component>.enabled` into one skeletal manager, only when the field
 * changes, so the manager's own `setEnabled` may override between writes. A new
 * binding picks the field up on its first sync. Hold one per manager and call
 * {@link sync} once per frame, before the manager advances and submits.
 */
export class SkeletalEnableMirror {
    /** entity → the flag value last pushed for it. */
    private readonly mirrored_ = new Map<Entity, boolean>();

    constructor(private readonly component_: AnyComponentDef) {}

    forget(entity: Entity): void { this.mirrored_.delete(entity); }
    clear(): void { this.mirrored_.clear(); }

    sync(world: SkeletalEnableWorld, target: SkeletalEnableTarget, isActive?: (entity: Entity) => boolean): void {
        let bound = 0;
        for (const entity of target.boundEntities()) {
            bound++;
            // Read new bindings once; inactive ones catch up before they resume.
            if (this.mirrored_.has(entity) && isActive && !isActive(entity)) continue;
            const data = world.tryGet(entity, this.component_) as { enabled?: boolean } | null;
            // Bound without the component (a test, a tool): nothing to obey.
            if (!data) continue;
            const enabled = data.enabled !== false;
            if (this.mirrored_.get(entity) === enabled) continue;
            this.mirrored_.set(entity, enabled);
            target.setEnabled(entity, enabled);
        }
        // Drop memos of unbound entities, or a long editor session keeps one per
        // skeleton it ever showed.
        if (this.mirrored_.size > bound) this.prune_(target);
    }

    private prune_(target: SkeletalEnableTarget): void {
        const live = new Set(target.boundEntities());
        for (const entity of this.mirrored_.keys()) {
            if (!live.has(entity)) this.mirrored_.delete(entity);
        }
    }
}
