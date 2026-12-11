// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, expect, it, vi } from 'vitest';
import { setNativeEngineApi } from '../src/ecs/bridge/engineApi';
import { Renderer } from '../src/render/renderer';
import { RenderTexture, type RenderTextureHandle } from '../src/render/renderTexture';
import { Material } from '../src/render/material';
import { GpuRipples } from '../src/water/rippleGpu';

vi.mock('../src/runtime/runtimeAssets', () => ({ createTextureFromPixels: () => 4 }));
vi.mock('../src/wasm/resourceManager', () => ({
    getResourceManager: () => ({ releaseTexture: vi.fn() }),
    provideTextureContent: vi.fn(),
    withdrawTextureContent: vi.fn(),
}));

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    setNativeEngineApi(null);
});

it('reads a completed native pack with its own window and limit, and waits for copy capacity', async () => {
    vi.useFakeTimers();
    let target = 0;
    vi.spyOn(RenderTexture, 'create').mockImplementation(() => ({ target: ++target, texture: target } as RenderTextureHandle));
    vi.spyOn(RenderTexture, 'release').mockImplementation(() => {});
    vi.spyOn(Material, 'compileShader').mockReturnValue(1);
    vi.spyOn(Material, 'create').mockReturnValue(1);
    vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
    vi.spyOn(Material, 'release').mockImplementation(() => {});
    vi.spyOn(Material, 'releaseShader').mockImplementation(() => {});
    let packState = 0;
    const bake = vi.spyOn(Renderer, 'bakeMaterial').mockImplementation((_material, _shader, dest) => dest === 3 ? 9 : 8);
    vi.spyOn(Renderer, 'bakeState').mockImplementation(ticket => ticket === 9 ? packState : 1);
    let copyState = 0;
    const capture = vi.fn(() => 1);
    const heap = new Uint8Array(257);
    heap[1] = heap[2] = 255;
    setNativeEngineApi({
        HEAPU8: heap,
        _malloc: () => 1,
        _free: () => {},
        renderer_captureTarget: capture,
        renderer_pollFrameCapture: () => copyState,
        renderer_takeTargetCapture: () => true,
    });

    const ripples = new GpuRipples(8, 8);
    const update = () => expect(ripples.update(null, 0, 0, 0, 0)).toBe(true);
    const packs = () => bake.mock.calls.filter(([, , dest]) => Number(dest) === 3).length;
    update();
    packState = -1;
    update();
    packState = 0;
    ripples.recenter(20, 20);
    ripples.limit = 2;
    update();
    expect(capture).not.toHaveBeenCalled();
    expect(packs()).toBe(2);

    packState = 1;
    update();
    update();
    update();
    expect(capture.mock.calls).toEqual([[3, 8, 8]]);
    expect(packs()).toBe(3);
    copyState = 1;
    await vi.runAllTimersAsync();
    expect(ripples.heightAt(0.5, 0.5)).toBeCloseTo(1, 3);
    expect(ripples.heightAt(16.5, 16.5)).toBe(0);
    ripples.release();
});
