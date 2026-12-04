// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cloudShadowParams.ts
 * @brief   The params by which a sky draws the sun's cloud shadow map, as the atmosphere's sun reads its clouds' shadow.
 *
 * @details A sky that declares them is asked by the engine, before the scene, for what of the sun is left under its clouds across a
 *          square round the camera (`u_cloudShadowPass` 1, where the square's tile lies in the target, and the matrix from the square
 *          back to the world); the sun's light is then
 *          dimmed by it where each surface is shaded. The sky's own light and a surface's emission are not, as they are not under a
 *          real cloud. `u_castCloudShadows` says the sky casts any; `u_cloudShadowExtentKm` how far the square reaches each way.
 */
export const CLOUD_MIN_COVERAGE = 0.01;
export const CLOUD_SHADOW_MIN_SUN_HEIGHT = 0.02;
/** Angular changes beyond five degrees can move the bright lobe across cloud and fog history. */
export const CLOUD_SUN_HISTORY_COSINE = Math.cos(5 * Math.PI / 180);
export const CLOUD_SUN_HISTORY_PARAM = `#pragma param u_sunHistoryCosine float default(${CLOUD_SUN_HISTORY_COSINE}) range(0,1)`;
export const OVERCAST_CLOUD_COVERAGE = 0.95;
export const CLOUD_UNITS_PER_KM = 100000;
export const CLOUD_MASKS = [
    ['u_cloudMask', 'u_cloudMaskTile'],
    ['u_cloudMask2', 'u_cloudMask2Tile'],
] as const;
export const CLOUD_UNITS_PARAM = `#pragma param u_unitsPerKm float default(${CLOUD_UNITS_PER_KM}) range(1,10000000) unit(length)`;
export const CLOUD_VERTICAL_DEFAULTS = {
    altitude: 0.1, base: 1.5, thickness: 2.5, upperBase: 6, upperThickness: 0.6,
} as const;

const minCoverage = Math.fround(CLOUD_MIN_COVERAGE);
const overcastCoverageFactor = Math.fround(OVERCAST_CLOUD_COVERAGE);
// Leave room for GPU rounding when converting the authored elevation to a direction.
const zeroShadowElevation = Math.asin(CLOUD_SHADOW_MIN_SUN_HEIGHT - 1e-5) * 180 / Math.PI;

function emptyLowerCloudCoverage(uniforms: ReadonlyMap<string, number>): boolean {
    const lower = uniforms.get('u_clouds');
    // Match the shader's float uniforms and overcast multiplier at the cutoff.
    if (lower !== undefined && Math.fround(lower) <= minCoverage) {
        const overcast = Math.min(Math.max(Math.fround(uniforms.get('u_overcast') ?? 0), 0), 1);
        return Math.fround(overcast * overcastCoverageFactor) <= minCoverage;
    }
    return false;
}

/** True when neither cloud layer can shade the sky or the sun. */
export function emptyCloudCoverage(uniforms: ReadonlyMap<string, number>): boolean {
    return Math.fround(uniforms.get('u_cloud2Coverage') ?? 0) <= minCoverage && emptyLowerCloudCoverage(uniforms);
}

function cloudTop(base: number, thickness: number): number {
    return Math.fround(Math.fround(base) + Math.fround(thickness));
}

/** True when neither slab can be seen on an upward ray. Cloud shadows have a separate test. */
export function emptyCloudView(uniforms: ReadonlyMap<string, number>): boolean {
    const defaults = CLOUD_VERTICAL_DEFAULTS;
    const altitude = Math.fround(uniforms.get('u_altitude') ?? defaults.altitude);
    const lowerHidden = emptyLowerCloudCoverage(uniforms) || altitude >= cloudTop(
        uniforms.get('u_cloudBase') ?? defaults.base, uniforms.get('u_cloudThickness') ?? defaults.thickness);
    return lowerHidden && (Math.fround(uniforms.get('u_cloud2Coverage') ?? 0) <= minCoverage || altitude >= cloudTop(
        uniforms.get('u_cloud2Base') ?? defaults.upperBase, uniforms.get('u_cloud2Thickness') ?? defaults.upperThickness));
}

/** True when the stock sky would write a fully lit cloud shadow tile. */
export function emptyCloudShadow(uniforms: ReadonlyMap<string, number>): boolean {
    if (emptyCloudCoverage(uniforms)) return true;
    if ((uniforms.get('u_followSun') ?? 1) <= 0.5 && (uniforms.get('u_planetRadius') ?? 0) <= 0) {
        const elevation = uniforms.get('u_sunElevation') ?? 35;
        return elevation >= -90 && elevation <= zeroShadowElevation;
    }
    return false;
}

export const CLOUD_SHADOW_PARAMS: readonly string[] = [
    '#pragma param u_castCloudShadows float default(1) range(0,1)',
    '#pragma param u_cloudShadowExtentKm float default(16) range(1,200)',
    '#pragma param u_cloudShadowPass float default(0) range(0,1)',
    '#pragma param u_cloudShadowRect color default(0,0,1,1)',
    '#pragma param u_cloudShadowInv0 color default(1,0,0,0)',
    '#pragma param u_cloudShadowInv1 color default(0,1,0,0)',
    '#pragma param u_cloudShadowInv2 color default(0,0,1,0)',
    '#pragma param u_cloudShadowInv3 color default(0,0,0,1)',
];
