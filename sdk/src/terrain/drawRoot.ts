// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { RuntimeOnly, Transform } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity, Vec3 } from '../types';

/** Keep generated meshes in the same world coordinates as their ground queries and collision. */
export function groundDrawRoot(world: World, root: Entity | undefined, name: string, position: Vec3): Entity {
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
