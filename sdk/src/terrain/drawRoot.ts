// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { RuntimeOnly, Transform } from '../ecs/component';
import { parentEntity } from '../ecs/hierarchy';
import type { World } from '../ecs/world';
import type { Entity, Vec3 } from '../types';

/** Keep generated meshes in the same world coordinates as their ground queries and collision. */
function placeRoot(world: World, root: Entity | undefined, name: string, position: Vec3): Entity {
    if (root !== undefined && world.valid(root)) {
        const { position: old } = world.get(root, Transform);
        if (old.x !== position.x || old.y !== position.y || old.z !== position.z) {
            world.update(root, Transform, transform => { transform.position = position; });
        }
        return root;
    }
    const entity = world.spawn(name);
    world.insert(entity, RuntimeOnly);
    world.insert(entity, Transform, { position });
    return entity;
}

export function groundDrawRoot(world: World, root: Entity | undefined, name: string, position: Vec3): Entity {
    const high = { x: Math.fround(position.x), y: Math.fround(position.y), z: Math.fround(position.z) };
    const low = { x: Math.fround(position.x - high.x), y: Math.fround(position.y - high.y), z: Math.fround(position.z - high.z) };
    const anchor = root !== undefined && world.valid(root) ? parentEntity(world, root) : undefined;
    if (anchor === undefined && low.x === 0 && low.y === 0 && low.z === 0) {
        return placeRoot(world, root, name, position);
    }
    // Keep the low translation in a separate Transform so the renderer can subtract the origin before rounding it away.
    const placed = placeRoot(world, anchor, `${name}Anchor`, high);
    const child = placeRoot(world, root, name, low);
    if (anchor === undefined) world.setParent(child, placed);
    return child;
}

export function dropGroundDrawRoot(world: World, root: Entity | undefined): void {
    if (root === undefined || !world.valid(root)) return;
    const anchor = parentEntity(world, root);
    world.despawn(root);
    if (anchor !== undefined) world.despawn(anchor);
}
