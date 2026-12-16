// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
//
// A bake whose program is still compiling waits in the renderer: nothing counted by queued draws or by frames is made yet.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { applyCloudBake, noteCloudBakeFrame, resetCloudBake, CLOUD_PANORAMA_STRIPS } from '../src/postprocess/cloudBake';
import { applySkyStill, noteSkyStillFrame, resetSkyStill, setSkyStillWanted, SKY_STILL_STRIPS } from '../src/postprocess/skyStill';
import { defineSkyEffect } from '../src/postprocess/customSky';
import { registerAtmosphereEffectSources } from '../src/postprocess/sources/atmosphere';
import { ImpostorPlugin, ImpostorAtlasesRes, type ImpostorAtlases } from '../src/render/impostor';
import { RenderTexture } from '../src/render/renderTexture';
import { Renderer } from '../src/render/renderer';
import { Material } from '../src/render/material';
import { MeshRenderer } from '../src/ecs/component';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';
import type { CppResourceManager } from '../src/wasm';
import type { BlendedEffect } from '../src/postprocess/volumeBlending';
import type { App } from '../src/app/app';

defineSkyEffect({ type: 'waitingNebula', label: 'Waiting Nebula', still: true,
    glsl: 'vec3 skyRadiance(vec3 d, vec3 s, vec3 c, float e) { return vec3(1.0); }',
    wgsl: 'fn skyRadiance(d : vec3f, s : vec3f, c : vec3f, e : f32) -> vec3f { return vec3f(1.0); }', uniforms: [] });

const effect = (uniforms: Record<string, number>): BlendedEffect =>
    ({ enabled: true, uniforms: new Map(Object.entries(uniforms)), textures: new Map(), colors: new Map() });

