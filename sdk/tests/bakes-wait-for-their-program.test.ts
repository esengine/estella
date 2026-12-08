// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
//
// A bake whose program is still compiling waits in the renderer: nothing counted by queued draws or by frames is made yet.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { applyCloudBake, noteCloudBakeFrame, resetCloudBake, CLOUD_PANORAMA_STRIPS } from '../src/postprocess/cloudBake';
import { applySkyStill, noteSkyStillFrame, resetSkyStill, setSkyStillWanted } from '../src/postprocess/skyStill';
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
        initResourceManager({ wrapDeviceTexture: () => 2 } as unknown as CppResourceManager);
        vi.spyOn(Renderer, 'createRenderTarget').mockReturnValue(1 as never);
        vi.spyOn(Renderer, 'getTargetTexture').mockReturnValue(1);
        vi.spyOn(Renderer, 'releaseRenderTarget').mockImplementation(() => {});
        vi.spyOn(Renderer, 'bakeState').mockImplementation(() => drawn);
        vi.spyOn(Renderer, 'bakeMaterial').mockReturnValue(1);
        vi.spyOn(Material, 'compileShader').mockReturnValue(3 as never);
        vi.spyOn(Material, 'create').mockReturnValue(4 as never);
        vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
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

    it('is not an impostor\'s pictures', async () => {
        vi.spyOn(RenderTexture, 'create').mockReturnValue({ target: 1, textureId: 2 } as never);
        let compiling = 3;
        let next = 100;
        let system: { _fn(): void } | null = null;
        let atlases: ImpostorAtlases | null = null;
        const world = {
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
