// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    plantLevels.ts
 * @brief   The cheaper meshes a world's plant draws when it names none: which levels, and where they take over. Data only, so a build can read it.
 */
import type { MeshData } from '../asset/meshFormat';
import { GENERATED_LOD_SIZES, lodDistanceAtSize } from '../render/lodDistance';

/**
 * Which of the levels a build makes of a mesh (0 the first cheaper one) a world's plant draws when it names no cheaper mesh of its own:
 * the near one, half the triangles, and the far one, a fourteenth. A plant has two slots, and seen from afar the middle one is
 * still thousands of triangles covering a few pixels.
 */
export const PLANT_LEVELS: readonly [number, number] = [0, 2];

/** One cheaper mesh made of a plant's mesh, and which of the levels a build makes it is (an entry of `PLANT_LEVELS`). */
export interface PlantLevel<Mesh = MeshData> { mesh: Mesh; level: number }

/**
 * Makes the cheaper meshes of a plant part's mesh: those of the levels `PLANT_LEVELS` worth a swap, nearest first, none where it cannot be
 * simplified or is too small. A level is left out on its own: a rock whose near level would shed too little to be worth one still has its
 * far one. The editor lends one to Play, where a world's rules are read as written; a package has them baked.
 */
export type PlantLevelMaker = (data: MeshData) => Promise<PlantLevel[]>;

/** Where level `level` of a mesh of `radius` takes over, in world units. */
export function plantLevelDistance(radius: number, level: number): number {
    return lodDistanceAtSize(radius, GENERATED_LOD_SIZES[level] ?? GENERATED_LOD_SIZES[GENERATED_LOD_SIZES.length - 1]);
}
