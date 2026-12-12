// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { applySkySunHorizon, skySunSetting } from '../src/postprocess/skyEnvironment';
import type { BlendedEffect } from '../src/postprocess/volumeSystem';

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
