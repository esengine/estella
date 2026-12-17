// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hitboxes.ts
 * @brief   Per-bone hit boxes on a skinned character, so a ray can tell a head from a boot.
 *
 * Each box is sized as the ragdoll would size the limb and sits on the bone's entity as a kinematic sensor, so rays hit
 * it but nothing collides with it. While the `Ragdoll` is limp its bodies stand in for the boxes.
 */
import type { App } from '../app/app';
import type { Entity } from '../types';
import type { World } from '../ecs/world';
import { defineSystem, Schedule } from '../ecs/system';
import { playModeOnly } from '../ecs/env';
import { defineComponent, Name, Parent, type ComponentDef, type ParentData } from '../ecs/component';
import { log } from '../util/logger';
import { RigidBody3D, BoxCollider3D } from './Physics3DComponents';
import { Ragdoll, ragdollPlan, type RagdollData } from './ragdoll';

export interface HitboxesData {
    /** 0 finds the first skinned mesh on the entity or below it. */
    skin: number;
    /** Fraction of the bone's length. */
    thickness: number;
    /** World units; a shorter bone gets no box and its children belong to its parent. */
    minBoneLength: number;
    /** Lets a shot include the boxes and a sight line exclude them. */
    layer: number;
    enabled: boolean;
}

/** @experimental */
export const Hitboxes: ComponentDef<HitboxesData> = defineComponent<HitboxesData>('Hitboxes', {
    skin: 0, thickness: 0.25, minBoneLength: 5, layer: 0, enabled: true,
}, {
    entityFields: ['skin'],
    fields: {
        thickness: { min: 0.01, max: 2, tooltip: 'A box\'s thickness as a fraction of its bone\'s length.' },
        minBoneLength: { min: 0, tooltip: 'A bone shorter than this gets no box of its own, in world units.' },
        layer: { min: 0, max: 15, step: 1, tooltip: 'The collision layer the boxes are in, for a shot to ask for.' },
    },
});

/**
 * The character (nearest ancestor with `Hitboxes` or `Ragdoll`) and bone name for a hit entity; null if it is not a part.
 *
 * @experimental
 */
export function hitPartOf(world: World, entity: Entity): { character: Entity; bone: string } | null {
    if (!world.valid(entity)) return null;
    const bone = world.has(entity, Name) ? (world.get(entity, Name) as { value: string }).value : '';
    let at: Entity | undefined = entity;
    for (let guard = 0; at !== undefined && world.valid(at) && guard < 256; guard++) {
        if (at !== entity && (world.has(at, Hitboxes) || world.has(at, Ragdoll))) return { character: at, bone };
        at = world.has(at, Parent) ? (world.get(at, Parent) as ParentData).entity : undefined;
    }
    return null;
}

export function installHitboxes(app: App): void {
    const world = app.world;
    const boxed = new Map<Entity, Entity[]>();

    const take = (entity: Entity): void => {
        for (const bone of boxed.get(entity) ?? []) {
            if (!world.valid(bone)) continue;
            world.remove(bone, BoxCollider3D);
            world.remove(bone, RigidBody3D);
        }
        boxed.delete(entity);
    };

    const give = (entity: Entity, data: HitboxesData): void => {
        const plan = ragdollPlan(world, entity, { ...(Ragdoll._default as RagdollData), skin: data.skin, thickness: data.thickness, minBoneLength: data.minBoneLength });
        if (!plan) {
            log.warn('physics3d', `Hitboxes on entity ${entity} found no skinned mesh with joints on it or below it`);
            boxed.set(entity, []);
            return;
        }
        const bones: Entity[] = [];
        for (const { limb } of plan.limbs) {
            const bone = limb.entity as Entity;
            if (world.has(bone, RigidBody3D)) continue;
            world.insert(bone, RigidBody3D, { bodyType: 1, layer: data.layer, enabled: true });
            world.insert(bone, BoxCollider3D, { halfExtents: limb.halfExtents, center: limb.center, isSensor: true, enabled: true });
            bones.push(bone);
        }
        boxed.set(entity, bones);
    };

    app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
        const live = new Set<Entity>();
        for (const entity of world.getEntitiesWithComponents([Hitboxes])) {
            live.add(entity);
            const data = world.get(entity, Hitboxes) as HitboxesData;
            const limp = world.has(entity, Ragdoll) && (world.get(entity, Ragdoll) as RagdollData).active;
            if (limp) {
                // The ragdoll now owns these bones' bodies and removes them itself.
                boxed.delete(entity);
                continue;
            }
            if (!data.enabled) { if (boxed.has(entity)) take(entity); continue; }
            if (!boxed.has(entity)) give(entity, data);
        }
        for (const entity of [...boxed.keys()]) if (!live.has(entity)) take(entity);
    }, { name: 'HitboxSystem' }), { runIf: playModeOnly });
}
