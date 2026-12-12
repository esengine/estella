// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    waterAt.ts
 * @brief   Where the water is, for what moves through it: the world's water query, installed by the water module.
 *
 * @details A swimmer needs to know how far under the surface it is and which way the surface faces. The water module answers that (water bodies, and a
 *          planet's sea), but a build without water must still move its players: so the query is a hook the water module fills in, and nothing here
 *          depends on it.
 */
import type { World } from '../ecs/world';

/** The water at a point: how far above its surface the point is (negative under it), and the surface's normal there (out of the water). */
export interface WaterAtPoint {
    depth: number;
    normal: readonly [number, number, number];
}

export type WaterQuery = (x: number, y: number, z: number) => WaterAtPoint | null;

const queries = new WeakMap<World, WaterQuery>();

/** Installs the world's water query (null takes it away). */
export function setWaterQuery(world: World, query: WaterQuery | null): void {
    if (query) queries.set(world, query);
    else queries.delete(world);
}

/** The water at a point, or null where there is none (or no water in this build). */
export function waterAt(world: World, x: number, y: number, z: number): WaterAtPoint | null {
    return queries.get(world)?.(x, y, z) ?? null;
}
