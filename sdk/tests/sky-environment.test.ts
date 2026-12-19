// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, vi } from 'vitest';
import { SkyEnvironment, skyRadianceAt, skyPanorama, skyForFrame, skyEnvironmentKey, skySunOf, skyAirOf, skyGroundOf, skyHazeOf, type SkyEnvironmentInput } from '../src/postprocess/skyEnvironment';
import { projectIrradianceSH, samplePanorama } from '../src/lightmap/environmentAtlas';
import { panoramaDirection } from '../src/lightmap/panorama';
import { evalIrradianceSH } from '../src/lightmap/sh';
import { getEffectDef } from '../src/postprocess/effects';
import { setNativeEngineApi } from '../src/ecs/bridge/engineApi';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';
import type { CppResourceManager } from '../src/wasm';

const defaults = (over: Record<string, number> = {}) => (name: string): number =>
    over[name] ?? getEffectDef('skyAtmosphere')!.uniforms.find((u) => u.name === name)?.defaultValue ?? 0;

const sunAt = (elevationDeg: number): [number, number, number] => {
    const e = elevationDeg * Math.PI / 180;
    return [0, Math.sin(e), Math.cos(e)];
};

const clear = (elevation = 35, over: Record<string, number> = {}): SkyEnvironmentInput =>
    ({ sun: sunAt(elevation), params: defaults({ u_clouds: 0, ...over }), linear: true });

const at = (input: SkyEnvironmentInput, d: [number, number, number]): number[] => {
    const n = Math.hypot(...d);
    const out = new Float64Array(3);
    skyRadianceAt(d.map((v) => v / n), input, out);
    return [...out];
};

