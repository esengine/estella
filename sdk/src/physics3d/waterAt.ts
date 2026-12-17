// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    waterAt.ts
 * @brief   The world's water query (depth and surface normal at a point), a hook the water module fills in.
 *
 * A hook so that builds without water still move their players without depending on the water module.
 */
import type { World } from '../ecs/world';

/** Height above the surface (negative below), and the outward surface normal. */
export interface WaterAtPoint {
    depth: number;
    normal: readonly [number, number, number];
}

export type WaterQuery = (x: number, y: number, z: number) => WaterAtPoint | null;

const queries = new WeakMap<World, WaterQuery>();

/** Null removes the query. */
export function setWaterQuery(world: World, query: WaterQuery | null): void {
    if (query) queries.set(world, query);
    else queries.delete(world);
}

/** Null where there is no water. */
export function waterAt(world: World, x: number, y: number, z: number): WaterAtPoint | null {
    return queries.get(world)?.(x, y, z) ?? null;
}
