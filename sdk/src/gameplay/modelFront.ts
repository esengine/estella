/**
 * @file    modelFront.ts
 * @brief   Which way the model a walking character carries faces
 *
 * The controllers that turn a character (ThirdPersonController, Hunter) face the
 * entity's -Z the way it goes. A model made the glTF way - and every person the
 * modeling tools make - faces +Z, so on that entity it walks backwards. Rather
 * than ask for a child turned 180 degrees, the controllers look at the model's
 * feet: toes stand in front of the ankles on any rig, so the side of the entity
 * its toe bones lie on is the side its face is on.
 */

import { Children, Name, Parent, Transform, type TransformData } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import { q } from '../math/quat';

/** A toe bone by any of the names rigs give one: toe.L, LeftToeBase, LeftToes, ball_l. */
const TOE = /toe|^ball[._\s-]|[._\s-]ball$|ball_[lr]$/i;

/** How deep below the character a toe may hang: a rig under a model under a prefab root. */
const MAX_DEPTH = 24;

/** Steps to look for feet before deciding there are none (a prefab may still be loading). */
const TRIES = 240;

interface Known { front: 0 | 180 | null; tries: number }

/** A component's data, or null: through has and get, which every world (and every test harness) carries. */
const read = <T>(world: World, e: Entity, c: unknown): T | null => (world.has(e, c as never) ? world.get(e, c as never) as T : null);

const known = new WeakMap<World, Map<Entity, Known>>();

/**
 * Where the toes of the model under `entity` point, summed over every toe, in
 * the entity's own frame; null with no toe found.
 */
export function toeReach(world: World, entity: Entity): { x: number; y: number; z: number } | null {
    if (!world.has(entity, Transform)) return null;
    const root = world.get(entity, Transform) as TransformData;
    const back = q.conjugate(root.worldRotation ?? root.rotation);
    let sum = { x: 0, y: 0, z: 0 };
    let found = 0;
    const walk = (at: Entity, depth: number): void => {
        if (depth > MAX_DEPTH) return;
        for (const child of read<{ entities?: Entity[] }>(world, at, Children)?.entities ?? []) {
            const name = read<{ value?: string }>(world, child, Name)?.value;
            if (name && TOE.test(name) && world.has(child, Transform)) {
                const parent = read<{ entity?: Entity }>(world, child, Parent)?.entity;
                if (parent !== undefined && world.has(parent, Transform)) {
                    const toe = (world.get(child, Transform) as TransformData).worldPosition;
                    const foot = (world.get(parent, Transform) as TransformData).worldPosition;
                    if (toe && foot) {
                        const d = q.rotate(back, { x: toe.x - foot.x, y: toe.y - foot.y, z: toe.z - foot.z });
                        sum = { x: sum.x + d.x, y: sum.y + d.y, z: sum.z + d.z };
                        found++;
                    }
                }
            }
            walk(child, depth + 1);
        }
    };
    walk(entity, 0);
    return found > 0 ? sum : null;
}

/**
 * The degrees to add to a heading so the model under `entity` faces it: 0 when
 * the model faces the entity's -Z (or no feet are found), 180 when it faces +Z.
 * Decided once per character, from where its toes point.
 */
export function modelFront(world: World, entity: Entity): 0 | 180 {
    let byWorld = known.get(world);
    if (!byWorld) { byWorld = new Map(); known.set(world, byWorld); }
    let k = byWorld.get(entity);
    if (!k) { k = { front: null, tries: 0 }; byWorld.set(entity, k); }
    if (k.front !== null) return k.front;
    if (k.tries >= TRIES) return 0;
    k.tries++;
    const reach = toeReach(world, entity);
    // Toes along the ground ahead, not straight down a foot standing on its tips.
    if (reach && Math.abs(reach.z) > 0.25 * Math.hypot(reach.x, reach.y, reach.z)) k.front = reach.z > 0 ? 180 : 0;
    return k.front ?? 0;
}

/** Forget what was decided for `entity` (its model was swapped), or for every character. @internal */
export function forgetModelFront(world: World, entity?: Entity): void {
    if (entity === undefined) known.delete(world);
    else known.get(world)?.delete(entity);
}
