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
export const CLOUD_SHADOW_MIN_STRENGTH = 0.001;
export const CLOUD_SHADOW_MIN_SUN_HEIGHT = 0.02;
export const CLOUD_SHADOW_FULL_SUN_HEIGHT = 0.14;
/** Angular changes beyond five degrees can move the bright lobe across cloud and fog history. */
export const CLOUD_SUN_HISTORY_COSINE = Math.cos(5 * Math.PI / 180);
export const CLOUD_SUN_HISTORY_PARAM = `#pragma param u_sunHistoryCosine float default(${CLOUD_SUN_HISTORY_COSINE}) range(0,1)`;
// Fade from the cloud's own horizon to the authored daytime lighting as the shadow clears.
export const CLOUD_SUN_TWILIGHT_END = 0.10;
export const UPPER_CLOUD_BASE_FADE_END = 0.3;
export const UPPER_CLOUD_TOP_FADE_START = 0.5;
// Limit how far the spatial density estimate looks along a grazing light ray.
export const UPPER_CLOUD_SUN_SAMPLE_LIMIT_KM = 32;
// Gauss–Legendre positions and weights mapped to a unit interval, ordered along the view ray.
export const UPPER_CLOUD_QUADRATURE = [
    [[0.5, 1]],
    [[0.2113248654, 0.5], [0.7886751346, 0.5]],
    [[0.1127016654, 0.2777777778], [0.5, 0.4444444444], [0.8872983346, 0.2777777778]],
    [[0.0694318442, 0.1739274226], [0.3300094782, 0.3260725774], [0.6699905218, 0.3260725774], [0.9305681558, 0.1739274226]],
    [[0.0469100770, 0.1184634425], [0.2307653449, 0.2393143352], [0.5, 0.2844444444], [0.7692346551, 0.2393143352], [0.9530899230, 0.1184634425]],
    [[0.0337652429, 0.0856622462], [0.1693953068, 0.1803807865], [0.3806904070, 0.2339569673],
        [0.6193095930, 0.2339569673], [0.8306046932, 0.1803807865], [0.9662347571, 0.0856622462]],
] as const;
export const OVERCAST_CLOUD_COVERAGE = 0.95;
export const CLOUD_EXTINCTION = { clear: 1.3, lowerOvercast: 1.5, upperOvercast: 1 } as const;

/** Extinction coefficients of the lower and upper cloud decks at the current overcast. */
export function cloudExtinction(overcast: number): readonly [lower: number, upper: number] {
    const { clear, lowerOvercast, upperOvercast } = CLOUD_EXTINCTION;
    return [clear * (1 + overcast * lowerOvercast), clear * (1 + overcast * upperOvercast)];
}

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

export type CloudCoverage = readonly [lower: number, upper: number];
export type CloudAnchor = Readonly<{ x: number; z: number }>;
export interface CloudWeather {
    coverage: CloudCoverage;
    overcast: number;
}

/** The shadow atlas and sky shaders compare strength at GPU float precision. */
export function cloudShadowsEnabled(strength: number): boolean {
    return Math.fround(strength) > Math.fround(CLOUD_SHADOW_MIN_STRENGTH);
}

/** World-anchored clouds use the eye's position in kilometres. Other clouds move with the camera. */
export function cloudAnchorOf(eye: Readonly<{ x: number; z: number }>, params: (name: string) => number): CloudAnchor {
    if (!cloudShadowsEnabled(params('u_cloudShadow'))) return { x: 0, z: 0 };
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
    const anchored = cloudShadowsEnabled(params('u_cloudShadow'));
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

/** Whether an upward ray starting at this altitude can see the slab, at shader precision. */
export function cloudSlabAbove(altitude: number, coverage: number, base: number, thickness: number): boolean {
    return Math.fround(coverage) > minCoverage
        && Math.fround(altitude) < Math.fround(Math.fround(base) + Math.fround(thickness));
}

/** True when neither slab can be seen on an upward ray. Cloud shadows have a separate test. */
export function emptyCloudView(uniforms: ReadonlyMap<string, number>): boolean {
    // Parallel rays can start below a slab even when the view's centre is above it.
    if ((uniforms.get('u_cloudParallelRays') ?? 0) > 0.5) return emptyCloudCoverage(uniforms);
    const defaults = CLOUD_VERTICAL_DEFAULTS;
    const altitude = uniforms.get('u_altitude') ?? defaults.altitude;
    const [lower, upper] = skyCloudCoverage(uniforms);
    const lowerVisible = cloudSlabAbove(altitude, lower,
        uniforms.get('u_cloudBase') ?? defaults.base, uniforms.get('u_cloudThickness') ?? defaults.thickness);
    return !lowerVisible && !cloudSlabAbove(altitude, upper,
        uniforms.get('u_cloud2Base') ?? defaults.upperBase, uniforms.get('u_cloud2Thickness') ?? defaults.upperThickness);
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
