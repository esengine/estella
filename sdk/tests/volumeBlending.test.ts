// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import {
    signedDistanceBox,
    signedDistanceSphere,
    computeVolumeFactor,
    blendVolumeEffects,
} from '../src/postprocess/volumeBlending';

describe('volumeBlending', () => {
    describe('signedDistanceBox', () => {
        it('returns negative distance when point is inside box', () => {
            const dist = signedDistanceBox(0, 0, 0, 0, 0, 0, 5, 5, 0);
            expect(dist).toBeLessThan(0);
        });

        it('returns 0 when point is on box edge', () => {
            const dist = signedDistanceBox(5, 0, 0, 0, 0, 0, 5, 5, 0);
            expect(dist).toBeCloseTo(0, 5);
        });

        it('returns positive distance when point is outside box', () => {
            const dist = signedDistanceBox(8, 0, 0, 0, 0, 0, 5, 5, 0);
            expect(dist).toBeCloseTo(3, 5);
        });

        it('handles offset center', () => {
            const dist = signedDistanceBox(15, 10, 0, 10, 10, 0, 5, 5, 0);
            expect(dist).toBeCloseTo(0, 5);
        });

        it('handles point at corner outside', () => {
            const dist = signedDistanceBox(8, 8, 0, 0, 0, 0, 5, 5, 0);
            expect(dist).toBeCloseTo(Math.sqrt(9 + 9), 5);
        });
    });

    // A volume is a volume of world, not a column through it. The cases above are
    // these functions with a shared depth; a `0` half-depth is what keeps a flat
    // scene's box reaching through every depth, as it always did.
    describe('depth', () => {
        it('a box with a half-depth excludes what is outside it', () => {
            expect(signedDistanceBox(0, 0, 0, 0, 0, 0, 5, 5, 5)).toBeLessThan(0);
            expect(signedDistanceBox(0, 0, 9, 0, 0, 0, 5, 5, 5)).toBeCloseTo(4);
        });

        it('a box with no half-depth reaches through every depth', () => {
            expect(signedDistanceBox(0, 0, 900, 0, 0, 0, 5, 5, 0)).toBeLessThan(0);
        });

        it('a sphere is a sphere, not a cylinder', () => {
            expect(signedDistanceSphere(0, 0, 9, 0, 0, 0, 5)).toBeCloseTo(4);
            expect(signedDistanceSphere(0, 0, 3, 0, 0, 0, 5)).toBeCloseTo(-2);
        });

        it('a camera two floors up is outside a volume on this one', () => {
            const volume = {
                effects: [], isGlobal: false, shape: 'sphere' as const,
                size: { x: 50, y: 50 }, priority: 0, weight: 1, blendDistance: 0,
            };
            const here = computeVolumeFactor(volume, { x: 0, y: 0, z: 0 }, 0, 0, 0);
            const upstairs = computeVolumeFactor(volume, { x: 0, y: 0, z: 0 }, 0, 0, 400);
            expect(here).toBe(1);
            expect(upstairs).toBe(0);
        });
    });

    describe('signedDistanceSphere', () => {
        it('returns negative distance when point is inside sphere', () => {
            const dist = signedDistanceSphere(1, 0, 0, 0, 0, 0, 5);
            expect(dist).toBeCloseTo(-4, 5);
        });

        it('returns 0 when point is on sphere edge', () => {
            const dist = signedDistanceSphere(5, 0, 0, 0, 0, 0, 5);
            expect(dist).toBeCloseTo(0, 5);
        });

        it('returns positive distance when point is outside sphere', () => {
            const dist = signedDistanceSphere(8, 0, 0, 0, 0, 0, 5);
            expect(dist).toBeCloseTo(3, 5);
        });

        it('handles offset center', () => {
            const dist = signedDistanceSphere(15, 10, 0, 10, 10, 0, 5);
            expect(dist).toBeCloseTo(0, 5);
        });
    });

    describe('computeVolumeFactor', () => {
        const baseTransform = { x: 0, y: 0 };

        it('returns 1 for global volumes', () => {
            const volume = {
                effects: [],
                isGlobal: true,
                shape: 'box' as const,
                size: { x: 5, y: 5 },
                priority: 0,
                weight: 1,
                blendDistance: 0,
            };
            const factor = computeVolumeFactor(volume, baseTransform, 100, 100);
            expect(factor).toBe(1);
        });

        it('honors a global volume\'s weight (not always 1)', () => {
            const volume = {
                effects: [], isGlobal: true, shape: 'box' as const,
                size: { x: 5, y: 5 }, priority: 0, weight: 0.5, blendDistance: 0,
            };
            expect(computeVolumeFactor(volume, baseTransform, 100, 100)).toBeCloseTo(0.5, 5);
        });

        it('returns weight when point is inside box volume', () => {
            const volume = {
                effects: [],
                isGlobal: false,
                shape: 'box' as const,
                size: { x: 5, y: 5 },
                priority: 0,
                weight: 0.8,
                blendDistance: 0,
            };
            const factor = computeVolumeFactor(volume, baseTransform, 0, 0);
            expect(factor).toBeCloseTo(0.8, 5);
        });

        it('returns 0 when point is outside box volume with no blend distance', () => {
            const volume = {
                effects: [],
                isGlobal: false,
                shape: 'box' as const,
                size: { x: 5, y: 5 },
                priority: 0,
                weight: 1,
                blendDistance: 0,
            };
            const factor = computeVolumeFactor(volume, baseTransform, 10, 0);
            expect(factor).toBe(0);
        });

        it('returns interpolated factor within blend distance', () => {
            const volume = {
                effects: [],
                isGlobal: false,
                shape: 'box' as const,
                size: { x: 5, y: 5 },
                priority: 0,
                weight: 1,
                blendDistance: 4,
            };
            const factor = computeVolumeFactor(volume, baseTransform, 7, 0);
            expect(factor).toBeCloseTo(0.5, 5);
        });

        it('returns 0 when point is beyond blend distance', () => {
            const volume = {
                effects: [],
                isGlobal: false,
                shape: 'box' as const,
                size: { x: 5, y: 5 },
                priority: 0,
                weight: 1,
                blendDistance: 2,
            };
            const factor = computeVolumeFactor(volume, baseTransform, 10, 0);
            expect(factor).toBe(0);
        });

        it('works with sphere shape', () => {
            const volume = {
                effects: [],
                isGlobal: false,
                shape: 'sphere' as const,
                size: { x: 5, y: 5 },
                priority: 0,
                weight: 1,
                blendDistance: 0,
            };
            const factor = computeVolumeFactor(volume, baseTransform, 3, 0);
            expect(factor).toBeCloseTo(1, 5);
        });

        it('returns 0 for sphere when outside', () => {
            const volume = {
                effects: [],
                isGlobal: false,
                shape: 'sphere' as const,
                size: { x: 5, y: 5 },
                priority: 0,
                weight: 1,
                blendDistance: 0,
            };
            const factor = computeVolumeFactor(volume, baseTransform, 10, 0);
            expect(factor).toBe(0);
        });
    });

    describe('blendVolumeEffects', () => {
        const volumeOf = (uniforms: Record<string, unknown>, colors?: Record<string, unknown>) => ({
            data: {
                effects: [{ type: 'heightFog', enabled: true, uniforms, ...(colors ? { colors } : {}) }],
                isGlobal: true, shape: 'box', size: { x: 5, y: 5 }, priority: 0, weight: 1, blendDistance: 0,
            } as unknown as Parameters<typeof blendVolumeEffects>[0][number]['data'],
            factor: 1,
        });

        it('reads a colour written among the uniforms as the colour it is, not as NaN', () => {
            const fog = blendVolumeEffects([volumeOf({ u_density: 0.01, u_fogColor: { r: 0.5, g: 0.6, b: 0.7, a: 1 } })]).get('heightFog')!;
            expect(fog.uniforms.has('u_fogColor')).toBe(false);
            expect(fog.colors.get('u_fogColor')).toEqual({ r: 0.5, g: 0.6, b: 0.7, a: 1 });
            expect([...fog.uniforms.values()].every(Number.isFinite)).toBe(true);
        });

        it('lets the colours block win over the same colour among the uniforms', () => {
            const fog = blendVolumeEffects([volumeOf({ u_fogColor: { r: 1, g: 0, b: 0, a: 1 } }, { u_fogColor: { r: 0, g: 0, b: 1, a: 1 } })]).get('heightFog')!;
            expect(fog.colors.get('u_fogColor')).toEqual({ r: 0, g: 0, b: 1, a: 1 });
        });

        it('leaves out a uniform that is not a number', () => {
            const fog = blendVolumeEffects([volumeOf({ u_skyDriftX: 'fast', u_startDistance: 2 })]).get('heightFog')!;
            expect(fog.uniforms.has('u_skyDriftX')).toBe(false);
            expect(fog.uniforms.get('u_startDistance')).toBe(2);
        });

        it('fades height fog opacity without shifting the fog layer or changing how it is lit', () => {
            const settings = {
                u_density: 0.004, u_heightFalloff: 0.02, u_baseHeight: 350, u_startDistance: 120,
                u_planetRadius: 100000, u_planetY: -100000,
                u_followSun: 0, u_sunAzimuth: 180, u_sunElevation: 12, u_sunExponent: 8,
                u_skyFog: 0.8, u_inscatter: 0.6, u_volumetric: 0.75, u_volumeRange: 900, u_cloudShade: 0.5, u_temporal: 0,
            };
            const partial = blendVolumeEffects([{ ...volumeOf({ ...settings, u_maxOpacity: 0.8 }), factor: 0.25 }])
                .get('heightFog')!.uniforms;
            expect(Object.fromEntries(partial)).toMatchObject({ ...settings, u_maxOpacity: 0.2 });

            const implicit = blendVolumeEffects([{ ...volumeOf({}), factor: 0.25 }]).get('heightFog')!.uniforms;
            expect(implicit.get('u_maxOpacity')).toBe(0.25);
            expect(implicit.get('u_density')).toBe(0.0015);
        });

        it('fades 2D mist density at a volume edge while keeping its banks and drift in place', () => {
            const settings = { u_coverage: 0.8, u_scale: 240, u_speed: 36, u_direction: 270, u_glow: 1.2 };
            const at = (uniforms: Record<string, number>, factor: number, priority = 0) => ({
                data: { ...volumeOf({}).data, priority, effects: [{ type: 'mist2d', enabled: true, uniforms }] },
                factor,
            });
            const blended = (...volumes: ReturnType<typeof at>[]) =>
                Object.fromEntries(blendVolumeEffects(volumes).get('mist2d')!.uniforms);
            expect(blended(at({ ...settings, u_density: 0.8 }, 0.25))).toEqual({ ...settings, u_density: 0.2 });
            expect(blended(at({}, 0.25))).toMatchObject({ u_density: 0.55 * 0.25, u_scale: 520, u_speed: 18 });
            expect(blended(at({}, 1), at({ u_speed: 36, u_scale: 240 }, 0.5, 1)))
                .toMatchObject({ u_density: 0.55, u_scale: 380, u_speed: 27 });
        });

        it('returns empty map when no active volumes', () => {
            const result = blendVolumeEffects([]);
            expect(result.size).toBe(0);
        });

        it('merges existing same-type entries at the first active entry with later explicit values', () => {
            const data: ReturnType<typeof volumeOf>['data'] = {
                ...volumeOf({}).data,
                effects: [
                    { type: 'sharpen', enabled: false, uniforms: { u_limit: 1 } },
                    { type: 'bloom', enabled: true, uniforms: {} },
                    { type: 'sharpen', enabled: true, uniforms: { u_intensity: 0.25, u_limit: 0.5 } },
                    { type: 'vignette', enabled: true, uniforms: {} },
                    { type: 'sharpen', enabled: true, uniforms: { u_intensity: 0.75 } },
                ],
            };
            const blended = blendVolumeEffects([{ data, factor: 1 }]);
            expect([...blended.keys()]).toEqual(['bloom', 'sharpen', 'vignette']);
            expect(Object.fromEntries(blended.get('sharpen')!.uniforms)).toEqual({ u_intensity: 0.75, u_limit: 0.5 });
        });

        it('fades bloom intensity without moving its bright-pass threshold or changing its radius', () => {
            const bloom = (uniforms: Record<string, number>, factor: number, priority = 0) => ({
                data: { ...volumeOf({}).data, priority, effects: [{ type: 'bloom', enabled: true, uniforms }] },
                factor,
            });
            const blended = (...volumes: ReturnType<typeof bloom>[]) =>
                Object.fromEntries(blendVolumeEffects(volumes).get('bloom')!.uniforms);

            expect(blended(bloom({ u_threshold: 1.2, u_radius: 3, u_intensity: 2 }, 0.25)))
                .toEqual({ u_threshold: 1.2, u_radius: 3, u_intensity: 0.5 });
            expect(blended(bloom({}, 0.25))).toEqual({ u_threshold: 0.4, u_radius: 1, u_intensity: 0.375 });
            expect(blended(bloom({}, 1), bloom({ u_threshold: 1.2, u_radius: 3 }, 0.5, 1)))
                .toEqual({ u_threshold: 0.8, u_radius: 2, u_intensity: 1.5 });
        });

        it('fades highlight strength without changing the knee or curve of a single volume', () => {
            const grade = (uniforms: Record<string, number>, factor: number, priority = 0) => ({
                data: { ...volumeOf({}).data, priority, effects: [{ type: 'highlightCompression', enabled: true, uniforms }] },
                factor,
            });
            const blended = (...volumes: ReturnType<typeof grade>[]) =>
                Object.fromEntries(blendVolumeEffects(volumes).get('highlightCompression')!.uniforms);
            const bounded = { u_threshold: 0.75, u_intensity: 4, u_reinhard: 1 };
            expect(blended(grade({}, 1)).u_reinhard).toBe(0);
            expect(blended(grade(bounded, 0.25))).toEqual({ ...bounded, u_intensity: 1 });
            expect(blended(grade({}, 1), grade(bounded, 0.5, 1)).u_reinhard).toBeCloseTo(0.5);
        });

        it('fades the strength of a lens flare while preserving its shape and tint', () => {
            const tint = { r: 0.25, g: 0.5, b: 1, a: 1 };
            const style = { u_threshold: 1.4, u_ghosts: 2, u_dispersal: 0.9, u_haloWidth: 0.32, u_chromatic: 0.03 };
            const flare = (uniforms: Record<string, number>, factor: number, priority = 0, color?: typeof tint) => ({
                data: {
                    ...volumeOf({}).data, priority,
                    effects: [{ type: 'lensFlare', enabled: true, uniforms, colors: color && { u_tint: color } }],
                },
                factor,
            });
            const blended = (...volumes: ReturnType<typeof flare>[]) => blendVolumeEffects(volumes).get('lensFlare')!;
            const partial = blended(flare({ ...style, u_intensity: 2 }, 0.25, 0, tint));
            expect(Object.fromEntries(partial.uniforms)).toEqual({ ...style, u_intensity: 0.5 });
            expect(partial.colors.get('u_tint')).toEqual(tint);

            const implicit = blended(flare({}, 0.25));
            expect(implicit.uniforms.get('u_intensity')).toBe(0.1);
            expect(implicit.uniforms.get('u_ghosts')).toBe(5);
            const overlapping = blended(flare({ u_ghosts: 2 }, 1, 0, tint),
                flare({ u_ghosts: 3 }, 0.5, 1, { r: 0.75, g: 0.5, b: 0, a: 1 }));
            expect(overlapping.uniforms.get('u_ghosts')).toBe(2.5);
            expect(overlapping.colors.get('u_tint')).toEqual({ r: 0.5, g: 0.5, b: 0.5, a: 1 });
        });

        const distanceFog = (uniforms: Record<string, number>, factor: number, priority = 0) => ({
            data: {
                effects: [{ type: 'distanceFog', enabled: true, uniforms }],
                isGlobal: true, shape: 'box' as const, size: { x: 5, y: 5 }, priority, weight: 1, blendDistance: 0,
            },
            factor,
        });

        it('fades the strength of a lone distance fog without shortening its authored interval', () => {
            const authored = blendVolumeEffects([distanceFog({ u_fogNear: 10, u_fogFar: 60, u_intensity: 0.8 }, 0.25)])
                .get('distanceFog')!.uniforms;
            expect(Object.fromEntries(authored)).toEqual({ u_fogNear: 10, u_fogFar: 60, u_intensity: 0.2 });

            const implicit = blendVolumeEffects([distanceFog({}, 0.25)]).get('distanceFog')!.uniforms;
            expect(implicit.get('u_intensity')).toBe(0.25);
        });

        it('interpolates a local distance fog interval from the values the underlying fog already uses', () => {
            const blended = blendVolumeEffects([
                distanceFog({}, 1),
                distanceFog({ u_fogNear: 30, u_fogFar: 100, u_intensity: 0.5 }, 0.5, 1),
            ]).get('distanceFog')!.uniforms;
            expect(Object.fromEntries(blended)).toEqual({ u_fogNear: 20, u_fogFar: 80, u_intensity: 0.75 });
        });

        it.each([
            ['skyAtmosphere', 'u_sunAzimuth'], ['heightFog', 'u_sunAzimuth'],
            ['lightShafts', 'u_sunAzimuth'], ['contactShadows', 'u_sunAzimuth'],
            ['skyAtmosphere', 'u_windDirection'], ['mist2d', 'u_direction'],
        ])('takes the short path for %s %s across north', (type, heading) => {
            const at = (value: number | undefined, factor: number, priority: number) => ({
                data: {
                    ...volumeOf({}).data,
                    priority,
                    effects: [{ type, enabled: true, uniforms: value === undefined ? {} : { [heading]: value } }],
                },
                factor,
            });
            const angle = (...volumes: ReturnType<typeof at>[]) => blendVolumeEffects(volumes).get(type)!.uniforms.get(heading);
            expect(angle(at(350, 0.25, 0))).toBe(350);
            expect(angle(at(350, 1, 0), at(10, 0.25, 1))).toBe(355);
            expect(angle(at(350, 1, 0), at(10, 0.5, 1))).toBe(0);
            expect(angle(at(10, 1, 0), at(350, 0.25, 1))).toBe(5);
            expect(angle(at(350, 1, 0), at(10, 1, 1))).toBe(10);
            if (heading === 'u_sunAzimuth') {
                expect(angle(at(undefined, 1, 0), at(350, 0.5, 1))).toBe(15);
                const standalone = at(350, 0.25, 0);
                Object.assign(standalone.data.effects[0]!.uniforms, { u_sunElevation: 20, u_followSun: 0 });
                const values = blendVolumeEffects([standalone]).get(type)!.uniforms;
                expect(values.get('u_sunElevation')).toBe(20);
                expect(values.get('u_followSun')).toBe(0);
            }
        });

        it('returns single volume effects when only one active', () => {
            const result = blendVolumeEffects([
                {
                    data: {
                        effects: [
                            { type: 'blur', enabled: true, uniforms: { u_intensity: 5 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 0,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 1,
                },
            ]);
            expect(result.size).toBe(1);
            const blur = result.get('blur')!;
            expect(blur.enabled).toBe(true);
            expect(blur.uniforms.get('u_intensity')).toBe(5);
        });

        it('blends a multiplicative param from its neutral (1), an intensity param from 0', () => {
            const result = blendVolumeEffects([
                {
                    data: {
                        effects: [
                            { type: 'colorGrade', enabled: true, uniforms: { u_contrast: 2 } },
                            { type: 'blur', enabled: true, uniforms: { u_intensity: 4 } },
                        ],
                        isGlobal: true, shape: 'box', size: { x: 5, y: 5 },
                        priority: 0, weight: 1, blendDistance: 0,
                    },
                    factor: 0.25, // partially active (a soft volume edge)
                },
            ]);
            // contrast neutral is 1: 1 + (2-1)*0.25 = 1.25 (NOT 2*0.25 = 0.5, which crushes to grey).
            expect(result.get('colorGrade')!.uniforms.get('u_contrast')).toBeCloseTo(1.25, 5);
            // intensity neutral is 0: 0 + (4-0)*0.25 = 1 (unchanged fade-from-off behavior).
            expect(result.get('blur')!.uniforms.get('u_intensity')).toBeCloseTo(1, 5);
        });

        it('higher priority volume overrides lower priority', () => {
            const result = blendVolumeEffects([
                {
                    data: {
                        effects: [
                            { type: 'blur', enabled: true, uniforms: { u_intensity: 2 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 0,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 1,
                },
                {
                    data: {
                        effects: [
                            { type: 'blur', enabled: true, uniforms: { u_intensity: 10 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 1,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 1,
                },
            ]);
            const blur = result.get('blur')!;
            expect(blur.uniforms.get('u_intensity')).toBe(10);
        });

        it('lerps uniforms based on factor', () => {
            const result = blendVolumeEffects([
                {
                    data: {
                        effects: [
                            { type: 'blur', enabled: true, uniforms: { u_intensity: 0 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 0,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 1,
                },
                {
                    data: {
                        effects: [
                            { type: 'blur', enabled: true, uniforms: { u_intensity: 10 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 1,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 0.5,
                },
            ]);
            const blur = result.get('blur')!;
            expect(blur.uniforms.get('u_intensity')).toBeCloseTo(5, 5);
        });

        it('combines different effect types from multiple volumes', () => {
            const result = blendVolumeEffects([
                {
                    data: {
                        effects: [
                            { type: 'blur', enabled: true, uniforms: { u_intensity: 5 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 0,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 1,
                },
                {
                    data: {
                        effects: [
                            { type: 'vignette', enabled: true, uniforms: { u_intensity: 0.8 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 1,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 1,
                },
            ]);
            expect(result.size).toBe(2);
            expect(result.has('blur')).toBe(true);
            expect(result.has('vignette')).toBe(true);
        });

        it('disabled effects are not included', () => {
            const result = blendVolumeEffects([
                {
                    data: {
                        effects: [
                            { type: 'blur', enabled: false, uniforms: { u_intensity: 5 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 0,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 1,
                },
            ]);
            expect(result.size).toBe(0);
        });

        it('zero factor volume does not contribute', () => {
            const result = blendVolumeEffects([
                {
                    data: {
                        effects: [
                            { type: 'blur', enabled: true, uniforms: { u_intensity: 10 } },
                        ],
                        isGlobal: true,
                        shape: 'box',
                        size: { x: 5, y: 5 },
                        priority: 0,
                        weight: 1,
                        blendDistance: 0,
                    },
                    factor: 0,
                },
            ]);
            expect(result.size).toBe(0);
        });
    });

    describe('local volume gating (per-camera integration shape)', () => {
        const localBlur = {
            effects: [{ type: 'blur', enabled: true, uniforms: { u_intensity: 5 } }],
            isGlobal: false,
            shape: 'box' as const,
            size: { x: 100, y: 100 },
            priority: 0,
            weight: 1,
            blendDistance: 0,
        };

        it('camera inside the volume applies its effect', () => {
            const factor = computeVolumeFactor(localBlur, { x: 0, y: 0 }, 0, 0);
            const blended = blendVolumeEffects([{ data: localBlur, factor }]);
            expect(blended.get('blur')?.uniforms.get('u_intensity')).toBeCloseTo(5, 5);
        });

        it('camera outside the volume applies nothing', () => {
            const factor = computeVolumeFactor(localBlur, { x: 0, y: 0 }, 500, 0);
            const active = factor > 0 ? [{ data: localBlur, factor }] : [];
            expect(blendVolumeEffects(active).size).toBe(0);
        });

        it('camera in the blend band applies a partial effect', () => {
            const feathered = { ...localBlur, blendDistance: 50 };
            const factor = computeVolumeFactor(feathered, { x: 0, y: 0 }, 125, 0);
            const blended = blendVolumeEffects([{ data: feathered, factor }]);
            expect(blended.get('blur')?.uniforms.get('u_intensity')).toBeCloseTo(2.5, 5);
        });
    });

    describe('colour params', () => {
        const volume = (colors: Record<string, { r: number; g: number; b: number; a: number }> | undefined) => ({
            effects: [{ type: 'distanceFog', enabled: true, uniforms: {}, ...(colors ? { colors } : {}) }],
            isGlobal: true, shape: 'box' as const, size: { x: 5, y: 5 }, priority: 0, weight: 1, blendDistance: 0,
        });
        const night = { r: 0.05, g: 0.07, b: 0.1, a: 1 };

        it('carries the volume colour through at full weight', () => {
            const fog = blendVolumeEffects([{ data: volume({ u_fogColor: night }), factor: 1 }]).get('distanceFog')!;
            expect(fog.colors.get('u_fogColor')).toEqual(night);
        });

        it('fades from the effect default, not from black, at partial weight', () => {
            const fog = blendVolumeEffects([{ data: volume({ u_fogColor: night }), factor: 0.5 }]).get('distanceFog')!;
            const c = fog.colors.get('u_fogColor')!;
            expect(c.r).toBeCloseTo((0.6 + 0.05) / 2, 5);
            expect(c.g).toBeCloseTo((0.68 + 0.07) / 2, 5);
            expect(c.b).toBeCloseTo((0.78 + 0.1) / 2, 5);
        });

        it('lets a later volume pull the colour toward its own by its factor', () => {
            const warm = { r: 1, g: 0.5, b: 0, a: 1 };
            const later = { ...volume({ u_fogColor: warm }), priority: 1 };
            const fog = blendVolumeEffects([
                { data: volume({ u_fogColor: night }), factor: 1 },
                { data: later, factor: 0.5 },
            ]).get('distanceFog')!;
            const c = fog.colors.get('u_fogColor')!;
            expect(c.r).toBeCloseTo((0.05 + 1) / 2, 5);
            expect(c.g).toBeCloseTo((0.07 + 0.5) / 2, 5);
        });

        it('leaves a volume that names no colour with none to apply', () => {
            const fog = blendVolumeEffects([{ data: volume(undefined), factor: 1 }]).get('distanceFog')!;
            expect(fog.colors.size).toBe(0);
        });
    });
});

describe('the effects the scene resolves for an eye that is not a camera entity', () => {
    it.each(['lightShafts', 'heightFog'])('releases the sky horizon for %s when leaving the sky volume or choosing an independent sun', async (type) => {
        const { effectsAt } = await import('../src/postprocess/volumeSystem');
        const bounds = { priority: 0, weight: 1, blendDistance: 0, shape: 'box' as const, size: { x: 10, y: 10, z: 10 } };
        const uniforms = { u_followSun: 1, u_sunAzimuth: 360, u_sunElevation: -3 };
        const skyUniforms = { u_followSun: 1, u_altitude: 20, u_panorama: 0, u_sunAzimuth: 0, u_sunElevation: -3 };
        const tx = { x: 0, y: 0, z: 0 };
        const volumes = [
            { tx, data: { ...bounds, isGlobal: true, effects: [{ type, enabled: true, uniforms }] } },
            { tx, data: { ...bounds, isGlobal: false, effects: [{ type: 'skyAtmosphere', enabled: true, uniforms: skyUniforms }] } },
        ];
        const resolve = (x: number) => effectsAt(volumes, x, 0, 0).get(type)!.uniforms;
        expect(resolve(0).get('u_skyHorizonWeight')).toBe(1);
        expect(resolve(0).get('u_skyHorizonFallbackWeight')).toBe(type === 'heightFog' ? 1 : 0);
        uniforms.u_sunElevation = 3;
        expect(resolve(0).get('u_skyHorizonWeight')).toBe(1);
        expect(resolve(0).get('u_skyHorizonFallbackWeight')).toBe(0);
        uniforms.u_sunElevation = -3;
        expect(resolve(0).get('u_skyHorizonMax')).toBeLessThan(-0.07);
        skyUniforms.u_altitude = 0;
        const seaLevelHorizon = resolve(0).get('u_skyHorizonMax');
        skyUniforms.u_altitude = -0.4;
        const belowGround = effectsAt(volumes, 0, 0, 0);
        expect(belowGround.get('skyAtmosphere')!.uniforms.get('u_altitude')).toBe(0);
        expect(belowGround.get(type)!.uniforms.get('u_skyHorizonMax')).toBe(seaLevelHorizon);
        expect(skyUniforms.u_altitude).toBe(-0.4);
        expect(resolve(20).get('u_skyHorizonWeight')).toBe(0);
        expect(resolve(20).get('u_skyHorizonFallbackWeight')).toBe(0);
        skyUniforms.u_panorama = 0.01;
        expect(resolve(0).get('u_skyHorizonWeight')).toBeCloseTo(0.99);
        skyUniforms.u_panorama = 0.25;
        expect(resolve(0).get('u_skyHorizonWeight')).toBe(0.75);
        skyUniforms.u_panorama = 1;
        expect(resolve(0).get('u_skyHorizonWeight')).toBe(0);
        skyUniforms.u_panorama = 0;
        uniforms.u_followSun = 0;
        expect(resolve(0).get('u_skyHorizonWeight')).toBe(0);
        expect(resolve(0).get('u_skyHorizonFallbackWeight')).toBe(1);
        skyUniforms.u_followSun = 0;
        expect(resolve(0).get('u_skyHorizonWeight')).toBe(1);
        expect(resolve(0).get('u_skyHorizonFallbackWeight')).toBe(1);
        uniforms.u_followSun = 1;
        expect(resolve(0).get('u_skyHorizonWeight')).toBe(0);
        expect(resolve(0).get('u_skyHorizonFallbackWeight')).toBe(type === 'heightFog' ? 1 : 0);
        uniforms.u_sunElevation = 2;
        expect(resolve(0).get('u_skyHorizonWeight')).toBe(0);
        expect(resolve(0).get('u_skyHorizonFallbackWeight')).toBe(0);
    });

    it.each([['lightShafts', 'u_shaftOvercast'], ['heightFog', 'u_fogSunOvercast']])(
        'passes resolved overcast to %s only while sharing the sky sun', async (type, parameter) => {
            const { effectsAt } = await import('../src/postprocess/volumeSystem');
            const bounds = { priority: 0, weight: 1, blendDistance: 0, shape: 'box' as const, size: { x: 10, y: 10, z: 10 } };
            const tx = { x: 0, y: 0, z: 0 };
            const sun = { u_followSun: 0, u_sunAzimuth: 180, u_sunElevation: 20 };
            const sky = { ...sun, u_overcast: 1, u_panorama: 0 };
            const volumes = [
                { tx, data: { ...bounds, isGlobal: true, effects: [{ type, enabled: true, uniforms: sun }] } },
                { tx, data: { ...bounds, isGlobal: false, effects: [{ type: 'skyAtmosphere', enabled: true, uniforms: sky }] } },
            ];
            const resolve = (x = 0) => effectsAt(volumes, x, 0, 0).get(type)!.uniforms.get(parameter);
            expect(resolve()).toBe(1);
            expect(resolve(20)).toBe(0);
            sky.u_overcast = 0.5;
            sky.u_panorama = 0.25;
            expect(resolve()).toBe(0.5);
            sky.u_panorama = 1;
            expect(resolve()).toBe(0);
            sky.u_panorama = 0;
            sun.u_sunAzimuth = 90;
            expect(resolve()).toBe(0);
        });

    it('enables cloud-mask sampling only while the texture is available', async () => {
        const { effectsAt, setVolumeTextureResources } = await import('../src/postprocess/volumeSystem');
        const { PostProcessAPI } = await import('../src/postprocess/PostProcessAPI');
        const data = {
            isGlobal: true, priority: 0, weight: 1, blendDistance: 0, shape: 'box' as const, size: { x: 10, y: 10, z: 10 },
            effects: [{ type: 'skyAtmosphere', enabled: true, uniforms: { u_cloudMaskTile: 4 }, textures: { u_cloudMask: 'clouds.png' } }],
        };
        let handle = 0;
        const api = new PostProcessAPI();
        setVolumeTextureResources(api, { resolve: () => handle, create: () => 0 });
        const resolveSky = () => effectsAt([{ data, tx: { x: 0, y: 0, z: 0 } }], 0, 0, 0,
            undefined, false, false, null, true, api).get('skyAtmosphere')!;
        expect(resolveSky().uniforms.get('u_cloudMaskTile')).toBe(0);
        expect(resolveSky().textures.has('u_cloudMask')).toBe(false);
        handle = 7;
        expect(resolveSky().uniforms.get('u_cloudMaskTile')).toBe(4);
        expect(resolveSky().textures.get('u_cloudMask')).toBe('@runtime:u_cloudMask#7');
        handle = 8;
        expect(resolveSky().textures.get('u_cloudMask')).toBe('@runtime:u_cloudMask#8');
        expect(data.effects[0]!.textures.u_cloudMask).toBe('clouds.png');
    });

    it('are the global volume\'s anywhere, and a local volume\'s only where the eye is inside it', async () => {
        const { effectsAt } = await import('../src/postprocess/volumeSystem');
        const volume = (isGlobal: boolean, type: string) => ({
            isGlobal, priority: 0, weight: 1, blendDistance: 0, shape: 'box', size: { x: 10, y: 10, z: 10 },
            effects: [{ type, enabled: true, uniforms: {}, colors: {}, textures: {} }],
        }) as never;
        const tx = { x: 0, y: 0, z: 0 };
        const volumes = [{ data: volume(true, 'skyAtmosphere'), tx }, { data: volume(false, 'bloom'), tx: { x: 500, y: 0, z: 0 } }];
        expect([...effectsAt(volumes, 4000, 20, 4000).keys()]).toEqual(['skyAtmosphere']);
        expect([...effectsAt(volumes, 500, 0, 0).keys()].sort()).toEqual(['bloom', 'skyAtmosphere']);
    });

    it('requests the built-in sky shadow tile only while a cloud layer can cast it', async () => {
        const { effectsAt } = await import('../src/postprocess/volumeSystem');
        const uniforms: Record<string, number> = {};
        const data = {
            isGlobal: true, priority: 0, weight: 1, blendDistance: 0, shape: 'box' as const, size: { x: 10, y: 10, z: 10 },
            effects: [{ type: 'skyAtmosphere', enabled: true, uniforms }],
        };
        const volumes = [{ data, tx: { x: 0, y: 0, z: 0 } }];
        const casts = () => effectsAt(volumes, 0, 0, 0).get('skyAtmosphere')?.uniforms.get('u_castCloudShadows');
        expect(casts()).toBe(1);
        uniforms.u_clouds = 0;
        expect(casts()).toBe(0);
        uniforms.u_cloud2Coverage = 0.4;
        expect(casts()).toBe(1);
        uniforms.u_cloud2Coverage = 0;
        uniforms.u_overcast = 0.4;
        expect(casts()).toBe(1);
        uniforms.u_overcast = 0.0105;
        uniforms.u_clouds = 0.01;
        uniforms.u_cloud2Coverage = 0.01;
        expect(casts()).toBe(0);
        uniforms.u_overcast = 0.011;
        expect(casts()).toBe(1);
        uniforms.u_overcast = 0;
        uniforms.u_cloud2Coverage = 0.0101;
        expect(casts()).toBe(1);
        uniforms.u_clouds = 0.4;
        uniforms.u_sunElevation = 1;
        expect(casts()).toBe(1);
        uniforms.u_followSun = 0;
        expect(casts()).toBe(1);
        uniforms.u_planetRadius = 1000;
        expect(casts()).toBe(1);
        uniforms.u_planetRadius = 0;
        uniforms.u_sunElevation = 2;
        expect(casts()).toBe(1);
        // An orbital camera skips the visible deck, but the ground can still receive its shadow.
        uniforms.u_altitude = 0.65;
        uniforms.u_airScale = 0.01;
        expect(casts()).toBe(1);
        uniforms.u_castCloudShadows = 0;
        expect(casts()).toBe(0);
    });
});
