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
export const CLOUD_DEFAULT_COVERAGE = 0.45;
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

export type CloudCoverage = readonly [lower: number, upper: number];
export type CloudAnchor = Readonly<{ x: number; z: number }>;
export interface CloudWeather {
    coverage: CloudCoverage;
    overcast: number;
}

/** World-anchored clouds use the eye's position in kilometres. Other clouds move with the camera. */
export function cloudAnchorOf(eye: Readonly<{ x: number; z: number }>, params: (name: string) => number): CloudAnchor {
    if (params('u_cloudShadow') <= 0.001) return { x: 0, z: 0 };
    const km = Math.max(params('u_unitsPerKm'), 1e-3);
    return { x: eye.x / km, z: eye.z / km };
}

/** Replace the cached cloud field after a cut while keeping history through ordinary camera motion. */
export function cloudAnchorCut(previous: CloudAnchor, current: CloudAnchor): boolean {
    return Math.hypot(current.x - previous.x, current.z - previous.z) > 0.5;
}

/** Effective layer coverage as evaluated by the sky shaders, including the overcast floor. */
export function skyCloudCoverage(uniforms: ReadonlyMap<string, number>): CloudCoverage {
    const lower = Math.fround(uniforms.get('u_clouds') ?? CLOUD_DEFAULT_COVERAGE);
    const overcast = skyCloudOvercast(uniforms);
    return [Math.max(lower, Math.fround(overcast * overcastCoverageFactor)), Math.fround(uniforms.get('u_cloud2Coverage') ?? 0)];
}

/** Overcast raises cloud extinction even when it leaves effective coverage unchanged. */
export function skyCloudOvercast(uniforms: ReadonlyMap<string, number>): number {
    return Math.min(Math.max(Math.fround(uniforms.get('u_overcast') ?? 0), 0), 1);
}

/** Disappearing layers and weather jumps replace history. Keep it through gradual blends. */
export function cloudWeatherCut(previous: CloudWeather, current: CloudWeather): boolean {
    if (Math.abs(previous.overcast - current.overcast) > 0.1 && current.coverage.some(value => value > minCoverage)) return true;
    return previous.coverage.some((before, i) => {
        const after = current.coverage[i]!;
        return (before <= minCoverage) !== (after <= minCoverage) || Math.abs(before - after) > 0.1;
    });
}

/** Parameters that move or reshape the cloud field integrated by the sky and the fog. */
export function cloudGeometryKey(params: (name: string) => number): string {
    const anchored = params('u_cloudShadow') > 0.001;
    const planet = params('u_planetRadius');
    const key = [
        params('u_altitude'), params('u_cloudBase'), params('u_cloudThickness'),
        params('u_cloudScale'), params('u_cloudSoftness'),
        params('u_cloud2Base'), params('u_cloud2Thickness'), params('u_cloud2Scale'),
        Number(anchored), params('u_unitsPerKm'), planet,
    ];
    if (planet > 0) key.push(params('u_planetX'), params('u_planetY'), params('u_planetZ'));
    return key.map(Math.fround).join('|');
}

/** True when neither cloud layer can shade the sky or the sun. */
export function emptyCloudCoverage(uniforms: ReadonlyMap<string, number>): boolean {
    return skyCloudCoverage(uniforms).every(coverage => coverage <= minCoverage);
}

function cloudTop(base: number, thickness: number): number {
    return Math.fround(Math.fround(base) + Math.fround(thickness));
}

/** True when neither slab can be seen on an upward ray. Cloud shadows have a separate test. */
export function emptyCloudView(uniforms: ReadonlyMap<string, number>): boolean {
    const defaults = CLOUD_VERTICAL_DEFAULTS;
    const altitude = Math.fround(uniforms.get('u_altitude') ?? defaults.altitude);
    const [lower, upper] = skyCloudCoverage(uniforms);
    const lowerHidden = lower <= minCoverage || altitude >= cloudTop(
        uniforms.get('u_cloudBase') ?? defaults.base, uniforms.get('u_cloudThickness') ?? defaults.thickness);
    return lowerHidden && (upper <= minCoverage || altitude >= cloudTop(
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
