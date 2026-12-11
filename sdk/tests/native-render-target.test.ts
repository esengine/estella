// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setNativeEngineApi, type EngineApi } from '../src/ecs/bridge/engineApi';
import { createNativeResourceManager } from '../src/ecs/bridge/nativeResourceManager';
import { createNativeRendererBackend } from '../src/ecs/bridge/nativeRenderer';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';
import { RenderTexture } from '../src/render/renderTexture';
import { Renderer } from '../src/render/renderer';
import { Material } from '../src/render/material';

afterEach(() => {
    setNativeEngineApi(null);
    shutdownResourceManager();
});

describe('render targets on a native core', () => {
    it('makes a render target and names its texture with no wasm module', () => {
        const api = {
            renderer_createTarget: vi.fn(() => 5),
            renderer_getTargetTexture: vi.fn(() => 9),
            renderer_getTargetDepthTexture: vi.fn(() => 10),
            renderer_releaseTarget: vi.fn(),
            renderer_deviceGeneration: vi.fn(() => 2),
        };
        setNativeEngineApi(api as unknown as EngineApi);
        const wrap = vi.fn(() => 42);
        const release = vi.fn();
        initResourceManager(createNativeResourceManager({ es_rm_wrapDeviceTexture: wrap, es_rm_releaseTexture: release }));

        const rt = RenderTexture.create({ width: 256, height: 128, filter: 'linear' });
        expect(api.renderer_createTarget).toHaveBeenCalledWith(256, 128, 3);
        expect(rt).toMatchObject({ target: 5, _handle: 5, textureId: 9, texture: 42 });
        expect(wrap).toHaveBeenCalledWith(9, 256, 128);
        expect(RenderTexture.contentLost(rt)).toBe(false);
        api.renderer_deviceGeneration.mockReturnValue(3);
        expect(RenderTexture.contentLost(rt)).toBe(true);
        RenderTexture.contentDrawn(rt);
        expect(RenderTexture.contentLost(rt)).toBe(false);
        expect(RenderTexture.getDepthTexture(rt)).toBe(10);

        RenderTexture.release(rt);
        expect(release).toHaveBeenCalledWith(42);
        expect(api.renderer_releaseTarget).toHaveBeenCalledWith(5);
    });

    it('sets the clear colour and texture parameters through the native core', () => {
        const api = { renderer_setClearColor: vi.fn(), renderer_setTextureParams: vi.fn() };
        setNativeEngineApi(api as unknown as EngineApi);
        Renderer.setClearColor(0.1, 0.2, 0.3, 1);
        Renderer.setTextureParams(9, 1, 1, 0, 0);
        expect(api.renderer_setClearColor).toHaveBeenCalledWith(0.1, 0.2, 0.3, 1);
        expect(api.renderer_setTextureParams).toHaveBeenCalledWith(9, 1, 1, 0, 0);
    });

    it('forwards the perspective camera clip distances when the core provides the binding', () => {
        const setClipPlanes = vi.fn();
        const renderer = createNativeRendererBackend({ es_renderer_setPerspectiveClipPlanes: setClipPlanes });
        renderer.setPerspectiveClipPlanes?.(0.1, 1e9);
        expect(setClipPlanes).toHaveBeenCalledWith(0.1, 1e9);
        expect(() => createNativeRendererBackend({}).setPerspectiveClipPlanes?.(0.1, 1e9)).not.toThrow();
    });

    it('reads the core depth threshold at backend creation and keeps an explicit unavailable value', () => {
        const query = vi.fn(() => 2 ** 21);
        const renderer = createNativeRendererBackend({ es_renderer_getWidePerspectiveDepthRatio: query });
        expect(renderer.widePerspectiveDepthRatio).toBe(2 ** 21);
        expect(query).toHaveBeenCalledTimes(1);
        expect(createNativeRendererBackend({ es_renderer_getWidePerspectiveDepthRatio: () => 0 }).widePerspectiveDepthRatio).toBe(0);
        expect(createNativeRendererBackend({}).widePerspectiveDepthRatio).toBeUndefined();
        expect(createNativeRendererBackend({ es_renderer_getWidePerspectiveDepthRatio: () => '2097152' }).widePerspectiveDepthRatio).toBeUndefined();
    });

    it('releases material shaders through the native resource manager', () => {
        const release = vi.fn();
        initResourceManager(createNativeResourceManager({ es_rm_releaseShader: release }));

        Material.releaseShader(17);

        expect(release.mock.calls).toEqual([[17]]);
    });
});
