// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    gravityField.ts
 * @brief   Which way is up, and how hard down pulls, at a place: the world's gravity field, installed by what makes one (a planet).
 *
 * @details On a flat world up is +Y everywhere and the physics world's gravity is the whole story. On a round one up turns as a character walks round
 *          it, and the pull is the planet's. A character, its controller and its camera all ask here; a build with no planets answers nothing,
 *          and everything stands along +Y as before.
 */
import type { World } from '../ecs/world';

/** The field at a place: the unit direction away from what pulls, and how hard it pulls along the opposite way, in world units a second squared. */
export interface GravityAt {
    up: readonly [number, number, number];
    strength: number;
}

export type GravityField = (x: number, y: number, z: number) => GravityAt | null;

const fields = new WeakMap<World, GravityField>();

/** Installs the world's gravity field (null takes it away). */
export function setGravityField(world: World, field: GravityField | null): void {
    if (field) fields.set(world, field);
    else fields.delete(world);
}

/** The gravity field at a place, or null where the world's own gravity holds (no planet pulls). */
export function gravityAt(world: World, x: number, y: number, z: number): GravityAt | null {
    return fields.get(world)?.(x, y, z) ?? null;
}