describe('what is counted as made while a program compiles', () => {
    let drawn = 0;
    beforeEach(() => {
        drawn = 0;
        initResourceManager({ wrapDeviceTexture: () => 2, releaseTexture: () => {} } as unknown as CppResourceManager);
        vi.spyOn(Renderer, 'createRenderTarget').mockReturnValue(1 as never);
        vi.spyOn(Renderer, 'getTargetTexture').mockReturnValue(1);
        vi.spyOn(Renderer, 'releaseRenderTarget').mockImplementation(() => {});
        vi.spyOn(Renderer, 'bakeState').mockImplementation(() => drawn);
        vi.spyOn(Renderer, 'bakeMaterial').mockReturnValue(1);
        vi.spyOn(Material, 'compileShader').mockReturnValue(3 as never);
        vi.spyOn(Material, 'create').mockReturnValue(4 as never);
        vi.spyOn(Material, 'applyState').mockImplementation(() => {});
        vi.spyOn(Material, 'release').mockImplementation(() => {});
    });
    afterEach(() => {
        resetCloudBake();
        resetSkyStill();
        setSkyStillWanted(false);
        vi.restoreAllMocks();
        shutdownResourceManager();
    });

    it('is not the cloud panorama', () => {
        registerAtmosphereEffectSources();
        const sky = effect({ u_bakedClouds: 1, u_clouds: 0.8 });
        const frame = () => {
            noteCloudBakeFrame(null);
            applyCloudBake(new Map([['skyAtmosphere', sky]]), { x: 0, z: 0 }, [0, 0], null);
            return sky.uniforms.get('u_cloudPanoramaOn');
        };
        for (let i = 0; i < CLOUD_PANORAMA_STRIPS * 3; i++) expect(frame()).toBe(0);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(1);
        drawn = 1;
        for (let i = 0; i < CLOUD_PANORAMA_STRIPS - 1; i++) expect(frame()).toBe(0);
        expect(frame()).toBe(1);
    });

    it('uses the live cloud quality and refills the whole dome after a level change', async () => {
        const { effectsAt } = await import('../src/postprocess/volumeSystem');
        const { PostProcessAPI } = await import('../src/postprocess/PostProcessAPI');
        const { defaultQualityProfile } = await import('../src/render/quality');
        registerAtmosphereEffectSources();
        const write = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        const api = new PostProcessAPI();
        const data = {
            isGlobal: true, priority: 0, weight: 1, blendDistance: 0, shape: 'box' as const, size: { x: 1, y: 1, z: 1 },
            effects: [{ type: 'skyAtmosphere', enabled: true, uniforms: { u_bakedClouds: 1, u_clouds: 0.8 } }],
        };
        const step = () => {
            noteCloudBakeFrame(null);
            const sky = effectsAt([{ data, tx: { x: 0, y: 0, z: 0 } }], 0, 0, 0, null, false, false, null, true, api);
            return sky.get('skyAtmosphere')!.uniforms.get('u_cloudPanoramaOn');
        };
        drawn = 1;
        api.setQualityFilter(defaultQualityProfile('low'));
        for (let i = 0; i < CLOUD_PANORAMA_STRIPS; ++i) expect(step()).toBe(0);
        expect(step()).toBe(1);
        expect(write).toHaveBeenCalledWith(4, 'u_cloudSteps', 12);
        expect(write).toHaveBeenCalledWith(4, 'u_cloud2Steps', 3);
        expect(write).toHaveBeenCalledWith(4, 'u_cloudShadowSamples', 3);
        api.setQualityFilter({ ...defaultQualityProfile('low'), cloudShadowSamples: 5 });
        expect(step()).toBe(0);
        expect(write).toHaveBeenCalledWith(4, 'u_cloudShadowSamples', 5);
        expect(vi.mocked(Renderer.bakeMaterial).mock.lastCall?.[4]).toBe(0);
        for (let i = 1; i < CLOUD_PANORAMA_STRIPS; ++i) expect(step()).toBe(0);
        expect(step()).toBe(1);
        api.setQualityFilter(null);
        expect(step()).toBe(0);
        expect(write).toHaveBeenCalledWith(4, 'u_cloudSteps', 16);
        expect(write).toHaveBeenCalledWith(4, 'u_cloud2Steps', 6);
        expect(write).toHaveBeenCalledWith(4, 'u_cloudShadowSamples', 6);
    });

    it('is not a still sky\'s panorama', () => {
        setSkyStillWanted(true);
        const sky = effect({});
        const frame = () => {
            noteSkyStillFrame();
            applySkyStill(new Map([['waitingNebula', sky]]));
            return sky.uniforms.get('u_skyStillOn');
        };
        for (let i = 0; i < 20; i++) expect(frame()).toBe(0);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(1);
        drawn = 1;
        let frames = 0;
        while (frame() !== 1 && frames < 20) frames++;
        expect(sky.uniforms.get('u_skyStillOn')).toBe(1);
    });

    it('shares built-in sky textures with the live pass and waits for named overrides to resolve', async () => {
        const { effectsAt, setVolumeTextureResources } = await import('../src/postprocess/volumeSystem');
        const { PostProcessAPI } = await import('../src/postprocess/PostProcessAPI');
        const type = 'waitingPalette';
        defineSkyEffect({
            type, label: 'Waiting Palette', still: true,
            textures: { u_palette: () => ({ width: 1, height: 1, pixels: new Uint8Array(4), wrap: 'repeat' }) },
            glsl: 'vec3 skyRadiance(vec3 d, vec3 s, vec3 c, float e) { return textureLod(u_palette, d.xy, 0.0).rgb; }',
            wgsl: 'fn skyRadiance(d: vec3f, s: vec3f, c: vec3f, e: f32) -> vec3f { return textureSampleLevel(u_palette, u_palette_s, d.xy, 0.0).rgb; }',
        });
        const textures: Record<string, string> = {};
        const data = {
            isGlobal: true, priority: 0, weight: 1, blendDistance: 0, shape: 'box' as const, size: { x: 1, y: 1, z: 1 },
            effects: [{ type, enabled: true, uniforms: {}, textures }],
        };
        const api = new PostProcessAPI();
        let handle = 0;
        const upload = vi.fn(() => 7);
        setVolumeTextureResources(api, { resolve: () => handle, create: upload });
        setSkyStillWanted(true);
        drawn = 1;
        const step = () => {
            noteSkyStillFrame();
            return effectsAt([{ data, tx: { x: 0, y: 0, z: 0 } }], 0, 0, 0, null, false, false, null, true, api).get(type)!;
        };
        for (let i = 0; i <= SKY_STILL_STRIPS; ++i) expect(step().textures.get('u_palette')).toBe('@runtime:u_palette#7');
        expect(step().uniforms.get('u_skyStillOn')).toBe(1);
        expect(Material.applyState).toHaveBeenCalledWith(4, { uniforms: expect.objectContaining({ u_palette: { __textureRef: true, textureId: 7 } }) });
        textures.u_palette = 'sky.png';
        for (let i = 0; i < 3; ++i) expect(step().uniforms.get('u_skyStillOn')).toBe(0);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(SKY_STILL_STRIPS);
        handle = 11;
        expect(step().textures.get('u_palette')).toBe('@runtime:u_palette#11');
        step();
        expect(Material.applyState).toHaveBeenCalledWith(4, { uniforms: expect.objectContaining({ u_palette: { __textureRef: true, textureId: 11 } }) });
        handle = 12;
        expect(step().uniforms.get('u_skyStillOn')).toBe(0);
        step();
        expect(vi.mocked(Renderer.bakeMaterial).mock.calls.slice(-2).map(call => call[4])).toEqual([0, 0]);
        expect(Material.applyState).toHaveBeenCalledWith(4, { uniforms: expect.objectContaining({ u_palette: { __textureRef: true, textureId: 12 } }) });
        expect(textures.u_palette).toBe('sky.png');
        expect(upload).toHaveBeenCalledTimes(1);
    });

    it('replaces local overrides once per panorama after the previous strip has drawn', () => {
        setSkyStillWanted(true);
        const sky = effect({ u_gain: 0.65 });
        sky.colors.set('u_tint', { r: 1, g: 0, b: 0, a: 1 });
        const step = () => {
            noteSkyStillFrame();
            applySkyStill(new Map([['waitingNebula', sky]]), null);
            return sky.uniforms.get('u_skyStillOn');
        };
        step();
        step();
        sky.uniforms.delete('u_gain');
        sky.colors.delete('u_tint');
        step();
        step();
        expect(Material.applyState).toHaveBeenCalledTimes(1);
        drawn = 1;
        for (let i = 0; i < SKY_STILL_STRIPS; ++i) expect(step()).toBe(0);
        expect(step()).toBe(1);
        const light = { x: 0, y: 0, z: 0, w: 0 };
        expect(vi.mocked(Material.applyState).mock.calls.map(([, state]) => state.uniforms)).toEqual([
            { u_gain: 0.65, u_tint: { x: 1, y: 0, z: 0, w: 1 }, u_skyStillLight: light },
            { u_skyStillLight: light },
        ]);
    });

    it('keeps a moving sun live without allocating a panorama, then bakes once when the clock stops', () => {
        setSkyStillWanted(true);
        drawn = 1;
        const sky = effect({});
        const view = (angle: number) => {
            applySkyStill(new Map([['waitingNebula', sky]]), [Math.sin(angle), Math.cos(angle), 0]);
            return sky.uniforms.get('u_skyStillOn');
        };
        const step = (angle: number) => {
            noteSkyStillFrame({ direction: [0, 1, 0], radiance: [1, 0.2, 0.1] });
            expect(view(angle)).toBe(0);
            expect(view(angle)).toBe(0); // A second camera in this frame is not another stable frame.
        };
        for (let i = 0; i <= 30; ++i) step(i / 30);
        expect(Renderer.createRenderTarget).not.toHaveBeenCalled();
        expect(Renderer.bakeMaterial).not.toHaveBeenCalled();
        for (let i = 0; i < SKY_STILL_STRIPS; ++i) step(1);
        noteSkyStillFrame({ direction: [0, 1, 0], radiance: [1, 0.2, 0.1] });
        expect(view(1)).toBe(1);
        expect(Renderer.createRenderTarget).toHaveBeenCalledTimes(1);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(SKY_STILL_STRIPS);
        for (let i = 1; i < 20; ++i) step(1 + i / 30);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(SKY_STILL_STRIPS);
    });

    it('finishes exactly one panorama when two views use different parameters of the same sky', () => {
        setSkyStillWanted(true);
        drawn = 1;
        const view = (gain: number) => {
            const sky = effect({ u_gain: gain });
            applySkyStill(new Map([['waitingNebula', sky]]));
            return sky.uniforms.get('u_skyStillOn');
        };
        for (let frame = 0; frame < SKY_STILL_STRIPS * 3; ++frame) {
            noteSkyStillFrame();
            const ready = frame > SKY_STILL_STRIPS ? 1 : 0;
            expect(view(1)).toBe(ready);
            expect(view(2)).toBe(0);
            expect(view(1)).toBe(ready);
        }
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(SKY_STILL_STRIPS);
        expect(Renderer.bakeState).toHaveBeenCalledTimes(SKY_STILL_STRIPS);
        noteSkyStillFrame();
        expect(view(2)).toBe(0);
        expect(view(1)).toBe(0);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(SKY_STILL_STRIPS);
        noteSkyStillFrame();
        expect(view(2)).toBe(0);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(SKY_STILL_STRIPS + 1);
    });

    it('waits for the final ticket and discards a pending strip when its sky changes', () => {
        setSkyStillWanted(true);
        const sky = effect({ u_gain: 1 });
        const step = () => {
            noteSkyStillFrame();
            applySkyStill(new Map([['waitingNebula', sky]]));
            return sky.uniforms.get('u_skyStillOn');
        };
        expect(step()).toBe(0);
        expect(step()).toBe(0);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(1);
        sky.uniforms.set('u_gain', 2);
        expect(step()).toBe(0);
        drawn = 1;
        for (let i = 0; i < SKY_STILL_STRIPS; ++i) expect(step()).toBe(0);
        drawn = 0;
        expect(step()).toBe(0);
        drawn = 1;
        expect(step()).toBe(1);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(1 + SKY_STILL_STRIPS);
        expect(vi.mocked(Renderer.bakeMaterial).mock.calls[1]![4]).toBe(0);
    });

    it('bakes the selected direction and linear light, invalidating on colour, direction or loss of sun', () => {
        setSkyStillWanted(true);
        drawn = 1;
        const sky = effect({});
        const step = (selected: [number, number, number] | null, red = 2) => {
            noteSkyStillFrame({ direction: [0, 1, 0], radiance: [red, 0.4, 0.1] });
            applySkyStill(new Map([['waitingNebula', sky]]), selected);
            return sky.uniforms.get('u_skyStillOn');
        };
        for (let i = 0; i <= SKY_STILL_STRIPS; ++i) expect(step([1, 0, 0])).toBe(0);
        expect(step([1, 0, 0])).toBe(1);
        expect(vi.mocked(Renderer.bakeMaterial).mock.calls[0]![7]).toEqual([1, 0, 0, 0]);
        expect(Material.applyState).toHaveBeenCalledWith(4, { uniforms: expect.objectContaining({ u_skyStillLight: { x: 2, y: 0.4, z: 0.1, w: 0 } }) });
        expect(step([1, 0, 0], 1)).toBe(0);
        expect(step([0, 0, -1], 1)).toBe(0);
        expect(step(null)).toBe(0);
        expect(sky.colors.has('u_skyStillLight')).toBe(false);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(SKY_STILL_STRIPS);
        expect(step(null)).toBe(0);
        expect(Material.applyState).toHaveBeenLastCalledWith(4, { uniforms: expect.objectContaining({ u_skyStillLight: { x: 0, y: 0, z: 0, w: 0 } }) });
        expect(vi.mocked(Renderer.bakeMaterial).mock.calls[SKY_STILL_STRIPS]![4]).toBe(0);
    });

    it('never publishes a panorama whose final strip failed', () => {
        setSkyStillWanted(true);
        const sky = effect({});
        const step = () => {
            noteSkyStillFrame();
            applySkyStill(new Map([['waitingNebula', sky]]));
            return sky.uniforms.get('u_skyStillOn');
        };
        drawn = 1;
        for (let i = 0; i <= SKY_STILL_STRIPS; ++i) expect(step()).toBe(0);
        drawn = -1;
        expect(step()).toBe(0);
        expect(step()).toBe(0);
        expect(Renderer.bakeMaterial).toHaveBeenCalledTimes(SKY_STILL_STRIPS);
    });

    it('is not an impostor\'s pictures', async () => {
        vi.spyOn(RenderTexture, 'create').mockReturnValue({ target: 1, textureId: 2 } as never);
        let compiling = 3;
        let next = 100;
        let system: { _fn(): void } | null = null;
        let atlases: ImpostorAtlases | null = null;
        const world = {
            getCppRegistry: () => undefined,
            spawn: () => next++, insert: () => {}, despawn: () => {}, valid: () => true, has: () => false,
            get: (_: number, c: unknown) => c === MeshRenderer
                ? { enabled: true, mesh: 1, material: 0, texture: 0, normalMap: 0, color: { r: 1, g: 1, b: 1, a: 1 }, lit: true }
                : { enabled: true, frames: 2, resolution: 128 },
            getEntitiesWithComponents: () => [1],
        };
        new ImpostorPlugin().build({
            world,
            wasmModule: { renderer_getPendingShaders: () => compiling, renderer_setImpostorAtlas: () => {} },
            insertResource: (_: unknown, value: ImpostorAtlases) => { atlases = value; },
            hasResource: () => true,
            getResource: () => ({ readMeshData: async () => ({ aabbMin: [-1, -1, -1], aabbMax: [1, 1, 1] }) }),
            addSystemToSchedule: (_: unknown, s: { _fn(): void }) => { system = s; },
        } as unknown as App);
        expect(ImpostorAtlasesRes).toBeDefined();
        system!._fn();
        await Promise.resolve();
        await Promise.resolve();
        for (let i = 0; i < 10; i++) system!._fn();
        expect(atlases!.ready).toBe(0);
        compiling = 0;
        system!._fn();
        system!._fn();
        expect(atlases!.ready).toBe(1);
    });
});
