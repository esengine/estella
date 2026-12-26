// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { buildRainDrops, drawsPrecipitation, rainDropsSystem, rainFall, snowFall, splashFall, RainCover, RAIN_DROPS_SHADER } from '../src/postprocess/rainDrops';
import * as volumes from '../src/postprocess/volumeSystem';
import { Assets } from '../src/asset/AssetPlugin';
import { EditorView } from '../src/camera/EditorView';
import { MeshChannel } from '../src/asset/meshFormat';
import { Material } from '../src/render/material';
import { engineApi, setNativeEngineApi } from '../src/ecs/bridge/engineApi';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';

const effect = (values: Record<string, number>) => ({ uniforms: new Map(Object.entries(values)) });

describe('the 3D rain system', () => {
    it('gives back the shader and the materials it made, for an engine that outlives its App', () => {
        const made = vi.spyOn(Material, 'compileShader').mockReturnValue(7);
        let next = 40;
        const create = vi.spyOn(Material, 'create').mockImplementation(() => ++next);
        const release = vi.spyOn(Material, 'release').mockImplementation(() => {});
        const releaseShader = vi.spyOn(Material, 'releaseShader').mockImplementation(() => {});
        const rain = vi.spyOn(volumes, 'resolvedRain').mockReturnValue(
            { effect: { ...effect({}), enabled: true }, eye: { x: 0, y: 0, z: 0 }, windDirection: 0 } as never);
        const app = {
            hasResource: () => true,
            // No mesh yet: the system stops there, with its shader and materials made.
            getResource: (key: unknown) => (key === Assets ? { createMesh: () => 0 } : key === EditorView ? null : {}),
            world: { valid: () => false },
        } as never;
        try {
            const { system, dispose } = rainDropsSystem(app);
            (system as unknown as { _fn(): void })._fn();
            (system as unknown as { _fn(): void })._fn();
            expect(made).toHaveBeenCalledTimes(1);
            expect(create).toHaveBeenCalledTimes(3);
            dispose();
            dispose();
            expect(release.mock.calls).toEqual([[41], [42], [43]]);
            expect(releaseShader.mock.calls).toEqual([[7]]);
        } finally {
            for (const spy of [made, create, release, releaseShader, rain]) spy.mockRestore();
        }
    });
});

describe('the 3D rain cover map', () => {
    it.each([false, true])('reads the core heap and writes only changed cover bindings (native: %s)', (native) => {
        const buffer = new ArrayBuffer(80);
        const HEAPF32 = new Float32Array(buffer);
        const HEAPU32 = new Uint32Array(buffer);
        const resources = { wrapDeviceTexture: vi.fn((id: number) => id + 100), releaseTexture: vi.fn() };
        let id = 3;
        let offset = 9;
        const core = {
            HEAPF32, HEAPU32, _malloc: vi.fn(() => 4), _free: vi.fn(),
            renderer_rainCover: vi.fn((matrix: number, size: number) => {
                HEAPF32.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, offset, 0, 0, 1], matrix / 4);
                HEAPU32[size / 4] = 1024;
                return id;
            }),
        };
        const set = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        initResourceManager(resources as never);
        if (native) setNativeEngineApi(core);
        const app = { wasmModule: native ? null : core } as never;
        const cover = new RainCover();
        try {
            cover.update(engineApi(app));
            let revision = cover.bind(17, -1);
            expect(core.renderer_rainCover).toHaveBeenCalledWith(4, 68);
            expect(core._free).not.toHaveBeenCalled();
            expect(resources.wrapDeviceTexture).toHaveBeenCalledWith(3, 1024, 1024);
            expect(set).toHaveBeenCalledWith(17, 'u_rainCoverOn', 1);
            expect(set).toHaveBeenCalledWith(17, 'u_rainCover3', { x: 9, y: 0, z: 0, w: 1 });
            set.mockClear();
            cover.update(engineApi(app));
            expect(cover.bind(17, revision)).toBe(revision);
            expect(set).not.toHaveBeenCalled();

            offset = 22;
            cover.update(engineApi(app));
            revision = cover.bind(17, revision);
            expect(set).toHaveBeenCalledWith(17, 'u_rainCover3', { x: 22, y: 0, z: 0, w: 1 });
            set.mockClear();
            id = 0;
            cover.update(engineApi(app));
            revision = cover.bind(17, revision);
            expect(set.mock.calls).toEqual([[17, 'u_rainCoverOn', 0]]);
            id = 4;
            cover.update(engineApi(app));
            cover.bind(17, revision);
            expect(resources.releaseTexture).toHaveBeenCalledWith(103);
            expect(set).toHaveBeenCalledWith(17, 'u_rainCover', Material.tex(104));
        } finally {
            cover.dispose();
            set.mockRestore();
            setNativeEngineApi(null);
            shutdownResourceManager();
        }
        expect(core._malloc).toHaveBeenCalledTimes(1);
        expect(core._free.mock.calls).toEqual([[4]]);
        expect(resources.releaseTexture.mock.calls).toEqual([[103], [104]]);
    });
});

