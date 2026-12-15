// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    lodDistance.ts
 * @brief   Turns a LOD distance into the screen fraction a LODGroup is told.
 * @details Uses the sphere the engine measures (`lod::boundingSphere` over the group's levels), not a chunk size.
 */

/** The field of view the distances are meant in. A narrower one draws further, as a zoom should. */
export const LOD_REFERENCE_FOV_DEG = 60;

const HALF_VIEW = Math.tan((LOD_REFERENCE_FOV_DEG / 2) * Math.PI / 180);

/**
 * The share of the screen's height at which each level a build makes of a mesh takes over: the first cheaper level, the second, the
 * third. One policy for a model's LODGroup and for a world's plants that name no cheaper mesh of their own.
 */
export const GENERATED_LOD_SIZES: readonly [number, number, number] = [0.4, 0.18, 0.07];

/** Where a sphere of `radius` shrinks to `size` of the screen's height in the reference view: `lodSizeAtDistance` turned round. */
export function lodDistanceAtSize(radius: number, size: number): number {
    return radius / (Math.max(size, 1e-6) * HALF_VIEW);
}

/** Scale a reference split range to keep the same projected size on perspective zoom. */
export function perspectiveLodRangeScale(fov: number | undefined): number {
    if (fov === undefined || !(fov > 0 && fov < 180) || fov === LOD_REFERENCE_FOV_DEG) return 1;
    return HALF_VIEW / Math.tan(fov * Math.PI / 360);
}

/** Distance in the reference view that would produce the orthographic view's scale. */
export function orthographicLodDistance(halfHeight: number | undefined): number | undefined {
    return halfHeight !== undefined && halfHeight > 0 && Number.isFinite(halfHeight) ? halfHeight / HALF_VIEW : undefined;
}

/** The same reference distance from the current orthographic camera's world-to-clip matrix. */
export const ORTHOGRAPHIC_LOD_DISTANCE_GLSL = `float orthographicLodDistance(mat4 viewProjection) {
    vec3 up = vec3(viewProjection[0].y, viewProjection[1].y, viewProjection[2].y);
    return 1.0 / max(length(up) * ${HALF_VIEW}, 1e-12);
}`;

/** A box as mesh data carries it. */
export interface LodBox {
    aabbMin: readonly [number, number, number];
    aabbMax: readonly [number, number, number];
}

/**
 * The radius the engine measures a LODGroup by: the half-diagonal of the one box
 * that holds every level's geometry. Zero when no level is given.
 */
export function lodSphereRadius(levels: readonly (LodBox | null | undefined)[]): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (const level of levels) {
        if (!level) continue;
        any = true;
        for (let i = 0; i < 3; i++) {
            lo[i] = Math.min(lo[i]!, level.aabbMin[i]!);
            hi[i] = Math.max(hi[i]!, level.aabbMax[i]!);
        }
    }
    if (!any) return 0;
    return Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2;
}

/**
 * The share of the screen's height a sphere of `radius` covers with its centre
 * `distance` away, in the reference view: the LODGroup threshold that falls at
 * that distance. A level takes over, or the group is culled, once the sphere is
 * smaller than its threshold — that is, further than `distance`.
 */
export function lodSizeAtDistance(radius: number, distance: number): number {
    return radius / (Math.max(1, distance) * HALF_VIEW);
}

/**
 * The cull threshold that keeps a group drawn while any of its sphere is within
 * `distance`: the centre may be a radius further than the part nearest the eye.
 */
export function lodCullSizeWithin(radius: number, distance: number): number {
    return lodSizeAtDistance(radius, distance + radius);
}