describe('sky environment', () => {
    it('uploads and releases live sky lighting through the native host without a wasm module', () => {
        const heap = new ArrayBuffer(256);
        const floats = new Float32Array(heap);
        const free = vi.fn();
        const createEnvironment = vi.fn((ptr: number) => {
            expect(floats[ptr / 4]).toBeGreaterThan(0);
            return 5;
        });
        const releaseEnvironment = vi.fn();
        const setSky = vi.fn();
        const createTextureFromBytes = vi.fn(() => 9);
        const releaseTexture = vi.fn();
        setNativeEngineApi({
            HEAPU8: new Uint8Array(heap), HEAPF32: floats, _malloc: () => 16, _free: free,
            environment_create: createEnvironment, environment_release: releaseEnvironment, renderer_setSkyEnvironment: setSky,
        });
        initResourceManager({ createTextureFromBytes, releaseTexture } as unknown as CppResourceManager);
        try {
            const sky = new SkyEnvironment(() => ({ faceSize: 16, cloudSteps: 4, interval: 1 }));
            sky.update(null, clear(), 0);
            expect(createTextureFromBytes).toHaveBeenCalledOnce();
            expect(createEnvironment).toHaveBeenCalledWith(16, 9, 16, expect.any(Number), expect.any(Number), 1);
            expect(free).toHaveBeenCalledWith(16);
            expect(setSky).toHaveBeenCalledWith(5);
            expect(sky.environment).toBe(5);

            // A 21 m climb spans 21 atmospheric kilometres on this small planet.
            const thin = (u_altitude: number) => clear(25, { u_skyGroundKm: 6.36, u_airScale: 0.001, u_altitude });
            sky.update(null, thin(0.001), 1);
            const low = sky.panorama;
            sky.update(null, thin(0.022), 1.5);
            expect(sky.panorama).toBe(low);
            sky.update(null, thin(0.022), 2);
            expect(sky.panorama).not.toBe(low);
            expect(sky.panorama?.rgb).toEqual(skyPanorama(thin(0.022), 32).rgb);

            sky.release(null);
            expect(setSky).toHaveBeenLastCalledWith(0);
            expect(releaseEnvironment).toHaveBeenCalledWith(5);
            expect(releaseTexture).toHaveBeenCalledWith(9);
            expect(sky.environment).toBe(0);
        } finally {
            shutdownResourceManager();
            setNativeEngineApi(null);
        }
    });

    it('takes the colour of its air: the Earth by default, a red sky with a bluer low sun for air that scatters red', () => {
        const effect = (uniforms: [string, number][], colors: [string, { r: number; g: number; b: number; a: number }][]) =>
            ({ enabled: true, uniforms: new Map(uniforms), textures: new Map(), colors: new Map(colors) });
        const earth = skyAirOf(effect([], []));
        expect(earth.map((b) => +b.toFixed(5))).toEqual([0.0058, 0.0135, 0.0331]);
        expect(at({ ...clear(), air: earth }, [0, 1, 0])).toEqual(at(clear(), [0, 1, 0]));

        const air = skyAirOf(effect([], [['u_airColor', { r: 1, g: 0.4, b: 0.15, a: 1 }]]));
        const zenith = at({ ...clear(), air }, [0, 1, 0]);
        expect(zenith[0]).toBeGreaterThan(zenith[2]!);
        // The air takes red out of a low sun's light on its long way through, so the sky toward it is bluer than overhead.
        const toward = at({ ...clear(3), air }, [0, 0.05, 1]);
        expect(toward[2]! / toward[0]!).toBeGreaterThan(zenith[2]! / zenith[0]!);
        expect(skyEnvironmentKey({ ...clear(), air })).not.toBe(skyEnvironmentKey(clear()));
        // The panorama the scene is lit by is worked out in the same air, and the air is put back after.
        const panorama = skyPanorama({ ...clear(), air }, 32);
        const up = new Float32Array(3);
        samplePanorama(panorama, 0, 1, 0, up);
        expect(up[0]).toBeGreaterThan(up[2]!);
        expect(at(clear(), [0, 1, 0])).toEqual(at({ ...clear(), air: earth }, [0, 1, 0]));

        const thin = skyAirOf(effect([['u_airDensity', 0.25]], []));
        expect(at({ ...clear(), air: thin }, [0, 1, 0])[2]).toBeLessThan(at(clear(), [0, 1, 0])[2]!);
    });

    it('takes the colour of its haze round the sun, where a green air leaves the sky its own opposite, and hardly across from it', () => {
        const colour = (entries: [string, { r: number; g: number; b: number; a: number }][]) =>
            ({ enabled: true, uniforms: new Map<string, number>(), textures: new Map<string, string>(), colors: new Map(entries) });
        expect(skyHazeOf(colour([]))).toEqual([1, 1, 1]);
        const air = skyAirOf(colour([['u_airColor', { r: 0.35, g: 1, b: 0.75, a: 1 }]]));
        const haze = skyHazeOf(colour([['u_hazeColor', { r: 1, g: 0.87, b: 0.34, a: 1 }]]));
        const green = { ...clear(22), air }, gold = { ...green, haze };
        expect(at({ ...green, haze: [1, 1, 1] }, [0, 0.4, 1])).toEqual(at(green, [0, 0.4, 1]));
        const toward: [number, number, number] = [0, 0.4, 1], across: [number, number, number] = [0, 0.4, -1];
        const warmth = (sky: typeof green, dir: [number, number, number]) => { const c = at(sky, dir); return c[0]! / c[2]!; };
        expect(warmth(gold, toward) / warmth(green, toward)).toBeGreaterThan(1.4);
        expect(warmth(gold, across) / warmth(green, across)).toBeLessThan(1.1);
        expect(skyEnvironmentKey(gold)).not.toBe(skyEnvironmentKey(green));
        // Put back after, as the air is.
        expect(at(clear(), [0, 1, 0])).toEqual(at({ ...clear(), haze: [1, 1, 1] }, [0, 1, 0]));
    });

    it('lights what faces down in the colour of the ground, and leaves the sky above as it was', () => {
        const effect = (entries: [string, { r: number; g: number; b: number; a: number }][]) =>
            ({ enabled: true, uniforms: new Map<string, number>(), textures: new Map<string, string>(), colors: new Map(entries) });
        expect(skyGroundOf(effect([]))).toEqual([1, 1, 1]);
        const ground = skyGroundOf(effect([['u_groundColor', { r: 1, g: 0.66, b: 0.5, a: 1 }]]));
        const toward = (panorama: ReturnType<typeof skyPanorama>, y: number) => { const c = new Float32Array(3); samplePanorama(panorama, 0.1, y, 0.1, c); return c; };
        const grey = skyPanorama(clear(), 32), coloured = skyPanorama({ ...clear(), ground }, 32);
        const below = toward(grey, -1), tinted = toward(coloured, -1);
        expect(below[0]).toBeGreaterThan(0);
        for (const [c, k] of ground.entries()) expect(tinted[c]! / below[c]!).toBeCloseTo(k, 4);
        expect([...toward(coloured, 1)]).toEqual([...toward(grey, 1)]);
        expect([...skyPanorama({ ...clear(), ground: [1, 1, 1] }, 32).rgb]).toEqual([...grey.rgb]);
        expect(skyEnvironmentKey({ ...clear(), ground })).not.toBe(skyEnvironmentKey(clear()));
    });

    it('is a blue sky by day, bluer overhead than at the horizon', () => {
        const zenith = at(clear(), [0, 1, 0]);
        const horizon = at(clear(), [-1, 0.05, 0]);
        expect(zenith[2]).toBeGreaterThan(zenith[0]!);
        expect(zenith[2]! / zenith[0]!).toBeGreaterThan(horizon[2]! / horizon[0]!);
    });

    it('keeps direct twilight in the upper clouds after the lower deck has entered shadow', () => {
        const base = { u_altitude: 0, u_intensity: 0, u_cloudBrightness: 1, u_cloudSilver: 0, u_haze: 0.6 };
        const dir: [number, number, number] = [0, 1, 1];
        const low = at(clear(-1.8, { ...base, u_clouds: 1, u_cloudBase: 0.25, u_cloudThickness: 0.65 }), dir);
        const upper = { ...base, u_cloud2Coverage: 1, u_cloud2Base: 10, u_cloud2Thickness: 2, u_cloud2Scale: 0.05 };
        const high = at(clear(-1.8, upper), dir);
        const ambient = at(clear(-1.8, { ...upper, u_cloudBrightness: 0 }), dir);
        expect(low[0]).toBeLessThan(0.01);
        expect(high[0]).toBeGreaterThan(ambient[0]! + 0.01);
        expect(high[0]! - ambient[0]!).toBeGreaterThan((high[2]! - ambient[2]!) * 2);
    });

    it('bakes descending sky rays above the horizon at altitude', () => {
        const sky = clear(12, { u_altitude: 20, u_haze: 0.8 });
        const horizontal = at(sky, [0, 0, 1]);
        const descending = at(sky, [0, -0.065, 1]);
        // The -3.7 degree ray misses the ground and crosses much denser air
        // than the horizontal ray at the same altitude.
        expect(descending[0]!).toBeGreaterThan(horizontal[0]! * 2);

        const panorama = skyPanorama(sky);
        const x = panorama.width / 2, y = panorama.height / 2;
        const dir = panoramaDirection((x + 0.5) / panorama.width, (y + 0.5) / panorama.height);
        expect(dir[1]).toBeLessThan(0);
        const expected = at(sky, dir);
        const offset = (y * panorama.width + x) * 3;
        expected.forEach((channel, i) => expect(panorama.rgb[offset + i]).toBeCloseTo(channel, 5));
    });

    it('keeps vacuum dark and integrates the sunlit air along the orbital limb', () => {
        const sky = clear(24, { u_altitude: 5000, u_intensity: 0.8 });
        expect(at(sky, sunAt(-54))).toEqual([0, 0, 0]);
        const limb = at(sky, sunAt(-55.78));
        const ground = at(sky, sunAt(-57));
        // Space, the limb, and the ray that stops on the near surface are distinct.
        expect(limb[2]).toBeGreaterThan(0.28);
        expect(limb[2]).toBeLessThan(0.38);
        expect(ground[2]).toBeGreaterThan(limb[2]!);
        expect(ground[2]).toBeLessThan(0.58);
    });

    it('keeps the ground-facing sky continuous when the camera exits the atmosphere', () => {
        const ray = sunAt(-12);
        const inside = at(clear(24, { u_altitude: 59.9 }), ray);
        const outside = at(clear(24, { u_altitude: 60.1 }), ray);
        inside.forEach((channel, i) => expect(Math.abs(channel - outside[i]!)).toBeLessThan(0.005));
    });

    it.each([16, 32])('keeps the orbital limb in environment column %i when the texel centre misses it', x => {
        const sky = clear(24, { u_altitude: 5000, u_groundAlbedo: 0 });
        const panorama = skyPanorama(sky, 64);
        const litGround = skyPanorama(clear(24, { u_altitude: 5000, u_groundAlbedo: 0.3 }), 64);
        const u = (x + 0.5) / panorama.width;
        const vacuum = (24 * panorama.width + x) * 3;
        expect(litGround.rgb.slice(vacuum, vacuum + 3)).toEqual(panorama.rgb.slice(vacuum, vacuum + 3));
        for (const y of [25, 26, 27, 29]) {
            const reference = [0, 0, 0];
            let total = 0;
            for (let i = 0; i < 96; i++) {
                const v = (y + (i + 0.5) / 96) / panorama.height;
                const weight = Math.sin(Math.PI * v);
                const radiance = at(sky, panoramaDirection(u, v));
                for (let c = 0; c < 3; c++) reference[c]! += radiance[c]! * weight;
                total += weight;
            }
            const start = (y * panorama.width + x) * 3;
            reference.forEach((channel, c) => {
                expect(Math.abs(panorama.rgb[start + c]! - channel / total)).toBeLessThan(0.022);
            });
            if (y === 29) expect(litGround.rgb[start]).toBeGreaterThan(panorama.rgb[start]!);
        }
    });

    it('bakes the upper cloud shadow into the lower clouds', () => {
        const lower = {
            u_altitude: 0, u_intensity: 0, u_cloudBrightness: 1, u_cloudSilver: 0, u_haze: 0.6,
            u_clouds: 1, u_cloudBase: 1.5, u_cloudThickness: 2.5,
        };
        const upper = { u_cloud2Coverage: 1, u_cloud2Base: 6, u_cloud2Thickness: 8, u_cloud2Scale: 0.05 };
        const view: [number, number, number] = [0, 1, 1];
        const sunlit = at(clear(25, lower), view);
        const shaded = at(clear(25, { ...lower, ...upper }), view);
        expect(sunlit[0]).toBeGreaterThan(0.05);
        expect(shaded[0]).toBeLessThan(0.005);
    });

    it('is brighter toward the sun, and redder there when the sun is low', () => {
        const low = clear(4);
        const toward = at(low, [0, 0.1, 1]);
        const away = at(low, [0, 0.1, -1]);
        expect(toward[0]!).toBeGreaterThan(away[0]! * 1.5);
        expect(toward[0]! / toward[2]!).toBeGreaterThan(away[0]! / away[2]!);
    });

    it('accounts for denser air in low sunlight when baking the sky environment', () => {
        const elevation = 6 * Math.PI / 180;
        const azimuth = 20 * Math.PI / 180;
        const direction: [number, number, number] = [
            Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth),
        ];
        const rgb = at(clear(4, { u_altitude: 0.1, u_haze: 2, u_intensity: 0.5 }), direction);
        // Independent high-sample integration from tools/oracle/sky.mjs, ahead of exposure and without the sun disc.
        const reference = [0.63713, 0.34902, 0.14337];
        reference.forEach((expected, channel) => {
            expect(Math.abs(rgb[channel]! / expected - 1)).toBeLessThan(0.18);
        });
    });

    it('keeps the baked low sun glow within the dense-haze reference', () => {
        const radiance = at(clear(2, { u_altitude: 0.1, u_haze: 8, u_intensity: 1.05 }), sunAt(2));
        // High-sample scattering reference with twilight airglow, before output encoding.
        const reference = [0.36957, 0.09971, 0.00975];
        reference.forEach((expected, channel) => {
            expect(Math.abs(radiance[channel]! / expected - 1)).toBeLessThan(0.14);
        });
    });

    it('blocks direct sunlight once the cloud deck is in shadow, and keeps red light at sunset', () => {
        const clouds = { u_clouds: 1, u_cloudBase: 0.2, u_cloudThickness: 1, u_haze: 0, u_altitude: 0 };
        const towardClouds: [number, number, number] = [0, 0.2, 1];
        const radiance = (elevation: number, brightness: number) =>
            at(clear(elevation, { ...clouds, u_cloudBrightness: brightness }), towardClouds);
        expect(radiance(-1.5, 1)).toEqual(radiance(-1.5, 0));
        expect(radiance(-0.5, 1)[0]).toBeGreaterThan(radiance(-0.5, 0)[0]!);
        expect(radiance(0.5, 1)[0]).toBeGreaterThan(radiance(0.5, 0)[0]!);
    });

    it('diffuses the forward haze peak under an overcast deck and keeps it above the deck', () => {
        const ray = sunAt(8);
        const peak = (altitude: number, overcast: number, base: number) =>
            at(clear(8, { u_altitude: altitude, u_cloudBase: base, u_cloudThickness: 1,
                u_cloudBrightness: 0, u_cloud2Coverage: 0, u_overcast: overcast,
                u_haze: 3 / (1 + 2 * overcast), u_intensity: 0.6 }), ray)[0]!;
        // With equal extinction, even opaque clouds retain 70% of the dome as ambient.
        // The forward lobe itself must lose directionality below the deck.
        expect(peak(0.1, 1, 1.5)).toBeLessThan(peak(0.1, 0, 1.5) * 0.3);
        const below = peak(1.5, 1, 2), inside = peak(1.5, 1, 1), above = peak(1.5, 1, 0.3);
        expect(below).toBeLessThan(above * 0.4);
        expect(inside).toBeGreaterThan(below);
        expect(inside).toBeLessThan(above);
        expect(above).toBeGreaterThan(peak(1.5, 0, 0.3) * 0.7);
        expect(peak(1.5, 1, 0.5)).toBeCloseTo(above, 6);
    });

    it('greys and dims under an overcast', () => {
        const sky = at(clear(35), [0, 1, 0]);
        const grey = at(clear(35, { u_overcast: 1 }), [0, 1, 0]);
        const spread = (c: number[]): number => (Math.max(...c) - Math.min(...c)) / Math.max(...c);
        expect(spread(grey)).toBeLessThan(spread(sky));
    });

    it('does not draw the sun disc: the direct light is the directional light\'s', () => {
        const input = clear(35);
        const disc = at(input, input.sun);
        const beside = at(input, [0, Math.sin(37 * Math.PI / 180), Math.cos(37 * Math.PI / 180)]);
        expect(disc[1]!).toBeLessThan(beside[1]! * 1.5);
    });

    it('lights what faces up in the sky\'s colour, and what faces down by the sunlit ground', () => {
        const at = (albedo: number, elevation = 35) => {
            const sh = projectIrradianceSH(skyPanorama(clear(elevation, { u_groundAlbedo: albedo })));
            return { up: evalIrradianceSH(sh, 0, 1, 0), down: evalIrradianceSH(sh, 0, -1, 0) };
        };
        const black = at(0), grey = at(0.2), light = at(0.4);
        expect(black.up[2]!).toBeGreaterThan(black.up[0]!);
        // A black ground sends nothing back: what faces down sees only the haze at the horizon's edge.
        expect(black.down[1]!).toBeLessThan(black.up[1]! * 0.25);
        // The bounce is the albedo's share of what reaches the ground, so it grows with it, about in step.
        const bounce = (r: { down: number[] }) => r.down[1]! - black.down[1]!;
        expect(bounce(grey)).toBeGreaterThan(0.05);
        expect(bounce(light) / bounce(grey)).toBeCloseTo(2, 0);
        // And with the sun: ground under a high sun is brighter than under a low one.
        expect(bounce(at(0.2, 60))).toBeGreaterThan(bounce(at(0.2, 12)) * 2);
        // What faces up does not depend on the ground.
        expect(Math.abs(light.up[1]! - black.up[1]!)).toBeLessThan(black.up[1]! * 0.1);
    });

    it('lights the scene with clouds over it as well', () => {
        const cloudy = projectIrradianceSH(skyPanorama({ ...clear(35), params: defaults({ u_clouds: 0.8 }) }));
        const up = evalIrradianceSH(cloudy, 0, 1, 0);
        expect(up.every((v) => Number.isFinite(v) && v > 0)).toBe(true);
    });

    it('bakes flat-world clouds at the camera’s world position when they cast shadows', () => {
        const settings = { u_clouds: 0.85, u_cloud2Coverage: 0.9, u_unitsPerKm: 1000 };
        const eye = { x: 2000, y: 75, z: -3000 };
        const anchored = { ...clear(18, { ...settings, u_cloudShadow: 1 }), eye };
        const unanchored = clear(18, { ...settings, u_cloudShadow: 0 });
        const shifted = clear(18, {
            ...settings, u_cloudShadow: 0, u_cloudDriftX: 2, u_cloudDriftZ: -3, u_cloud2DriftX: 2, u_cloud2DriftZ: -3,
        });
        const panorama = skyPanorama(anchored, 16).rgb;
        expect(panorama).toEqual(skyPanorama(shifted, 16).rgb);
        expect(panorama).not.toEqual(skyPanorama(unanchored, 16).rgb);
        expect(skyEnvironmentKey(anchored)).not.toEqual(skyEnvironmentKey({ ...anchored, eye: { ...eye, x: 0 } }));
        expect(skyEnvironmentKey(unanchored)).toEqual(skyEnvironmentKey({ ...unanchored, eye }));
    });

    it('invalidates a cloudy environment when only the upper layer drifts', () => {
        const settings = { u_cloud2Coverage: 0.9 };
        const still = clear(18, settings);
        const moved = clear(18, { ...settings, u_cloud2DriftX: 2 });
        expect(skyPanorama(moved, 16).rgb).not.toEqual(skyPanorama(still, 16).rgb);
        expect(skyEnvironmentKey(moved)).not.toEqual(skyEnvironmentKey(still));
        expect(skyEnvironmentKey(clear(18, { u_cloud2DriftX: 2 }))).toEqual(skyEnvironmentKey(clear(18)));
    });

    it('keeps the same sky environment while clouds below the eye move', () => {
        const layers = { u_clouds: 0.85, u_cloudBase: 1, u_cloudThickness: 2,
            u_cloud2Coverage: 0.9, u_cloud2Base: 6, u_cloud2Thickness: 1 };
        const settings = { ...layers, u_altitude: 9 };
        const above = clear(30, settings);
        const moved = clear(30, { ...settings, u_cloudDriftX: 2, u_cloud2DriftX: 3, u_cloudEvolve: 0.75 });
        expect(skyPanorama(moved, 16).rgb).toEqual(skyPanorama(above, 16).rgb);
        expect(skyEnvironmentKey(moved)).toBe(skyEnvironmentKey(above));

        const between = { ...layers, u_altitude: 4 };
        const still = clear(30, between);
        const lowerMoved = clear(30, { ...between, u_cloudDriftX: 2 });
        expect(skyPanorama(lowerMoved, 16).rgb).toEqual(skyPanorama(still, 16).rgb);
        expect(skyEnvironmentKey(lowerMoved)).toBe(skyEnvironmentKey(still));
        expect(skyEnvironmentKey(clear(30, { ...between, u_cloud2DriftX: 2 }))).not.toBe(skyEnvironmentKey(still));
    });

    it.each<Record<string, number>>([
        { u_clouds: 0.9, u_cloudBase: 1, u_cloudThickness: 2 },
        { u_cloud2Coverage: 0.9, u_cloud2Base: 1, u_cloud2Thickness: 2 },
    ])('invalidates when a cloud deck crosses the eye within one altitude bucket', slab => {
        const belowTop = clear(30, { ...slab, u_altitude: 2.99 });
        const aboveTop = clear(30, { ...slab, u_altitude: 3.01 });
        expect(skyEnvironmentKey(belowTop)).not.toBe(skyEnvironmentKey(aboveTop));
    });

    it('rotates sky irradiance and reflections with the local horizon at the south pole', () => {
        const levelSky = clear(45, { u_groundAlbedo: 0 });
        const south: SkyEnvironmentInput = {
            ...levelSky, sun: [0, -levelSky.sun[1], -levelSky.sun[2]],
            params: defaults({ u_clouds: 0, u_groundAlbedo: 0, u_planetRadius: 1000, u_planetY: 1200 }),
            eye: { x: 0, y: 100, z: 0 },
        };
        const northMap = skyPanorama(levelSky);
        const southMap = skyPanorama(south);
        const northLight = evalIrradianceSH(projectIrradianceSH(northMap), 0, 1, 0);
        const southLight = evalIrradianceSH(projectIrradianceSH(southMap), 0, -1, 0);
        for (let channel = 0; channel < 3; channel++) expect(southLight[channel]).toBeCloseTo(northLight[channel]!, 4);

        const northReflection = new Float32Array(3), southReflection = new Float32Array(3);
        samplePanorama(northMap, 0, Math.SQRT1_2, Math.SQRT1_2, northReflection);
        samplePanorama(southMap, 0, -Math.SQRT1_2, -Math.SQRT1_2, southReflection);
        expect(southReflection).toEqual(northReflection);
        expect(skyEnvironmentKey(south)).not.toEqual(skyEnvironmentKey({ ...south, eye: { x: 0, y: 2300, z: 0 } }));
    });

    it('includes only cloud slabs above the eye in upward sky radiance', () => {
        const settings = { u_cloudBase: 1.5, u_cloudThickness: 2.5, u_cloud2Base: 7, u_cloud2Thickness: 1 };
        const directions: [number, number, number][] = [[0, 1, 0], [1, 0.25, 0.5], [-1, 0.08, 0.2]];
        const high = { ...settings, u_altitude: 9 };
        const scene = clear(15, { ...high, u_clouds: 1, u_cloud2Coverage: 1 });
        const params = vi.fn(scene.params);
        for (const direction of directions) {
            expect(at({ ...scene, params }, direction))
                .toEqual(at(clear(15, high), direction));
            const between = { ...settings, u_altitude: 5, u_cloud2Coverage: 1 };
            expect(at(clear(15, { ...between, u_clouds: 1 }), direction))
                .toEqual(at(clear(15, between), direction));
        }
        expect(params).not.toHaveBeenCalledWith('u_cloudScale');
        expect(params).not.toHaveBeenCalledWith('u_cloud2Scale');
    });

    it('tells the environment how much of the ground’s bounce a face turned from the sun loses, and only when asked', () => {
        // A backlit rock was lit as much by the sunlit ground below as by the sky: its shaded faces read alike.
        const heap = new ArrayBuffer(256);
        const shade = vi.fn();
        setNativeEngineApi({
            HEAPU8: new Uint8Array(heap), HEAPF32: new Float32Array(heap), _malloc: () => 16, _free: () => {},
            environment_create: () => 5, environment_release: () => {}, renderer_setSkyEnvironment: () => {}, environment_setGroundShade: shade,
        });
        initResourceManager({ createTextureFromBytes: () => 9, releaseTexture: () => {} } as unknown as CppResourceManager);
        try {
            const sky = new SkyEnvironment(() => ({ faceSize: 16, cloudSteps: 4, interval: 0 }));
            sky.update(null, clear(), 0);
            expect(shade).not.toHaveBeenCalled();
            const shaded = clear(35, { u_groundShade: 0.7 });
            expect(skyEnvironmentKey(shaded)).not.toBe(skyEnvironmentKey(clear()));
            sky.update(null, shaded, 1);
            expect(shade).toHaveBeenCalledWith(5, 0.7);
            sky.release(null);
        } finally {
            shutdownResourceManager();
            setNativeEngineApi(null);
        }
    });

    it('tells the environment which way is up on a planet away from its pole, where the ground is not level', () => {
        const heap = new ArrayBuffer(256);
        const up = vi.fn();
        setNativeEngineApi({
            HEAPU8: new Uint8Array(heap), HEAPF32: new Float32Array(heap), _malloc: () => 16, _free: () => {},
            environment_create: () => 5, environment_release: () => {}, renderer_setSkyEnvironment: () => {},
            environment_setGroundShade: () => {}, environment_setGroundUp: up,
        });
        initResourceManager({ createTextureFromBytes: () => 9, releaseTexture: () => {} } as unknown as CppResourceManager);
        try {
            const sky = new SkyEnvironment(() => ({ faceSize: 16, cloudSteps: 4, interval: 0 }));
            const planet = { u_groundShade: 0.4, u_planetRadius: 1000, u_planetX: 0, u_planetY: -1000, u_planetZ: 0 };
            // On the equator, a quarter of the way round from the pole the world's +Y stands over.
            sky.update(null, { ...clear(35, planet), eye: { x: 1000, y: -1000, z: 0 } }, 0);
            expect(up).toHaveBeenCalledTimes(1);
            const [handle, x, y, z] = up.mock.calls[0]!;
            expect(handle).toBe(5);
            expect([x, y, z].map((v: number) => Math.round(v * 1e6) / 1e6)).toEqual([1, 0, 0]);
            sky.release(null);
            up.mockClear();
            const level = new SkyEnvironment(() => ({ faceSize: 16, cloudSteps: 4, interval: 0 }));
            level.update(null, clear(35, { u_groundShade: 0.4 }), 0);
            expect(up).not.toHaveBeenCalled();
            level.release(null);
        } finally {
            shutdownResourceManager();
            setNativeEngineApi(null);
        }
    });

    it('keeps its key while nothing visible changes, and changes it when the sun moves', () => {
        const a = clear(35);
        expect(skyEnvironmentKey(a)).toBe(skyEnvironmentKey({ ...a, sun: sunAt(35.01) }));
        expect(skyEnvironmentKey(a)).not.toBe(skyEnvironmentKey({ ...a, sun: sunAt(40) }));
        expect(skyEnvironmentKey(a)).toBe(skyEnvironmentKey({ ...a, params: defaults({ u_clouds: 0, u_cloudDriftX: 0.1 }) }));
    });

    it('follows the directional light when told to, else its own azimuth and elevation', () => {
        const light: [number, number, number] = [1, 0, 0];
        expect(skySunOf(defaults({ u_followSun: 1 }), light)).toEqual(light);
        const own = skySunOf(defaults({ u_followSun: 0, u_sunAzimuth: 0, u_sunElevation: 90 }), light);
        expect(own[1]).toBeCloseTo(1);
        expect(skySunOf(defaults({ u_followSun: 1, u_sunAzimuth: 0, u_sunElevation: 90 }), null)[1]).toBeCloseTo(1);
    });

    it('is the same light in a gamma project, and lights a gamma frame by the codes of it', () => {
        const linear = clear(), gamma = { ...clear(), linear: false };
        // The night glow's constants are authored sRGB: decoded in both, or a gamma night would be several times a linear one.
        const night = (input: SkyEnvironmentInput) => at({ ...input, sun: sunAt(-30) }, [0, 1, 0]);
        expect(night(gamma)).toEqual(night(linear));
        expect(at(gamma, [0, 1, 0])).toEqual(at(linear, [0, 1, 0]));

        const light = skyPanorama(linear);
        expect(skyForFrame(light, true)).toBe(light);
        const codes = skyForFrame(light, false);
        const encode = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
        for (const i of [0, 301, 3000, light.rgb.length - 1]) expect(codes.rgb[i]).toBeCloseTo(encode(light.rgb[i]!), 5);
        expect(codes.rgb[301]).toBeGreaterThan(light.rgb[301]!);
    });
});

