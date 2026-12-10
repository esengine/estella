// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Post-process effects follow the project's units: a length a volume leaves unset takes its default in the
 *        project's units, so rain shelters within 30 m and screen-space reflections reach 200 m.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { blendVolumeEffects } from '../src/postprocess/volumeBlending';
import { getEffectDef, uniformInUnits } from '../src/postprocess/effects';
import { setWorldUnitsPerMeter, REFERENCE_UNITS_PER_METER } from '../src/ecs/worldUnits';
import { skyParamsOf } from '../src/postprocess/skyEnvironment';
import { applyCloudsToFog } from '../src/postprocess/cloudShafts';

afterEach(() => setWorldUnitsPerMeter(REFERENCE_UNITS_PER_METER));

const uniform = (type: string, name: string) => getEffectDef(type)!.uniforms.find((u) => u.name === name)!;
const volume = (type: string, uniforms: Record<string, number>) => ({
    data: { effects: [{ type, enabled: true, uniforms }], isGlobal: true, shape: 'box', size: { x: 5, y: 5 }, priority: 0, weight: 1, blendDistance: 0 } as never,
    factor: 1,
});

describe('a world-unit effect parameter', () => {
    it('is as declared at the reference scale — the very definition', () => {
        const u = uniform('rain', 'u_shelterRange');
        expect(uniformInUnits(u)).toBe(u);
        expect(u.defaultValue).toBe(3000);
    });

    it('in a metre project: a length scaled with its range, a rate per length by the inverse', () => {
        setWorldUnitsPerMeter(1);
        const shelter = uniformInUnits(uniform('rain', 'u_shelterRange'));
        expect(shelter.defaultValue).toBeCloseTo(30);
        expect(shelter.min).toBeCloseTo(1);
        expect(shelter.max).toBeCloseTo(300);
        expect(uniformInUnits(uniform('ssr', 'u_maxDistance')).defaultValue).toBeCloseTo(200);
        expect(uniformInUnits(uniform('heightFog', 'u_density')).defaultValue).toBeCloseTo(0.15);
        expect(uniformInUnits(uniform('rain', 'u_intensity')).defaultValue).toBe(1);   // not a length
    });

    it('is filled in, in the project\'s units, where a volume leaves it unset — and a stated one is left alone', () => {
        setWorldUnitsPerMeter(1);
        const rain = blendVolumeEffects([volume('rain', { u_intensity: 0.4, u_shelterRange: 12 })]).get('rain')!;
        expect(rain.uniforms.get('u_shelterRange')).toBe(12);
        expect(rain.uniforms.get('u_puddleScale')).toBeCloseTo(3.5);
        expect(rain.uniforms.get('u_intensity')).toBeCloseTo(0.4);
        expect(rain.uniforms.has('u_wind')).toBe(false);   // not a length: the shader's own default, as before
    });

    it('is not touched at the reference scale: a centimetre project renders as it did', () => {
        const rain = blendVolumeEffects([volume('rain', { u_intensity: 0.4 })]).get('rain')!;
        expect(rain.uniforms.has('u_shelterRange')).toBe(false);
        expect([...rain.uniforms.keys()]).toEqual(['u_intensity']);
    });

    it('uses the same physical distance fog defaults in metre and centimetre scenes', () => {
        setWorldUnitsPerMeter(1);
        const implicit = blendVolumeEffects([volume('distanceFog', {})]).get('distanceFog')!.uniforms;
        expect(Object.fromEntries(implicit)).toMatchObject({ u_fogNear: 0.1, u_fogFar: 0.6 });

        const authored = blendVolumeEffects([volume('distanceFog', { u_fogNear: 3 })]).get('distanceFog')!.uniforms;
        expect(Object.fromEntries(authored)).toMatchObject({ u_fogNear: 3, u_fogFar: 0.6 });
    });

    it('scales the default sky fog distance and preserves an authored distance in project units', () => {
        for (const scale of [1, REFERENCE_UNITS_PER_METER]) {
            setWorldUnitsPerMeter(scale);
            const implicit = blendVolumeEffects([volume('heightFog', {})]).get('heightFog')!.uniforms;
            expect(implicit.get('u_skyFogDistance')).toBe(1000 * scale);

            const authored = volume('heightFog', { u_skyFogDistance: 200 * scale });
            authored.factor = 0.5;
            const mixed = blendVolumeEffects([authored]).get('heightFog')!.uniforms;
            expect(mixed.get('u_skyFogDistance')).toBe(200 * scale);
        }
    });

    it('uses the same kilometre scale in sky baking and cloud shafts', () => {
        const sky = blendVolumeEffects([volume('skyAtmosphere', { u_cloudShadow: 1 })]).get('skyAtmosphere')!;
        const fog = blendVolumeEffects([volume('heightFog', { u_cloudShade: 1 })]).get('heightFog')!;
        const effects = new Map([['skyAtmosphere', sky], ['heightFog', fog]]);
        const units = skyParamsOf(sky);
        for (const [unitsPerMetre, expected] of [[100, 100000], [1, 1000]] as const) {
            setWorldUnitsPerMeter(unitsPerMetre);
            applyCloudsToFog(effects);
            expect(units('u_unitsPerKm')).toBe(expected);
            expect(fog.uniforms.get('u_skyUnits')).toBe(expected);
        }
        sky.uniforms.set('u_unitsPerKm', 2000);
        applyCloudsToFog(effects);
        expect(units('u_unitsPerKm')).toBe(2000);
        expect(fog.uniforms.get('u_skyUnits')).toBe(2000);
    });
});
