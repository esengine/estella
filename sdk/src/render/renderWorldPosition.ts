// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Transform, type TransformData } from '../ecs/component';
import { parentEntity } from '../ecs/hierarchy';
import { q } from '../math/quat';
import { renderOrigin } from './renderOrigin';
import type { Entity, Vec3 } from '../types';

/** Preserve parent-relative offsets in world coordinates while render-origin rebasing is enabled. */
export function renderWorldPosition(world: Parameters<typeof parentEntity>[0], entity: Entity, transform: TransformData): Vec3 {
    const composed = transform.worldPosition ?? transform.position;
    if (renderOrigin().step <= 0) return composed;
    let parent = parentEntity(world, entity);
    if (parent === undefined) return composed;

    let position = transform.position;
    while (parent !== undefined) {
        const ancestor = world.has(parent, Transform) ? world.get(parent, Transform) : null;
        if (ancestor) {
            const { scale, rotation } = ancestor;
            const rotated = q.rotate(rotation, { x: position.x * scale.x, y: position.y * scale.y, z: position.z * scale.z });
            position = {
                x: ancestor.position.x + rotated.x,
                y: ancestor.position.y + rotated.y,
                z: ancestor.position.z + rotated.z,
            };
        }
        parent = parentEntity(world, parent);
    }
    return position;
}
