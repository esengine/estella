/**
 * @file    modelFront.ts
 * @brief   Which way the model a walking character carries faces.
 *
 * Controllers face the entity's -Z along its heading, but glTF models face +Z and would walk backwards. Toes stand in
 * front of the ankles on any rig, so the side the toe bones lie on is the model's front.
 */

import { Children, Name, Parent, Transform, type TransformData } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import { q } from '../math/quat';

/** Matches toe.L, LeftToeBase, LeftToes, ball_l. */
const TOE = /toe|^ball[._\s-]|[._\s-]ball$|ball_[lr]$/i;

const MAX_DEPTH = 24;

/** Steps to look for feet before deciding there are none (a prefab may still be loading). */
const TRIES = 240;

interface Known { front: 0 | 180 | null; tries: number }

/** Uses only has/get, which every world and test harness provides. */
const read = <T>(world: World, e: Entity, c: unknown): T | null => (world.has(e, c as never) ? world.get(e, c as never) as T : null);

const known = new WeakMap<World, Map<Entity, Known>>();

/** Sum of foot-to-toe vectors under `entity`, in the entity's own frame; null when no toe is found. */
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
 * Degrees to add to a heading so the model under `entity` faces it: 0 for a -Z model (or no feet found), 180 for
 * +Z. Decided once per character.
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
