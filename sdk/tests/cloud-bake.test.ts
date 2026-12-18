// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, vi } from 'vitest';
import { applyCloudBake, cloudPanoramaDir, cloudPanoramaUv, CLOUD_PANORAMA_STRIPS, noteCloudBakeFrame, resetCloudBake } from '../src/postprocess/cloudBake';
import { getEffectDef } from '../src/postprocess/effects';
import { registerAtmosphereEffectSources } from '../src/postprocess/sources/atmosphere';
import { Renderer } from '../src/render/renderer';
import { Material } from '../src/render/material';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';
import type { CppResourceManager } from '../src/wasm';
import type { BlendedEffect } from '../src/postprocess/volumeBlending';
import { setSkyClockState, skyClockState } from '../src/postprocess/skyClock';

describe('the baked cloud panorama', () => {
    it('reads a direction back from the texel that was baked for it', () => {
        for (let i = 0; i < 200; i++) {
            const az = i * 2.399;
            const el = 0.02 + (i % 37) / 37 * 1.5;
            const d: [number, number, number] = [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)];
            const [u, v] = cloudPanoramaUv(d);
            expect(u).toBeGreaterThanOrEqual(0);
            expect(u).toBeLessThanOrEqual(1);
            const back = cloudPanoramaDir(u, v);
            for (let k = 0; k < 3; k++) expect(back[k]).toBeCloseTo(d[k]!, 9);
        }
    });

    it('puts the zenith in the middle and the horizon on the rim, which the corners clamp to', () => {
        expect(cloudPanoramaUv([0, 1, 0])).toEqual([0.5, 0.5]);
        const [u, v] = cloudPanoramaUv([1, 0, 0]);
        expect(u).toBeCloseTo(1, 12);
        expect(v).toBeCloseTo(0.5, 12);
        const corner = cloudPanoramaDir(1, 1);
        expect(corner[1]).toBeCloseTo(0, 12);
        expect(Math.hypot(...corner)).toBeCloseTo(1, 12);
    });

    it('uses one cloud pass for a realtime march and a ready panorama', () => {
        registerAtmosphereEffectSources();
        const pass = getEffectDef('skyAtmosphere')?.multiPass?.find(p => p.name === 'sky_clouds');
        const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(3 as never);
        try {
            expect(pass?.alternates).toBeUndefined();
            expect(pass?.factory()).toBe(3);
            const source = compile.mock.lastCall?.[0];
            expect(source).toContain('u_cloudPanoramaOn > 0.5');
            expect(source).toContain('readCloudPanorama(dir)');
            expect(source).toContain('cloudLayer(cloudOrigin, dir, sun');
        } finally {
            compile.mockRestore();
        }
    });

    it('allocates a panorama only when the sky can see clouds', () => {
        registerAtmosphereEffectSources();
        const create = vi.spyOn(Renderer, 'createRenderTarget').mockReturnValue(0 as never);
        const reportsSun = vi.spyOn(Renderer, 'hasPrimarySun').mockReturnValue(true);
        const sky: BlendedEffect = {
            enabled: true, uniforms: new Map([['u_bakedClouds', 1], ['u_clouds', 0], ['u_cloudPanoramaOn', 1]]),
            textures: new Map([['u_cloudPanorama', 'previous']]), colors: new Map(),
        };
        const effects = new Map([['skyAtmosphere', sky]]);
        try {
            applyCloudBake(effects, { x: 0, z: 0 }, [0, 0]);
            expect(create).not.toHaveBeenCalled();
            expect(sky.uniforms.get('u_cloudPanoramaOn')).toBe(0);
            expect(sky.textures.has('u_cloudPanorama')).toBe(false);
            sky.uniforms.set('u_clouds', 0.8);
            sky.uniforms.set('u_cloud2Coverage', 0.1);
            sky.uniforms.set('u_altitude', 9);
            applyCloudBake(effects, { x: 0, z: 0 }, [0, 0]);
            expect(create).not.toHaveBeenCalled();
            sky.uniforms.set('u_altitude', 0.65);
            sky.uniforms.set('u_airScale', 0.01);
            applyCloudBake(effects, { x: 0, z: 0 }, [0, 0], null);
            expect(create).not.toHaveBeenCalled();
            sky.uniforms.delete('u_airScale');
            sky.uniforms.set('u_altitude', 5);
            applyCloudBake(effects, { x: 0, z: 0 }, [0, 0]);
            expect(create).not.toHaveBeenCalled();
            // A rendered view with no scene sun uses the authored angles.
            applyCloudBake(effects, { x: 0, z: 0 }, [0, 0], null);
            expect(create).toHaveBeenCalledTimes(1);
        } finally {
            reportsSun.mockRestore();
            create.mockRestore();
        }
    });

    it('marches orthographic rays without using a panorama from the view centre', () => {
        const pass = getEffectDef('skyAtmosphere')?.multiPass?.find(p => p.name === 'sky_clouds');
        const sky: BlendedEffect = {
            enabled: true,
            uniforms: new Map([['u_bakedClouds', 1], ['u_clouds', 1], ['u_altitude', 20], ['u_cloudPanoramaOn', 1]]),
            textures: new Map([['u_cloudPanorama', 'previous']]), colors: new Map(),
        };
        expect(pass?.when?.(sky.uniforms)).toBe(false);
        applyCloudBake(new Map([['skyAtmosphere', sky]]), { x: 0, z: 0 }, [0, 0], null, false);
        expect(pass?.when?.(sky.uniforms)).toBe(true);
        sky.uniforms.set('u_airScale', 0.01);
        expect(pass?.when?.(sky.uniforms)).toBe(false);
        expect(sky.textures.has('u_cloudPanorama')).toBe(false);
    });

    it('restarts a cut panorama and keeps it out of a view with a different anchor or cloud field', () => {
        registerAtmosphereEffectSources();
        initResourceManager({ wrapDeviceTexture: () => 2, releaseTexture: () => {} } as unknown as CppResourceManager);
        vi.spyOn(Renderer, 'createRenderTarget').mockReturnValue(1 as never);
        vi.spyOn(Renderer, 'getTargetTexture').mockReturnValue(1);
        vi.spyOn(Renderer, 'releaseRenderTarget').mockImplementation(() => {});
        vi.spyOn(Renderer, 'bakeState').mockReturnValue(1);
        const bake = vi.spyOn(Renderer, 'bakeMaterial').mockReturnValue(1);
        vi.spyOn(Material, 'compileShader').mockReturnValue(3 as never);
        vi.spyOn(Material, 'create').mockReturnValue(4 as never);
        const setUniform = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        const sky: BlendedEffect = {
            enabled: true, uniforms: new Map([['u_bakedClouds', 1], ['u_clouds', 0.8], ['u_cloudShadow', 1], ['u_unitsPerKm', 1000]]),
            textures: new Map(), colors: new Map(),
        };
        const effects = new Map([['skyAtmosphere', sky]]);
        const liveSky: BlendedEffect = {
            enabled: true, uniforms: new Map([['u_bakedClouds', 0], ['u_clouds', 0.8]]),
            textures: new Map(), colors: new Map(),
        };
        const liveEffects = new Map([['skyAtmosphere', liveSky]]);
        const draw = (x: number, advance = true, masks: [number, number] = [0, 0]) => {
            if (advance) noteCloudBakeFrame(null);
            applyCloudBake(effects, { x, z: 0 }, masks, null);
            return sky.uniforms.get('u_cloudPanoramaOn');
        };
        try {
            for (let i = 0; i < CLOUD_PANORAMA_STRIPS; i++) {
                expect(draw(0)).toBe(0);
                applyCloudBake(liveEffects, { x: 12500, z: 0 }, [0, 0], null);
                expect(liveSky.uniforms.get('u_cloudPanoramaOn')).toBe(0);
            }
            vi.mocked(Renderer.bakeState).mockReturnValueOnce(0);
            expect(draw(0)).toBe(0);
            // A complete, stationary dome stays readable without submitting another strip.
            setUniform.mockClear();
            for (let i = 0; i < 5; ++i) expect(draw(0)).toBe(1);
            expect(setUniform).not.toHaveBeenCalled();
            expect(bake).toHaveBeenCalledTimes(CLOUD_PANORAMA_STRIPS);
            expect(draw(10)).toBe(1);
            expect(bake).toHaveBeenCalledTimes(CLOUD_PANORAMA_STRIPS + 1);
            expect(draw(12500, false)).toBe(0);
            expect(draw(20)).toBe(1);
            // Each step is below the cut threshold. Across the visible strips the
            // oldest cloud field has still moved by more than half a kilometre.
            for (const x of [120, 220, 320, 420]) expect(draw(x)).toBe(1);
            expect(draw(520)).toBe(0);
            expect(bake.mock.lastCall?.[4]).toBe(0);
            expect(draw(12500)).toBe(0);
            expect(bake.mock.lastCall?.[4]).toBe(0);
            for (let i = 1; i < CLOUD_PANORAMA_STRIPS; i++) expect(draw(12500)).toBe(0);
            expect(draw(12500)).toBe(1);
            sky.uniforms.set('u_cloudMaskTile', 4);
            expect(draw(12500, false, [8, 0])).toBe(0);
            expect(draw(12500, true, [8, 0])).toBe(0);
            expect(setUniform).toHaveBeenCalledWith(4, 'u_cloudMask', { __textureRef: true, textureId: 8 });
            for (let i = 0; i < CLOUD_PANORAMA_STRIPS; i++) draw(12500, true, [8, 0]);
            expect(draw(12500, true, [8, 0])).toBe(1);
            // A mask texture can change without its handle changing.
            const masked = bake.mock.calls.length;
            expect(draw(12500, true, [8, 0])).toBe(1);
            expect(bake).toHaveBeenCalledTimes(masked + 1);
            setUniform.mockClear();
            sky.uniforms.set('u_cloudMaskTile', 0);
            expect(draw(12500)).toBe(0);
            expect(bake.mock.lastCall?.[4]).toBe(0);
            expect(setUniform).toHaveBeenCalledWith(4, 'u_cloudMask', { __textureRef: true, textureId: 0 });
            for (let i = 0; i < CLOUD_PANORAMA_STRIPS; i++) draw(12500);
            sky.uniforms.set('u_clouds', 0.79);
            expect(draw(12500)).toBe(1);
            sky.uniforms.set('u_clouds', 0.30);
            expect(draw(12500)).toBe(0);
            expect(bake.mock.lastCall?.[4]).toBe(0);
            for (let i = 0; i < CLOUD_PANORAMA_STRIPS; i++) draw(12500);
            expect(draw(12500)).toBe(1);
            sky.uniforms.set('u_cloudBase', 2.5);
            expect(draw(12500, false)).toBe(0);
            expect(draw(12500)).toBe(0);
            expect(bake.mock.lastCall?.[4]).toBe(0);
            for (let i = 0; i < CLOUD_PANORAMA_STRIPS; i++) draw(12500);
            sky.uniforms.set('u_sunElevation', 35.2);
            expect(draw(12500)).toBe(1);
            const bakedSun = sky.colors.get('u_cloudPanoramaSun');
            expect(bakedSun?.g).toBeCloseTo(Math.sin(35.2 * Math.PI / 180));
            sky.uniforms.set('u_sunElevation', -30);
            expect(draw(12500)).toBe(0);
            expect(sky.colors.has('u_cloudPanoramaSun')).toBe(false);
            expect(bake.mock.lastCall?.[4]).toBe(0);
            for (let i = 0; i < CLOUD_PANORAMA_STRIPS; i++) draw(12500);
            expect(draw(12500)).toBe(1);
            noteCloudBakeFrame(null);
            applyCloudBake(liveEffects, { x: 12500, z: 0 }, [0, 0], null);
            expect(draw(12500)).toBe(0);
            expect(bake.mock.lastCall?.[4]).toBe(0);
            for (let i = 0; i < CLOUD_PANORAMA_STRIPS; i++) draw(12500);
            expect(draw(12500)).toBe(1);
            const settled = bake.mock.calls.length;
            sky.uniforms.set('u_cloudDriftX', 0.01);
            for (let i = 0; i < CLOUD_PANORAMA_STRIPS + 2; ++i) expect(draw(12500)).toBe(1);
            expect(bake).toHaveBeenCalledTimes(settled + CLOUD_PANORAMA_STRIPS);
            expect(setUniform).toHaveBeenCalledWith(4, 'u_cloudDriftX', 0.01);
            sky.uniforms.delete('u_cloudDriftX');
            expect(draw(12500)).toBe(1);
            expect(setUniform).toHaveBeenLastCalledWith(4, 'u_cloudDriftX', 0);
            setSkyClockState(skyClockState());
            expect(draw(12500)).toBe(1);
            setSkyClockState({ upperDriftX: 10 });
            expect(draw(12500)).toBe(0);
            expect(bake.mock.lastCall?.[4]).toBe(0);
        } finally {
            setSkyClockState(null);
            resetCloudBake();
            shutdownResourceManager();
            vi.restoreAllMocks();
        }
    });
});
