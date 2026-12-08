// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it } from 'vitest';
import { effectsAt } from '../src/postprocess/volumeSystem';
import { setCurrentWeather, blendWeather, WEATHER_NONE, WEATHER_RAIN, WEATHER_SNOW } from '../src/postprocess/weather';
import { setWorldUnitsPerMeter } from '../src/ecs/worldUnits';

const under = (preset: number) => {
    setCurrentWeather(blendWeather(preset, WEATHER_NONE, 0));
    return effectsAt([], 0, 0, 0);
};

describe('the lengths of an effect a weather brings to a scene with none', () => {
    afterEach(() => {
        setCurrentWeather(null);
        setWorldUnitsPerMeter(100);
    });

    it('are in a metre project\'s units: rain sheltered within 30 m, not 3 km', () => {
        setWorldUnitsPerMeter(1);
        const rain = under(WEATHER_RAIN).get('rain')!.uniforms;
        expect(rain.get('u_metre')).toBeCloseTo(1);
        expect(rain.get('u_shelterRange')).toBeCloseTo(30);
        expect(rain.get('u_puddleScale')).toBeCloseTo(3.5);
        const snow = under(WEATHER_SNOW).get('snowCover')!.uniforms;
        expect(snow.get('u_snowLineBand')).toBeCloseTo(1);
        expect(snow.get('u_grainScale')).toBeCloseTo(1.2);
        expect(snow.get('u_shelterRange')).toBeCloseTo(30);
    });

    it('are left to the shader at the reference of 100 units a metre', () => {
        const rain = under(WEATHER_RAIN).get('rain')!.uniforms;
        expect(rain.has('u_metre')).toBe(false);
        expect(rain.has('u_shelterRange')).toBe(false);
    });
});
