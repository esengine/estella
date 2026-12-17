// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    gravityField.ts
 * @brief   The world's local gravity field (up and pull at a point), installed by whatever makes one, such as a planet.
 *
 * Without a field, up is +Y and the physics world's gravity applies.
 */
import type { World } from '../ecs/world';

/** `up` is a unit vector away from the attractor; `strength` is world units/s^2 along -up. */
export interface GravityAt {
    up: readonly [number, number, number];
    strength: number;
}

export type GravityField = (x: number, y: number, z: number) => GravityAt | null;

const fields = new WeakMap<World, GravityField>();

/** Null removes the field. */
export function setGravityField(world: World, field: GravityField | null): void {
    if (field) fields.set(world, field);
    else fields.delete(world);
}

/** Null where the world's own gravity holds. */
export function gravityAt(world: World, x: number, y: number, z: number): GravityAt | null {
    return fields.get(world)?.(x, y, z) ?? null;
}