describe('the 3D rain\'s drops', () => {
    it('fall at a raindrop\'s terminal velocity at the effect\'s default speed, faster as the speed is raised', () => {
        const fall = rainFall(effect({ u_wind: 0 }), 0, 100);
        expect(fall.velocity[1]).toBeCloseTo(-900, 6);
        expect(fall.velocity[0]).toBeCloseTo(0, 9);
        expect(fall.velocity[2]).toBeCloseTo(0, 9);
        expect(rainFall(effect({ u_wind: 0, u_speed: 3.2 }), 0, 100).velocity[1]).toBeCloseTo(-1800, 6);
        // In a project of a different scale they still fall nine metres a second.
        expect(rainFall(effect({ u_wind: 0 }), 0, 1).velocity[1]).toBeCloseTo(-9, 9);
    });

    it('lean with the wind toward where the clouds go, by the wind\'s share of their fall', () => {
        const fall = rainFall(effect({ u_wind: 0.5 }), 90, 100);
        expect(fall.velocity[0]).toBeCloseTo(450, 6);
        expect(fall.velocity[2]).toBeCloseTo(0, 6);
        const toward = rainFall(effect({ u_wind: 0.5 }), 0, 100);
        expect(toward.velocity[2]).toBeCloseTo(450, 6);
    });

    it('are as many as the rain is heavy, and streak as far as they fall while the shutter is open', () => {
        expect(rainFall(effect({ u_intensity: 1 }), 0, 100).share).toBeCloseTo(0.5, 9);
        expect(rainFall(effect({ u_intensity: 2 }), 0, 100).share).toBe(1);
        expect(rainFall(effect({ u_intensity: 0 }), 0, 100).share).toBe(0);
        const fall = rainFall(effect({ u_wind: 0, u_streakLength: 0.3 }), 0, 100);
        expect(fall.streak).toBeCloseTo(90, 6);
        expect(rainFall(effect({ u_wind: 0, u_streakLength: 0.6 }), 0, 100).streak).toBeCloseTo(180, 6);
    });

    it('are snow\'s flakes too: a metre a second, swaying, carried twice as far by the wind, as many as the snowfall, and no streak', () => {
        const snow = snowFall(effect({ u_wind: 0.5, u_snowfall: 1 }), 90, 100);
        expect(snow.mode).toBe(1);
        expect(snow.velocity[1]).toBeCloseTo(-100, 6);
        expect(snow.velocity[0]).toBeCloseTo(100, 6);
        expect(snow.streak).toBe(0);
        expect(snow.sway[0]).toBeGreaterThan(0);
        expect(snow.share).toBe(1);
        expect(snowFall(effect({}), 0, 100).share).toBe(0);
        expect(rainFall(effect({}), 0, 100).mode).toBe(0);
        expect(rainFall(effect({}), 0, 100).sway[0]).toBe(0);
    });

    it('take their look from the effect, in metres, so a toon rain is the author\'s values and textures, not new code', () => {
        const drops = rainFall(effect({ u_streakWidth: 0.05, u_streakBrightness: 2 }), 0, 100);
        expect(drops.width).toBeCloseTo(5, 9);
        expect(drops.brightness).toBe(2);
        expect([drops.color, drops.texture]).toEqual(['u_streakColor', 'u_streakTexture']);
        const snow = snowFall(effect({ u_snowfall: 1, u_flakeSize: 0.1 }), 0, 1);
        expect(snow.width).toBeCloseTo(0.1, 9);
        expect([snow.color, snow.texture]).toEqual(['u_flakeColor', 'u_flakeTexture']);
    });

    it('skips invisible draws without suppressing the precipitation feeding splashes', () => {
        const weather = effect({ u_intensity: 2, u_streakBrightness: 0, u_splashSize: 0.05, u_snowfall: 1 });
        const drops = rainFall(weather, 0, 100);
        expect(drawsPrecipitation(drops)).toBe(false);
        expect(drops.share).toBe(1);
        expect(drawsPrecipitation(splashFall(weather, drops, 100))).toBe(true);
        expect(drawsPrecipitation(snowFall(weather, 0, 100))).toBe(true);
        expect(drawsPrecipitation(rainFall(effect({ u_streakWidth: 0 }), 0, 100))).toBe(false);
        expect(drawsPrecipitation(snowFall(effect({ u_snowfall: 1, u_flakeBrightness: 0 }), 0, 100))).toBe(false);
        expect(drawsPrecipitation(splashFall(effect({ u_splashSize: 0.05, u_splashBrightness: 0 }), drops, 100))).toBe(false);
        expect(drawsPrecipitation(rainFall(effect({ u_intensity: 0 }), 0, 100))).toBe(false);
        expect(drawsPrecipitation(rainFall(effect({}), 0, 100))).toBe(true);
    });

    it('throw splashes where the drops fall, as many droplets, as fast and as long as the effect says, and none at size 0', () => {
        const drops = rainFall(effect({ u_intensity: 1 }), 0, 100);
        const splash = splashFall(effect({ u_splashDroplets: 6, u_splashSpeed: 2, u_splashLife: 0.5, u_splashSize: 0.05 }), drops, 100);
        expect(splash.mode).toBe(2);
        expect(splash.share).toBe(drops.share);
        expect(splash.width).toBeCloseTo(5, 9);
        expect(splash.splash).toEqual({ droplets: 6, speed: 2, life: 0.5 });
        expect([splash.color, splash.texture]).toEqual(['u_splashColor', 'u_splashTexture']);
        expect(splashFall(effect({ u_splashDroplets: 40 }), drops, 100).splash.droplets).toBe(8);
        expect(splashFall(effect({ u_splashSize: 0 }), drops, 100).share).toBe(0);
        // Off unless the effect sizes them.
        expect(splashFall(effect({}), drops, 100).share).toBe(0);
    });

    it('are drawn with the author\'s texture where one is given: its alpha the shape, its colour a tint', () => {
        expect(RAIN_DROPS_SHADER).toContain('u_rainSprite');
        expect(RAIN_DROPS_SHADER).toContain('u_rainTint.rgb * sprite.rgb');
    });

    it('are a quad each, numbered in the x of every corner, with bounds no camera culls', () => {
        const mesh = buildRainDrops(3);
        expect(mesh.vertexCount).toBe(12);
        expect(mesh.indices.length).toBe(18);
        const pos = mesh.channels.find((c) => c.semantic === MeshChannel.Position)!.offset;
        const view = new DataView(mesh.vertices.buffer);
        for (let v = 0; v < 12; v++) expect(view.getFloat32(v * mesh.vertexStride + pos, true)).toBe(Math.floor(v / 4));
        expect(mesh.aabbMax[0]).toBeGreaterThan(1e8);
    });

    it('end on what stands over them, read from the frame\'s cover map, and are drawn where the eye sees them', () => {
        expect(RAIN_DROPS_SHADER).toContain('#pragma depthinput u_rainCover');
        expect(RAIN_DROPS_SHADER).toContain('#pragma vertexoffset');
        expect(RAIN_DROPS_SHADER).not.toContain('`');
    });
});
