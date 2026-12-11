// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { RuntimeOnly, Transform } from '../ecs/component';
import { parentEntity } from '../ecs/hierarchy';
import type { World } from '../ecs/world';
import type { Entity, Vec3 } from '../types';

function placeRoot(world: World, root: Entity | undefined, name: string, position: Vec3, scale?: Vec3): Entity {
    if (root !== undefined && world.valid(root)) {
        const transform = world.get(root, Transform);
        const old = transform.position, oldScale = transform.scale;
        if (old.x !== position.x || old.y !== position.y || old.z !== position.z ||
            (scale && (oldScale.x !== scale.x || oldScale.y !== scale.y || oldScale.z !== scale.z))) {
            world.set(root, Transform, { ...transform, position, scale: scale ?? oldScale });
        }
        return root;
    }
    const entity = world.spawn(name);
    world.insert(entity, RuntimeOnly);
    world.insert(entity, Transform, scale ? { position, scale } : { position });
    return entity;
}

/** Place a runtime render node without discarding the small part of a distant world translation. */
export function placeWorldTranslation(world: World, root: Entity | undefined, name: string, position: Vec3, scale?: Vec3): Entity {
    const high = { x: Math.fround(position.x), y: Math.fround(position.y), z: Math.fround(position.z) };
    const low = { x: Math.fround(position.x - high.x), y: Math.fround(position.y - high.y), z: Math.fround(position.z - high.z) };
    const anchor = root !== undefined && world.valid(root) ? parentEntity(world, root) : undefined;
    if (anchor === undefined && low.x === 0 && low.y === 0 && low.z === 0) {
        return placeRoot(world, root, name, high, scale);
    }
    // Keep the low translation in a separate Transform so the renderer can subtract the origin before rounding it away.
    const placed = placeRoot(world, anchor, `${name}Anchor`, high);
    const child = placeRoot(world, root, name, low, scale);
    if (anchor === undefined) world.setParent(child, placed);
    return child;
}

export function dropWorldTranslation(world: World, root: Entity | undefined): void {
    if (root === undefined || !world.valid(root)) return;
    const anchor = parentEntity(world, root);
    world.despawn(root);
    if (anchor !== undefined) world.despawn(anchor);
}
