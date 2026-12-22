// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
vi.mock('../src/render/material', () => {
    let next = 100;
    const sources = new Map<number, string>();
    return {
        materialDeclarationsRevision: vi.fn(() => 0),
        shaderDeclaresUniform: vi.fn((shader: number, name: string) =>
            sources.get(shader)?.includes(`#pragma param ${name} `) ?? false),
        Material: {
            createShader: vi.fn(() => ++next),
            compileShader: vi.fn((source: string) => {
                const shader = ++next;
                sources.set(shader, source);
                return shader;
            }),
            releaseShader: vi.fn(),
            materialsDeclaring: vi.fn(() => []),
        },
    };
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PostProcessAPI, initPostProcessAPI, shutdownPostProcessAPI } from '../src/postprocess';
import { postProcessVolumeSystem, resolvedLightingSky } from '../src/postprocess/volumeSystem';
import { qualityPassScale, qualityPassUniforms } from '../src/postprocess/qualityFilter';
import { effectOfPass, getAllEffectDefs, registerEffect } from '../src/postprocess/effects';
import { QualityController, defaultQualityProfile, parseQualityConfig, resolveQualityProfile, type QualityProfile } from '../src/render/quality';
import { QUALITY_SETTINGS, qualityEffectUniforms, type QualitySetting } from '../src/render/qualitySettings/index';
import { registerBasicEffectSources } from '../src/postprocess/sources/basic';
import { registerLightingEffectSources } from '../src/postprocess/sources/lighting';
import { registerAtmosphereEffectSources } from '../src/postprocess/sources/atmosphere';
import { defineSkyEffect } from '../src/postprocess/customSky';
import { advanceSkyClock, seekSkyClock, setSkyClockState, skyClockState } from '../src/postprocess/skyClock';
import { resetWeatherSystem, sceneClock, seekSceneClock, weatherSystem } from '../src/postprocess/weatherSystem';
import { WEATHER_CLEAR, WEATHER_NONE, WEATHER_STORM, WeatherDrive } from '../src/postprocess/weather';
import { TimeDrive, timeOfDayAt } from '../src/postprocess/timeOfDay';
import { setWorldUnitsPerMeter, REFERENCE_UNITS_PER_METER } from '../src/ecs/worldUnits';
import { VOXEL_ATLAS } from '../src/postprocess/voxelAtlas';
import type { ESEngineModule } from '../src/wasm';
import type { Entity } from '../src/types';

registerBasicEffectSources();
registerLightingEffectSources();
registerAtmosphereEffectSources();

const CAMERA = 7 as Entity;

function core() {
    return {
        postprocess_init: vi.fn().mockReturnValue(true),
        postprocess_shutdown: vi.fn(),
        postprocess_resize: vi.fn(),
        postprocess_isInitialized: vi.fn().mockReturnValue(true),
        postprocess_clearPasses: vi.fn(),
        postprocess_addPass: vi.fn().mockReturnValue(0),
        postprocess_setPassScale: vi.fn(),
        postprocess_setPassContinuesEffect: vi.fn(),
        postprocess_setPassTexture: vi.fn(),
        postprocess_setUniformFloat: vi.fn(),
        postprocess_setUniformVec4: vi.fn(),
        postprocess_setBypass: vi.fn(),
        renderer_getPendingShaders: vi.fn(() => 0),
    };
}

function frame(api: PostProcessAPI, types: string[], uniforms: Record<string, Record<string, number>> = {},
    textures: Record<string, Record<string, string>> = {}, eye: number | { x: number; y: number; z: number } = 0, weight = 1): void {
    const volume = [1, { isGlobal: true, priority: 0, weight, effects: types.map((type) => ({
        type, enabled: true, uniforms: uniforms[type] ?? {}, textures: textures[type] ?? {},
    })) },
        { position: { x: 0, y: 0, z: 0 } }];
    const camera = [CAMERA, { isActive: true, clearFlags: 3, projectionType: 0 },
        { position: { x: 0, y: 0, z: 0 }, worldPosition: typeof eye === 'number' ? { x: eye, y: 0, z: 0 } : eye }];
    (postProcessVolumeSystem as unknown as { _fn: (...a: unknown[]) => void })._fn(api, [volume], [camera]);
    api._applyForCamera(CAMERA);
    api._resetAfterCamera();
}

const subPasses = () => getAllEffectDefs().flatMap((def) => [...(def.multiPass ?? []), ...(def.fallback ?? [])]);

const RESOLUTIONS = {
    froxelFogResolution: ['froxelFog'],
    aoResolution: ['ssao', 'gtao'],
    ssgiResolution: ['ssgi'],
    voxelGIResolution: ['voxelGI'],
    fogResolution: ['heightFog'],
    lensFlareResolution: ['lensFlare'],
    ssrResolution: ['ssr'],
    contactShadowResolution: ['contactShadows'],
    bloomResolution: ['bloom'],
} as const;
type ResolutionKey = keyof typeof RESOLUTIONS;
const KEYS = Object.keys(RESOLUTIONS) as ResolutionKey[];
// The effects authored at half the picture per side. Contact shadows march at full size, and their setting runs from there; bloom's pyramid is
// all of it only from Medium up, half of it at Low.
const HALF_SIZE_KEYS = KEYS.filter((key) => key !== 'contactShadowResolution' && key !== 'bloomResolution');

const keyOf = (effect: string): ResolutionKey | undefined => KEYS.find((key) => (RESOLUTIONS[key] as readonly string[]).includes(effect));
const at = (values: Partial<Record<ResolutionKey, number>>): QualityProfile => resolveQualityProfile('high', { ...values, skipEffects: [] });
const every = (value: number): Partial<Record<ResolutionKey, number>> => Object.fromEntries(KEYS.map((key) => [key, value]));

describe('the resolution of each effect that is drawn small', () => {
    it('is a setting of its own for each effect, declared once in the table and nowhere for clouds', () => {
        for (const key of KEYS) {
            const setting = QUALITY_SETTINGS.find((s) => s.key === key) as QualitySetting & { scalesEffects?: readonly string[] };
            expect(setting, key).toBeDefined();
            expect(setting.scalesEffects, key).toEqual(RESOLUTIONS[key]);
        }
        const scaled = QUALITY_SETTINGS.flatMap((s) => ('scalesEffects' in s ? [...(s.scalesEffects ?? [])] : []));
        expect(scaled).not.toContain('skyAtmosphere');
        expect(QUALITY_SETTINGS.find((s) => s.key === ('effectResolution' as never))).toBeUndefined();
    });

    it('is a quarter, a half and all of the authored size at low, medium and high', () => {
        for (const key of HALF_SIZE_KEYS) {
            expect((['low', 'medium', 'high'] as const).map((l) => defaultQualityProfile(l)[key]), key).toEqual([0.25, 0.5, 1]);
        }
    });

    it('takes a project override, held between an eighth and one, and ignores what is not a number', () => {
        for (const key of HALF_SIZE_KEYS) {
            expect(resolveQualityProfile('high', { [key]: 0.5 })[key], key).toBe(0.5);
            expect(resolveQualityProfile('high', { [key]: 0.01 })[key], key).toBe(0.125);
            expect(resolveQualityProfile('low', { [key]: 4 })[key], key).toBe(1);
            expect(resolveQualityProfile('medium', { [key]: 'half' as unknown as number })[key], key).toBe(0.5);
        }
        const config = parseQualityConfig({ mode: 'low', profiles: { low: { fogResolution: 0.5 } } });
        const profile = new QualityController(config).profile;
        expect(profile.fogResolution).toBe(0.5);
        expect(profile.aoResolution).toBe(0.25);
    });

    it('marches contact shadows from full size down to a quarter, at half size on low and medium', () => {
        expect((['low', 'medium', 'high'] as const).map((l) => defaultQualityProfile(l).contactShadowResolution)).toEqual([0.5, 0.5, 1]);
        expect(resolveQualityProfile('high', { contactShadowResolution: 0.01 }).contactShadowResolution).toBe(0.25);
        expect(resolveQualityProfile('low', { contactShadowResolution: 4 }).contactShadowResolution).toBe(1);
    });

    it('is a player preference over the level, kept through a change of level and dropped with null', () => {
        const q = new QualityController({ mode: 'high', profiles: { low: { aoResolution: 0.5 } } });
        q.setPreferences({ aoResolution: 0.25, lensFlareResolution: 0.125 });
        expect(q.profile.aoResolution).toBe(0.25);
        expect(q.profile.lensFlareResolution).toBe(0.125);
        expect(q.profile.ssgiResolution).toBe(1);
        q.setMode('low');
        expect(q.profile.aoResolution).toBe(0.25);
        q.setPreferences(null);
        expect(q.profile.aoResolution).toBe(0.5);
        expect(q.profile.lensFlareResolution).toBe(0.25);
    });
});

describe('the size a pass is drawn at', () => {
    it('multiplies a pass that can be drawn smaller by its own effect\'s setting, down to its floor and never past its authored size', () => {
        const reducible = subPasses().filter((p) => p.minScale !== undefined);
        expect(reducible.map((p) => p.name)).toEqual(expect.arrayContaining(['ssao_ao', 'gtao_ao', 'fog_volume', 'ssgi_gather', 'lensflare_flare', 'gi_gather']));
        for (const pass of reducible) {
            const scale = pass.scale ?? 1;
            const key = keyOf(effectOfPass(pass.name)!);
            expect(key, pass.name).toBeDefined();
            expect(pass.minScale!, pass.name).toBeLessThanOrEqual(scale);
            for (const value of [0.125, 0.25, 0.5, 1]) {
                const s = qualityPassScale(at({ [key!]: value }), { name: pass.name, scale, minScale: pass.minScale });
                expect(s, `${pass.name} ${value}`).toBe(Math.max(pass.minScale!, scale * value));
            }
            const others = Object.fromEntries(KEYS.filter((k) => k !== key).map((k) => [k, 0.125]));
            expect(qualityPassScale(at({ ...others, [key!]: 1 }), { name: pass.name, scale, minScale: pass.minScale }), `${pass.name} with the others down`).toBe(scale);
        }
    });

    it('has the floors measured for #232: a quarter of the screen for ambient occlusion and the voxel gather, an eighth for fog, SSGI and lens flare', () => {
        const floor = (name: string) => subPasses().find((p) => p.name === name)!.minScale;
        expect([floor('ssao_ao'), floor('gtao_ao'), floor('gi_gather')]).toEqual([0.25, 0.25, 0.25]);
        expect([floor('fog_volume'), floor('ssgi_gather'), floor('lensflare_flare')]).toEqual([0.125, 0.125, 0.125]);
    });

    it('leaves every pass without a floor at its own size, whatever the level, and every pass alone without a level', () => {
        const fixed = subPasses().filter((p) => p.minScale === undefined);
        expect(fixed.map((p) => p.name)).toEqual(expect.arrayContaining(['ssao_composite', 'bloom_composite', 'sky_clouds', 'ae_measure', 'fog_composite']));
        const smallest = at(every(0.125));
        for (const pass of fixed) expect(qualityPassScale(smallest, { name: pass.name, scale: pass.scale ?? 1 }), pass.name).toBe(pass.scale ?? 1);
        for (const pass of subPasses()) expect(qualityPassScale(null, { name: pass.name, scale: pass.scale ?? 1, minScale: pass.minScale })).toBe(pass.scale ?? 1);
    });
});

describe('a level value sent to an effect as a uniform', () => {
    it('is sent by name to every pass of the effects a setting names, and to no other', () => {
        registerEffect({
            type: 'testMarch',
            label: 'Test march',
            multiPass: [{ name: 'testmarch_a', factory: () => 1 as never }, { name: 'testmarch_b', factory: () => 1 as never }],
            uniforms: [],
        });
        const setting = {
            key: 'testMarchSteps', type: 'number', defaults: { low: 8, medium: 16, high: 32 }, min: 1, max: 32, step: 1, integer: true,
            group: 'postProcessing', preference: false, label: { en: '', zh: '' }, description: { en: '', zh: '' },
            uniform: { effects: ['testMarch'], name: 'u_levelSteps' },
        };
        const values = { testMarchSteps: 12 };
        expect(qualityEffectUniforms(values, 'testMarch')).toEqual([]);
        (QUALITY_SETTINGS as unknown as object[]).push(setting);
        try {
            expect(qualityEffectUniforms(values, 'testMarch')).toEqual([['u_levelSteps', 12]]);
            const profile = resolveQualityProfile('high', { testMarchSteps: 40.4 } as never);
            expect(qualityPassUniforms(profile, 'testmarch_b')).toEqual([['u_levelSteps', 32]]);
            expect(qualityPassUniforms(profile, 'testmarch_a')).toEqual([['u_levelSteps', 32]]);
            expect(qualityPassUniforms(profile, 'ssao_ao').some(([name]) => name === 'u_levelSteps')).toBe(false);
            expect(qualityPassUniforms(null, 'testmarch_a')).toEqual([]);
        } finally {
            (QUALITY_SETTINGS as unknown as object[]).pop();
        }
    });
});

describe('what the engine is told', () => {
    let mock: ReturnType<typeof core>;
    let api: PostProcessAPI;

    beforeEach(() => {
        mock = core();
        initPostProcessAPI(mock as unknown as ESEngineModule);
        api = new PostProcessAPI();
    });

    afterEach(() => shutdownPostProcessAPI());

    const scales = (): Record<string, number> => Object.fromEntries(mock.postprocess_setPassScale.mock.calls.map((c) => [c[0], c[1]]));

    it('draws each effect at its own setting and the full-screen passes at full size', () => {
        api.setQualityFilter(at({ aoResolution: 0.5, fogResolution: 0.25, lensFlareResolution: 1 }));
        frame(api, ['ssao', 'heightFog', 'lensFlare', 'bloom', 'fxaa'], { heightFog: { u_volumetric: 0.5 } });
        const s = scales();
        expect(s.ssao_ao).toBe(0.25);
        expect(s.ssao_blur_y).toBe(0.25);
        expect(s.fog_volume).toBe(0.125);
        expect(s.lensflare_prefilter).toBe(0.5);
        expect(s.lensflare_flare).toBe(0.5);
        expect(s.bloom_prefilter).toBe(0.5);
        expect(s.bloom_down_1).toBe(0.25);
        expect(s.bloom_down_5).toBe(0.015625);
        expect(s.ssao_composite).toBeUndefined();
        expect(s.fog_composite).toBeUndefined();
        expect(s.fxaa).toBeUndefined();
    });

    it('updates the live fragment fallback when only the effect parameter values change', () => {
        frame(api, ['sharpen'], { sharpen: { u_intensity: 0 } });
        const stack = api.volumeStacks.get(CAMERA)!;
        expect(stack.passes.map(pass => pass.name)).toEqual(['sharpen_fs']);
        const fallback = stack.passes[0]!;

        frame(api, ['sharpen'], { sharpen: { u_intensity: 1.5 } });
        expect(stack.passes[0]).toBe(fallback);
        expect(fallback.floatUniforms.get('u_intensity')).toBe(1.5);
        expect(fallback.floatUniforms.get('u_limit')).toBe(0.25);
        expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sharpen_fs', 'u_intensity', 1.5);
    });

    it('updates each voxel GI fallback pass and retains the pass-owned atlas dimensions', () => {
        const settings = (intensity: number) => ({ voxelGI: { u_intensity: intensity, u_feedbackWidth: 1 } });
        frame(api, ['voxelGI'], settings(0.25));
        const stack = api.volumeStacks.get(CAMERA)!;
        const passes = stack.passes.slice();
        expect(passes.map(pass => pass.name)).toEqual(['gi_voxels', 'gi_gather', 'gi_apply']);

        frame(api, ['voxelGI'], settings(0.75));
        for (const [index, pass] of passes.entries()) {
            expect(stack.passes[index]).toBe(pass);
            expect(pass.floatUniforms.get('u_intensity')).toBe(0.75);
        }
        expect(stack.passes[0]!.floatUniforms.get('u_feedbackWidth')).toBe(VOXEL_ATLAS.width);
    });

    it('removes the full Bloom pyramid at zero strength and restores it when strength returns', () => {
        const names = (settings: Record<string, number>) => {
            frame(api, ['fxaa', 'bloom'], { bloom: settings });
            return api.volumeStacks.get(CAMERA)!.passes.map(pass => pass.name);
        };
        const active = names({});
        expect(active).toHaveLength(13);
        expect(active[1]).toBe('bloom_prefilter');
        expect(active.at(-1)).toBe('bloom_composite');
        expect(names({ u_intensity: 0 })).toEqual(['fxaa']);
        expect(names({ u_intensity: 0.01 })).toEqual(active);
        expect(names({ u_intensity: 0 })).toEqual(['fxaa']);
    });

    it('keeps analytic fog when its volume pass is skipped and restores the pass when shafts return', () => {
        const check = (settings: Record<string, number>, passes: string[], continuation: string[]): void => {
            mock.postprocess_addPass.mockClear();
            mock.postprocess_setPassContinuesEffect.mockClear();
            frame(api, ['fxaa', 'heightFog'], { heightFog: settings });
            expect(mock.postprocess_addPass.mock.calls.map(c => c[0])).toEqual(['fxaa', ...passes]);
            expect(mock.postprocess_setPassContinuesEffect.mock.calls.map(c => c[0])).toEqual(continuation);
        };
        check({ u_volumetric: 0 }, ['fog_composite'], []);
        check({ u_volumetric: 0.5 }, ['fog_volume', 'fog_composite'], ['fog_composite']);
        check({ u_volumetric: 0.5, u_followSun: 0 }, ['fog_composite'], []);
        check({ u_volumetric: 0.5, u_startDistance: 200, u_volumeRange: 100 }, ['fog_composite'], []);
        check({ u_density: 0 }, [], []);
        check({ u_density: 0, u_volumetric: 1, u_planetRadius: 6000000 }, [], []);
        // Even a very thin medium matters on a long ray or far below the base height.
        check({ u_density: 1e-8, u_volumetric: 1 }, ['fog_volume', 'fog_composite'], ['fog_composite']);
        check({ u_volumetric: 0.5, u_maxOpacity: 0 }, [], []);
        check({ u_volumetric: 0.5, u_maxOpacity: 0.25 }, ['fog_volume', 'fog_composite'], ['fog_composite']);
        check({ u_volumetric: 0.5 }, ['fog_volume', 'fog_composite'], ['fog_composite']);
    });

    it('switches both height fog shaders when the world becomes spherical and reuses the flat pair on return', () => {
        const passesAtRadius = (radius?: number) => {
            const settings: Record<string, number> = radius === undefined
                ? { u_volumetric: 0.5 }
                : { u_volumetric: 0.5, u_planetRadius: radius };
            frame(api, ['heightFog'], { heightFog: settings });
            const passes = api.volumeStacks.get(CAMERA)!.passes;
            expect(passes.map(pass => pass.name)).toEqual(['fog_volume', 'fog_composite']);
            return passes.map(pass => pass.shader);
        };

        const flat = passesAtRadius();
        const planet = passesAtRadius(1000);
        expect(planet[0]).not.toBe(flat[0]);
        expect(planet[1]).not.toBe(flat[1]);
        expect(passesAtRadius(2000)).toEqual(planet);
        expect(passesAtRadius(0)).toEqual(flat);
    });

    it('occludes geometry before the sky and fog composite its uncovered samples', () => {
        frame(api, ['skyAtmosphere', 'gtao', 'heightFog'], { skyAtmosphere: { u_clouds: 0 } });
        const names = api.volumeStacks.get(CAMERA)!.passes.map(pass => pass.name);
        expect(names).toContain('gtao_composite');
        expect(names.slice(-3)).toEqual(['gtao_composite', 'sky_composite', 'fog_composite']);
    });

    it.each(['starfield', 'testAoSkyOverlay'])('keeps ambient occlusion out of the %s sky layers read by fog', (overlay) => {
        if (overlay !== 'starfield') defineSkyEffect({
            type: overlay, label: 'Test Sky Overlay', over: true,
            glsl: 'vec3 skyRadiance(vec3 dir, vec3 sun, vec3 sunColor, float env) { return vec3(0.1); }',
            wgsl: 'fn skyRadiance(dir : vec3f, sun : vec3f, sunColor : vec3f, env : f32) -> vec3f { return vec3f(0.1); }',
        });
        for (const order of [[overlay, 'gtao', 'heightFog'], ['gtao', overlay, 'heightFog'], ['gtao', 'heightFog', overlay]]) {
            frame(api, ['skyAtmosphere', ...order], { skyAtmosphere: { u_clouds: 0 } });
            const names = api.volumeStacks.get(CAMERA)!.passes.map(pass => pass.name);
            expect(names.slice(-4)).toEqual(['gtao_composite', 'sky_composite', overlay, 'fog_composite']);
        }
    });

    it('keeps authored occlusion order when a different effect separates the sky layers', () => {
        frame(api, ['skyAtmosphere', 'fxaa', 'starfield', 'gtao', 'heightFog'], { skyAtmosphere: { u_clouds: 0 } });
        const names = api.volumeStacks.get(CAMERA)!.passes.map(pass => pass.name);
        expect(names.filter(name => ['sky_composite', 'fxaa', 'starfield', 'fog_composite', 'gtao_composite'].includes(name)))
            .toEqual(['sky_composite', 'fxaa', 'starfield', 'fog_composite', 'gtao_composite']);
    });

    it('uses the current physical sky fog distance even if an older inspector saved one in a weighted volume', () => {
        try {
            for (const units of [1, 100, 1000]) {
                setWorldUnitsPerMeter(units);
                for (const weight of [0.25, 1]) {
                    mock.postprocess_setUniformFloat.mockClear();
                    frame(api, ['heightFog'], { heightFog: { u_volumetric: 1, u_fogSkyDistance: 100000 } }, {}, 0, weight);
                    for (const pass of ['fog_volume', 'fog_composite']) {
                        expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith(pass, 'u_skyFogDistance', 1000 * units);
                    }
                }
            }
        } finally {
            setWorldUnitsPerMeter(REFERENCE_UNITS_PER_METER);
        }
    });

    it('rejects mask history for one frame in the cloud and fog volume passes', () => {
        const uniforms = {
            skyAtmosphere: { u_clouds: 0.8, u_cloudMaskTile: 4, u_cloudShadow: 1 },
            heightFog: { u_volumetric: 1, u_cloudShade: 1 },
        };
        const check = (mask: string | undefined, reset: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere', 'heightFog'], uniforms, mask ? { skyAtmosphere: { u_cloudMask: mask } } : {});
            for (const pass of ['sky_clouds', 'fog_volume']) {
                expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith(pass, 'u_atmosphereHistoryReset', reset);
            }
        };
        check(undefined, 0);
        check('@runtime:mask#7', 1);
        check('@runtime:mask#7', 0);
        check(undefined, 1);
        check(undefined, 0);
    });

    it('restarts world-anchored sky history for a camera cut and reuses it during nearby motion', () => {
        const check = (x: number, shadow: number, reset: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere'], { skyAtmosphere: { u_clouds: 0.8, u_cloudShadow: shadow, u_unitsPerKm: 1000 } }, {}, x);
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sky_clouds', 'u_atmosphereHistoryReset', reset);
        };
        check(0, 1, 0);
        check(10, 1, 0);
        check(610, 1, 1);
        check(620, 1, 0);
        check(620, 0, 1);
        check(5000, 0, 0);
    });

    it('takes scene lighting and cloud wind from the resolved main view when a local view is listed first', () => {
        const sky = (speed: number, direction: number) => ({
            type: 'skyAtmosphere', enabled: true,
            uniforms: { u_clouds: 0.8, u_windSpeed: speed, u_windDirection: direction, u_lightScene: 1 },
        });
        const volume = (id: number, x: number, isGlobal: boolean, speed: number, direction: number) => [
            id, { isGlobal, weight: 1, priority: id, shape: 'box', size: { x: 500, y: 500, z: 500 }, effects: [sky(speed, direction)] },
            { position: { x, y: 0, z: 0 } },
        ];
        const camera = (id: number, x: number) => [
            id, { isActive: true, clearFlags: 3, projectionType: 0 }, { position: { x, y: 0, z: 0 } },
        ];
        const system = postProcessVolumeSystem as unknown as { _fn: (...args: unknown[]) => void };
        setSkyClockState(null);
        try {
            system._fn(api, [volume(1, 0, true, 0.25, 90), volume(2, 12500, false, 1, 0)],
                [camera(CAMERA + 1, 12500), camera(CAMERA, 0)], undefined,
                { position: { x: 0, y: 0, z: 0 }, perspective: true, camera: CAMERA, onScreen: true });
            expect(resolvedLightingSky(api, false)?.camera).toBe(CAMERA);
            expect(api.getStack((CAMERA + 1) as Entity)).not.toBeNull();
            advanceSkyClock(1);
            expect(skyClockState().driftX).toBeCloseTo(0.25);
            expect(skyClockState().driftZ).toBeCloseTo(0);
        } finally {
            setSkyClockState(null);
        }
    });

    it('seeks the shared cloud field from the resolved sky without Weather or TimeOfDay', () => {
        const system = weatherSystem as unknown as { _fn: (...args: unknown[]) => void };
        const tick = () => system._fn([], [], { delta: 0.25 }, api);
        const draw = (speed: number, direction: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere'], { skyAtmosphere: {
                u_clouds: 0.8, u_windSpeed: speed, u_windDirection: direction, u_cloud2Wind: 2, u_cloudChange: 0.1,
            } });
        };
        resetWeatherSystem();
        try {
            seekSceneClock(10);
            tick();
            draw(0.25, 90);
            expect(sceneClock()).toBe(10);
            expect(skyClockState().driftX).toBeCloseTo(2.5);
            expect(skyClockState().upperDriftX).toBeCloseTo(5);
            expect(skyClockState().evolve).toBeCloseTo(1);
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sky_clouds', 'u_cloudDriftX', 2.5);

            tick();
            draw(0.25, 90);
            expect(sceneClock()).toBe(10.25);
            expect(skyClockState().driftX).toBeCloseTo(2.5625);

            seekSceneClock(20);
            tick();
            draw(0.5, 0);
            expect(skyClockState().driftX).toBe(0);
            expect(skyClockState().driftZ).toBe(10);
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sky_clouds', 'u_cloudDriftZ', 10);
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sky_clouds', 'u_atmosphereHistoryReset', 1);

            tick();
            draw(0.5, 0);
            expect(skyClockState().driftZ).toBe(10.125);
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sky_clouds', 'u_atmosphereHistoryReset', 0);
        } finally {
            resetWeatherSystem();
        }
    });

    it('sums the weather wind for a cloud seek only when Weather drives wind', () => {
        const system = weatherSystem as unknown as { _fn: (...args: unknown[]) => void };
        const storm = { preset: WEATHER_STORM, target: WEATHER_NONE, progress: 0, duration: 10, sequence: '', hold: 8, drive: 0 };
        const tick = (delta: number) => system._fn([[CAMERA, storm]], [], { delta }, api);
        const draw = () => frame(api, ['skyAtmosphere'], { skyAtmosphere: { u_clouds: 0.8, u_windSpeed: 0.25, u_windDirection: 90 } });
        resetWeatherSystem();
        try {
            tick(0);
            draw();
            seekSceneClock(10);
            tick(0.25);
            draw();
            expect(skyClockState().driftX).toBeCloseTo(2.5);

            storm.drive = WeatherDrive.Wind;
            seekSceneClock(10);
            tick(0.25);
            draw();
            expect(skyClockState().driftX).toBeGreaterThan(2.5);
        } finally {
            resetWeatherSystem();
        }
    });

    it('starts authored weather and daylight at scene time zero on an initial seek', () => {
        const system = weatherSystem as unknown as { _fn: (...args: unknown[]) => void };
        const sample = (initialSeek: boolean) => {
            resetWeatherSystem();
            const weather = { preset: WEATHER_CLEAR, target: WEATHER_STORM, progress: 0, duration: 10, sequence: '', hold: 8, drive: WeatherDrive.Wind };
            const day = { hour: 6, daySeconds: 24, latitude: 40, declination: 15, north: 0, drive: TimeDrive.Sky };
            const tick = () => system._fn([[CAMERA, weather]], [[CAMERA, day]], { delta: 0.25 }, api);
            if (!initialSeek) {
                tick();
                expect(day.hour).toBe(6.25);
            }
            seekSceneClock(4);
            tick();
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere'], { skyAtmosphere: { u_clouds: 0.8, u_windSpeed: 0.25, u_windDirection: 90 } });
            expect(sceneClock()).toBe(4);
            expect(weather.progress).toBeCloseTo(0.4);
            expect(day.hour).toBe(10);
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sky_composite', 'u_sunElevation', timeOfDayAt(10).sunElevation);
            return skyClockState().driftX;
        };
        try {
            const cold = sample(true);
            expect(cold).toBeGreaterThan(1);
            expect(sample(false)).toBeCloseTo(cold);
        } finally {
            resetWeatherSystem();
        }
    });

    it('rewinds both cloud layers before the start of an edited weather run', () => {
        const system = weatherSystem as unknown as { _fn: (...args: unknown[]) => void };
        const weather = { preset: WEATHER_CLEAR, target: WEATHER_NONE, progress: 0, duration: 10, sequence: '', hold: 8, drive: WeatherDrive.Wind };
        const tick = (delta: number) => system._fn([[CAMERA, weather]], [], { delta }, api);
        const draw = () => frame(api, ['skyAtmosphere'], { skyAtmosphere: {
            u_clouds: 0.8, u_windSpeed: 0.25, u_windDirection: 90, u_cloud2Wind: 2,
        } });
        const seek = (seconds: number) => {
            seekSceneClock(seconds);
            tick(0.25);
            draw();
            expect(sceneClock()).toBe(seconds);
        };
        resetWeatherSystem();
        try {
            tick(0);
            draw();
            tick(12);
            weather.target = WEATHER_STORM;
            tick(0);
            draw();

            seek(2);
            expect(weather.progress).toBe(0);
            expect(skyClockState().driftX).toBeCloseTo(0.5);
            expect(skyClockState().upperDriftX).toBeCloseTo(1);
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sky_clouds', 'u_cloudDriftX', 0.5);

            seek(0);
            expect(skyClockState().driftX).toBe(0);
            seek(12);
            expect(skyClockState().driftX).toBeCloseTo(3);
            seek(17);
            expect(weather.progress).toBeCloseTo(0.5);
            expect(skyClockState().driftX).toBeGreaterThan(4.25);
        } finally {
            resetWeatherSystem();
        }
    });

    it('keeps a valid scene-clock seek queued when a non-finite request follows it', () => {
        const system = weatherSystem as unknown as { _fn: (...args: unknown[]) => void };
        resetWeatherSystem();
        try {
            seekSceneClock(4);
            seekSceneClock(Infinity);
            seekSceneClock(NaN);
            system._fn([], [], { delta: 0.25 }, api);
            expect(sceneClock()).toBe(4);
        } finally {
            resetWeatherSystem();
        }
    });

    it('resets the fog integral for a changed medium and keeps it when only the lighting mix changes', () => {
        const check = (density: number, start: number, inscatter: number, reset: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere', 'heightFog'], {
                skyAtmosphere: { u_clouds: 0.8 },
                heightFog: { u_volumetric: 1, u_density: density, u_startDistance: start, u_inscatter: inscatter },
            });
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('fog_volume', 'u_atmosphereHistoryReset', reset);
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('sky_clouds', 'u_atmosphereHistoryReset', 0);
        };
        check(0.004, 0, 1, 0);
        check(0.0008, 0, 1, 1);
        check(0.0008, 0, 1, 0);
        check(0.0008, 450, 1, 1);
        check(0.0008, 450, 0.5, 0);
    });

    it('fogs covered surfaces before compositing the sky and applies both volume fogs afterwards', () => {
        frame(api, ['heightFog', 'froxelFog', 'skyAtmosphere', 'distanceFog'], { skyAtmosphere: { u_clouds: 0 } });
        const names = mock.postprocess_addPass.mock.calls.map(call => call[0]);
        expect(names.slice(names.indexOf('distanceFog'))).toEqual([
            'distanceFog', 'sky_composite', 'fog_composite', 'froxel_light', 'froxel_resolve', 'froxel_sum_near', 'froxel_sum_far', 'froxel_apply',
        ]);
    });

    it('fogs a starfield together with the sky it overlays', () => {
        frame(api, ['skyAtmosphere', 'heightFog', 'starfield', 'bloom'], { skyAtmosphere: { u_clouds: 0 } });
        const names = mock.postprocess_addPass.mock.calls.map(call => call[0]);
        expect(names.slice(names.indexOf('sky_composite'), names.indexOf('bloom_prefilter'))).toEqual([
            'sky_composite', 'starfield', 'fog_composite',
        ]);
    });

    it('drops local fog history for new sample positions or phase and keeps it for integration changes', () => {
        const fog = { u_near: 100, u_far: 3000, u_anisotropy: 0.4, u_density: 0.0015, u_intensity: 1 };
        const check = (reset: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['froxelFog'], { froxelFog: fog });
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('froxel_resolve', 'u_froxelHistoryReset', reset);
        };
        check(0);
        fog.u_density = 0.002;
        fog.u_intensity = 2;
        check(0);
        fog.u_near = 250;
        check(1);
        check(0);
        fog.u_far = 4000;
        check(1);
        fog.u_anisotropy = -0.4;
        check(1);
        api.setQualityFilter(resolveQualityProfile('high', { froxelFogSlices: 32, skipEffects: [] }));
        check(1);
        check(0);
    });

    it('takes the exposure as metered until the picture has been whole for a few frames, then moves toward it for good', () => {
        let incomplete = true;
        api._pictureIncomplete = () => incomplete;
        const bias = { u_bias: 0 };
        const check = (opening: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            bias.u_bias += 0.01;
            frame(api, ['autoExposure'], { autoExposure: bias });
            expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith('ae_adapt', 'u_exposureOpening', opening);
        };
        for (let i = 0; i < 5; i++) check(1);
        incomplete = false;
        check(1);
        check(1);
        incomplete = true; // A shader asked for by what the others let be drawn.
        check(1);
        incomplete = false;
        for (let i = 0; i < 3; i++) check(1);
        check(0);
        incomplete = true; // Later on a new shader is no reason to jump: the eye is open.
        check(0);
    });

    it('shares cloud coverage cuts between the sky and the fog that receives cloud shadows', () => {
        const check = (upper: number, reset: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere', 'heightFog'], {
                skyAtmosphere: { u_clouds: 0.45, u_cloud2Coverage: upper, u_cloudShadow: 1 },
                heightFog: { u_cloudShade: 1, u_volumetric: 1 },
            });
            for (const pass of ['sky_clouds', 'fog_volume']) {
                expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith(pass, 'u_atmosphereHistoryReset', reset);
            }
        };
        check(0.75, 0);
        check(0.70, 0);
        check(0.10, 1);
        check(0.02, 0);
        check(0, 1);
    });

    it('shares overcast cuts at fixed coverage and keeps history through a gradual change', () => {
        const check = (overcast: number, reset: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere', 'heightFog'], {
                skyAtmosphere: { u_clouds: 1, u_overcast: overcast, u_cloudShadow: 1 },
                heightFog: { u_cloudShade: 1, u_volumetric: 1 },
            });
            for (const pass of ['sky_clouds', 'fog_volume']) {
                expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith(pass, 'u_atmosphereHistoryReset', reset);
            }
        };
        check(0, 0);
        check(0.05, 0);
        check(0.85, 1);
        check(0.9, 0);
    });

    it('drops cloud and shaft history for a restored sky position but keeps ordinary drift', () => {
        const check = (reset: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere', 'heightFog'], {
                skyAtmosphere: { u_clouds: 0.8, u_cloudShadow: 1, u_windSpeed: 0.3 },
                heightFog: { u_cloudShade: 1, u_volumetric: 1 },
            });
            for (const pass of ['sky_clouds', 'fog_volume']) {
                expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith(pass, 'u_atmosphereHistoryReset', reset);
            }
        };
        setSkyClockState(null);
        try {
            check(0);
            advanceSkyClock(1);
            check(0);
            setSkyClockState({ driftX: 12, upperDriftX: 16, evolve: 5 });
            check(1);
            setSkyClockState(skyClockState());
            check(0);
            seekSkyClock(40, 40);
            check(1);
            check(0);
        } finally {
            setSkyClockState(null);
        }
    });

    it('drops cloud and fog history on a planet tangent cut, including a turn near the opposite pole', () => {
        const check = (x: number, y: number, z: number, reset: number) => {
            mock.postprocess_setUniformFloat.mockClear();
            frame(api, ['skyAtmosphere', 'heightFog'], {
                skyAtmosphere: { u_clouds: 0.8, u_cloudShadow: 1, u_planetRadius: 5000, u_unitsPerKm: 1000 },
                heightFog: { u_cloudShade: 1, u_volumetric: 1 },
            }, {}, { x, y, z });
            for (const pass of ['sky_clouds', 'fog_volume']) {
                expect(mock.postprocess_setUniformFloat).toHaveBeenCalledWith(pass, 'u_atmosphereHistoryReset', reset);
            }
        };
        check(3000, 4000, 0, 0);
        check(3000, 3960, 0, 0);
        check(3000, -4000, 0, 1);
        check(10, -5000, 0, 1);
        check(0, -5000, 10, 1);
        check(0, -5000, 10, 0);
    });

    it('keeps the sky composite while rebuilding the cloud pass as visible clouds change', () => {
        const check = (settings: Record<string, number>, cloudy: boolean): void => {
            mock.postprocess_addPass.mockClear();
            mock.postprocess_setPassContinuesEffect.mockClear();
            frame(api, ['fxaa', 'skyAtmosphere'], { skyAtmosphere: settings });
            expect(mock.postprocess_addPass.mock.calls.map(c => c[0])).toEqual(
                cloudy ? ['fxaa', 'sky_clouds', 'sky_composite'] : ['fxaa', 'sky_composite'],
            );
            expect(mock.postprocess_setPassContinuesEffect.mock.calls.map(c => c[0])).toEqual(cloudy ? ['sky_composite'] : []);
        };
        check({}, true);
        check({ u_clouds: 0.01, u_cloud2Coverage: 0.01, u_overcast: 0.01 }, false);
        check({ u_clouds: 0.01, u_cloud2Coverage: 0.01, u_overcast: 0.02 }, true);
        check({ u_clouds: 0, u_cloud2Coverage: 0.02 }, true);
        check({ u_clouds: 0, u_cloud2Coverage: 0 }, false);
        check({ u_altitude: 4 }, false);
        check({ u_altitude: 4, u_cloud2Coverage: 0.5 }, true);
        check({ u_altitude: 6.6, u_cloud2Coverage: 0.5 }, false);
        check({ u_altitude: 6.59, u_cloud2Coverage: 0.5 }, true);
        check({ u_altitude: 0.52, u_airScale: 0.01 }, true);
        check({ u_altitude: 0.65, u_airScale: 0.01 }, false);
        check({ u_altitude: 0.65, u_airScale: 1 }, true);
    });

    it('tells the engine the new size on the next frame once the level changes, with the stack itself unchanged', () => {
        api.setQualityFilter(at({}));
        frame(api, ['ssao']);
        expect(scales().ssao_ao).toBe(0.5);
        mock.postprocess_setPassScale.mockClear();
        api.setQualityFilter(at({ aoResolution: 0.25 }));
        frame(api, ['ssao']);
        expect(scales().ssao_ao).toBe(Math.max(0.5 * 0.25, subPasses().find((p) => p.name === 'ssao_ao')!.minScale!));
        mock.postprocess_setPassScale.mockClear();
        api.setQualityFilter(null);
        frame(api, ['ssao']);
        expect(scales().ssao_ao).toBe(0.5);
    });

    it('sends a level value to the effect\'s passes with its uniforms, and says it again when the level changes', () => {
        const setting = {
            key: 'testAoSteps', type: 'number', defaults: { low: 4, medium: 8, high: 16 }, min: 1, max: 16, step: 1, integer: true,
            group: 'globalIllumination', preference: false, label: { en: '', zh: '' }, description: { en: '', zh: '' },
            uniform: { effects: ['ssao'], name: 'u_levelSteps' },
        };
        (QUALITY_SETTINGS as unknown as object[]).push(setting);
        try {
            const sent = () => mock.postprocess_setUniformFloat.mock.calls.filter((c) => c[1] === 'u_levelSteps').map((c) => [c[0], c[2]]);
            api.setQualityFilter(resolveQualityProfile('high', { testAoSteps: 6, skipEffects: [] } as never));
            frame(api, ['ssao', 'bloom']);
            expect(sent()).toEqual(expect.arrayContaining([['ssao_ao', 6], ['ssao_composite', 6]]));
            expect(sent().some(([pass]) => String(pass).startsWith('bloom'))).toBe(false);
            mock.postprocess_setUniformFloat.mockClear();
            api.setQualityFilter(resolveQualityProfile('high', { testAoSteps: 12, skipEffects: [] } as never));
            frame(api, ['ssao', 'bloom']);
            expect(sent()).toEqual(expect.arrayContaining([['ssao_ao', 12]]));
        } finally {
            (QUALITY_SETTINGS as unknown as object[]).pop();
        }
    });
});
