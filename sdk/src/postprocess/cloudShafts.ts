// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cloudShafts.ts
 * @brief   The sky's clouds, handed to the fog so its beams stand where the clouds let the sun through.
 *
 * @details The fog walks the air against the shadow map, which knows nothing of the clouds: they are drawn by the sky, kilometres up. The sky's
 *          cloud layers (coverage, height, thickness, wind) are copied onto the fog each frame, so its shader can march the sun's ray up through
 *          the same density the dome draws. Only a sky whose clouds cast shadows is followed: those are fixed to the world, and a cloud that rides
 *          with the camera has no place a shaft could stand.
 */
import { getEffectDef } from './effects';
import { CLOUD_MASKS, CLOUD_MIN_COVERAGE, cloudExtinction, cloudShadowsEnabled, skyCloudCoverage, skyCloudOvercast } from './cloudShadowParams';
import { skyParamsOf } from './skyEnvironment';
import type { BlendedEffect } from './volumeBlending';

function value(effect: BlendedEffect, type: string, name: string): number {
    const set = effect.uniforms.get(name);
    if (set !== undefined) return set;
    return getEffectDef(type)?.uniforms.find((u) => u.name === name)?.defaultValue ?? 0;
}

/** Writes onto the fog what it reads of the sky's clouds; with no Cloud Shafts, no sky, or clouds that cast no shadow, the fog's clouds are none. */
export function applyCloudsToFog(effects: Map<string, BlendedEffect>): void {
    const fog = effects.get('heightFog');
    if (!fog || !fog.enabled) return;
    const sky = effects.get('skyAtmosphere');
    if (value(fog, 'heightFog', 'u_cloudShade') <= 0 || !sky || !sky.enabled
        || (sky.uniforms.get('u_castCloudShadows') ?? 1) < 0.5
        || !cloudShadowsEnabled(value(sky, 'skyAtmosphere', 'u_cloudShadow'))) {
        fog.uniforms.set('u_skyCover', 0);
        fog.uniforms.set('u_skyPlanetRadius', 0);
        fog.uniforms.set('u_cloud2Coverage', 0);
        fog.textures.delete('u_cloudMask');
        fog.textures.delete('u_cloudMask2');
        return;
    }
    const overcast = skyCloudOvercast(sky.uniforms);
    const [lowerCoverage, upperCoverage] = skyCloudCoverage(sky.uniforms);
    const set = (name: string, v: number): void => { fog.uniforms.set(name, v); };
    set('u_skyCover', lowerCoverage);
    set('u_skyBase', value(sky, 'skyAtmosphere', 'u_cloudBase'));
    set('u_skyThickness', value(sky, 'skyAtmosphere', 'u_cloudThickness'));
    set('u_skyAltitude', value(sky, 'skyAtmosphere', 'u_altitude'));
    const planetRadius = value(sky, 'skyAtmosphere', 'u_planetRadius');
    set('u_skyPlanetRadius', planetRadius);
    if (planetRadius > 0) {
        for (const axis of ['X', 'Y', 'Z']) {
            const centre = value(sky, 'skyAtmosphere', `u_planet${axis}`);
            set(`u_skyPlanet${axis}`, centre);
            set(`u_skyPlanet${axis}Low`, centre - Math.fround(centre));
        }
    }
    set('u_skyUnits', skyParamsOf(sky)('u_unitsPerKm'));
    const [lowerExtinction, upperExtinction] = cloudExtinction(overcast);
    set('u_skySigma', lowerExtinction);
    set('u_skyUpperSigma', upperExtinction);
    set('u_skyDriftX', value(sky, 'skyAtmosphere', 'u_cloudDriftX'));
    set('u_skyDriftZ', value(sky, 'skyAtmosphere', 'u_cloudDriftZ'));
    set('u_skyEvolve', value(sky, 'skyAtmosphere', 'u_cloudEvolve'));
    set('u_skyScale', value(sky, 'skyAtmosphere', 'u_cloudScale'));
    set('u_skySoftness', value(sky, 'skyAtmosphere', 'u_cloudSoftness'));
    set('u_cloud2Coverage', upperCoverage);
    if (upperCoverage > CLOUD_MIN_COVERAGE) {
        for (const name of ['u_cloud2Base', 'u_cloud2Thickness', 'u_cloud2Scale', 'u_cloud2DriftX', 'u_cloud2DriftZ']) {
            set(name, value(sky, 'skyAtmosphere', name));
        }
    }
    // The masks that shape those clouds, as the sky has them: the same drawn clouds and the same lit air.
    for (const [mask, tile] of CLOUD_MASKS) {
        const ref = sky.textures.get(mask);
        if (ref) fog.textures.set(mask, ref); else fog.textures.delete(mask);
        set(tile, ref ? value(sky, 'skyAtmosphere', tile) : 0);
    }
}
