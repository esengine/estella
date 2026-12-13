// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { applyPlanetSky, applySkySunHorizon, skySunSetting } from '../src/postprocess/skyEnvironment';
import type { BlendedEffect } from '../src/postprocess/volumeBlending';

const effect = (uniforms: Record<string, number> = {}): BlendedEffect =>
    ({ enabled: true, uniforms: new Map(Object.entries(uniforms)), colors: new Map(), textures: new Map() }) as unknown as BlendedEffect;
const eye = { x: 0, y: 100, z: 0 };

describe('skySunSetting', () => {
    it('is the horizon the fog is given, so a light goes down where the sky draws its sun going down', () => {
        const sky = effect();
        const fog = effect({ u_followSun: 1 });
        applySkySunHorizon(new Map([['skyAtmosphere', sky], ['heightFog', fog]]), eye, false, false);
        const setting = skySunSetting(sky, eye);
        expect(setting.below).toBeLessThan(setting.above);
        expect(setting.below).toBeCloseTo(fog.uniforms.get('u_skyHorizonMin')!, 9);
        expect(setting.above).toBeCloseTo(fog.uniforms.get('u_skyHorizonMax')!, 9);
        expect(setting.up).toEqual([0, 1, 0]);
        expect(setting.weight).toBe(1);
    });

    it('counts for nothing where a picture is kept in place of the procedural sky', () => {
        expect(skySunSetting(effect({ u_panorama: 1 }), eye).weight).toBe(0);
    });
});

describe('applyPlanetSky', () => {
    it('gives a planet its own ground and the eye its height over it, and leaves a flat sky alone', () => {
        const sky = effect({ u_planetRadius: 1_000_000, u_planetX: 0, u_planetY: -1_000_000, u_planetZ: 0, u_unitsPerKm: 100_000, u_altitude: 0.1 });
        applyPlanetSky(new Map([['skyAtmosphere', sky]]), { x: 0, y: 300_000, z: 0 });
        expect(sky.uniforms.get('u_skyGroundKm')).toBeCloseTo(10, 9);
        expect(sky.uniforms.get('u_altitude')).toBeCloseTo(3, 9);
        // Its horizon falls as far as the planet's does: some forty degrees from three kilometres over a ten-kilometre world.
        const setting = skySunSetting(sky, { x: 0, y: 300_000, z: 0 });
        expect(Math.asin((setting.below + setting.above) / 2) * 180 / Math.PI).toBeCloseTo(-39.7, 0);
        const flat = effect({ u_altitude: 0.1 });
        applyPlanetSky(new Map([['skyAtmosphere', flat]]), eye);
        expect(flat.uniforms.has('u_skyGroundKm')).toBe(false);
        expect(flat.uniforms.get('u_altitude')).toBe(0.1);
    });
});