describe('air scale', () => {
    it('ignores cloud drift beyond the atmosphere but tracks it through the orbital fade', () => {
        const key = (u_altitude: number, u_cloudDriftX: number) => skyEnvironmentKey(clear(30, {
            u_airScale: 0.01, u_skyGroundKm: 63.6, u_clouds: 0.8, u_altitude, u_cloudDriftX,
        }));
        expect(key(0.52, 0)).not.toBe(key(0.52, 2));
        expect(key(0.65, 0)).toBe(key(0.65, 2));
        expect(key(0.52, 0)).toBe(key(0.52001, 0));
    });

    it('measures twilight at the same optical height without scaling the cloud column', () => {
        const layer = { u_altitude: 0, u_intensity: 0, u_cloudBrightness: 1, u_cloudSilver: 0, u_haze: 0.6,
            u_cloud2Coverage: 1, u_cloud2Thickness: 2, u_cloud2Scale: 0.05 };
        const earth = clear(-1.8, { ...layer, u_cloud2Base: 10 });
        // Both slabs are 2 km thick and centred 11 atmospheric km above the ground.
        // Align the noise coordinates after lowering the layer by 8.25 km along the 45-degree view.
        const small = clear(-1.8, { ...layer, u_cloud2Base: 1.75, u_skyGroundKm: 1590, u_airScale: 0.25,
            u_cloud2DriftZ: 8.25, u_cloudEvolve: 3 * 8.25 / 1.7 });
        const a = at(earth, [0, 1, 1]), b = at(small, [0, 1, 1]);
        expect(a[0]).toBeGreaterThan(0.01);
        for (let i = 0; i < 3; i++) expect(b[i]).toBeCloseTo(a[i]!, 5);
    });

    it('uses physical kilometres to decide whether the camera is under the cloud deck', () => {
        const small = { u_airScale: 0.25, u_skyGroundKm: 1590, u_altitude: 1, u_intensity: 0,
            u_cloud2Base: 1.75, u_cloud2Thickness: 2, u_cloud2Scale: 0.05, u_cloud2Coverage: 1 };
        const lit = clear(45, small);
        const dark = clear(45, { ...small, u_cloudBrightness: 0 });
        expect(at(lit, [0, 1, 0])[0]).toBeGreaterThan(at(dark, [0, 1, 0])[0]! + 0.01);
        expect(skyPanorama(lit, 16).rgb).not.toEqual(skyPanorama(dark, 16).rgb);
    });

    it('fades the cloud contribution once in both a sky ray and its panorama texel', () => {
        const sky = clear(45, { u_airScale: 0.1, u_skyGroundKm: 636, u_altitude: 5.2, u_intensity: 0,
            u_cloud2Base: 10, u_cloud2Thickness: 2, u_cloud2Scale: 0.05, u_cloud2Coverage: 1 });
        const panorama = skyPanorama(sky, 16);
        const dir = panoramaDirection(0.5 / panorama.width, 0.5 / panorama.height);
        const light = at(sky, dir);
        expect(light[0]).toBeGreaterThan(0.01);
        for (let i = 0; i < 3; i++) expect(panorama.rgb[i]).toBeCloseTo(light[i]!, 5);
    });

    it('draws the same sky from the ground of a small planet with thin air as from the Earth, and a thin shell from over it', () => {
        const dirs: [number, number, number][] = [[0, 1, 0], [0.3, 0.2, 0.9], [0, 0.02, 1], [0.5, -0.1, 0.8]];
        const earth = clear(25, { u_altitude: 0.5 });
        const small = clear(25, { u_altitude: 0.005, u_skyGroundKm: 63.6, u_airScale: 0.01 });
        for (const d of dirs) {
            const a = at(earth, d), b = at(small, d);
            for (let i = 0; i < 3; i++) expect(b[i]).toBeCloseTo(a[i]!, 6);
        }
        // Six hundred metres over that planet is past its air: the zenith is dark where the Earth's at the same height is blue.
        const over = at(clear(25, { u_altitude: 0.6, u_skyGroundKm: 63.6, u_airScale: 0.01 }), [0, 1, 0]);
        expect(over[2]!).toBeLessThan(at(clear(25, { u_altitude: 0.6 }), [0, 1, 0])[2]! * 0.05);
        expect(skyEnvironmentKey(small)).not.toBe(skyEnvironmentKey(clear(25, { u_altitude: 0.005, u_skyGroundKm: 63.6 })));
    });
});
