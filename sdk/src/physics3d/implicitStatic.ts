// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    implicitStatic.ts
 * @brief   Which entities are a static body without a RigidBody3D; shared by the world and the wireframe so they agree.
 */
import { Parent } from '../ecs/component';
import type { ParentData } from '../ecs/component.generated';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import { RigidBody3D, CharacterController3D } from './Physics3DComponents';

/**
 * A collider with no RigidBody3D is a static body (an imported level's MeshCollider3Ds), unless a character
 * controller owns the entity or an ancestor has a RigidBody3D.
 */
export function isImplicitStatic(world: World, entity: Entity): boolean {
    if (world.has(entity, RigidBody3D) || world.has(entity, CharacterController3D)) return false;
    let at = entity;
    for (let depth = 0; depth < 64 && world.has(at, Parent); depth++) {
        at = (world.get(at, Parent) as ParentData).entity;
        if (!world.valid(at)) return true;
        if (world.has(at, RigidBody3D)) return false;
    }
    return true;
}
