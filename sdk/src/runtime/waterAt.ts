// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    waterAt.ts
 * @brief   The world's water query for swimmers, filled in by the water module.
 *
 * A hook rather than a dependency, so a build without water still moves its players.
 */
import type { World } from '../ecs/world';

/** The water at a point: how far above its surface the point is (negative under it), and the surface's normal there (out of the water). */
export interface WaterAtPoint {
    depth: number;
    normal: readonly [number, number, number];
}

export type WaterQuery = (x: number, y: number, z: number) => WaterAtPoint | null;

const queries = new WeakMap<World, WaterQuery>();

export function setWaterQuery(world: World, query: WaterQuery | null): void {
    if (query) queries.set(world, query);
    else queries.delete(world);
}

/** The water at a point, or null where there is none (or no water in this build). */
export function waterAt(world: World, x: number, y: number, z: number): WaterAtPoint | null {
    return queries.get(world)?.(x, y, z) ?? null;
}
