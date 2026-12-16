// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { beforeEach, expect, it, vi } from 'vitest';

const gpu = vi.hoisted(() => ({
    bake: vi.fn(() => 8), project: vi.fn(() => true), bakeState: vi.fn(() => 0),
    wrap: vi.fn(() => 42), releaseTexture: vi.fn(), releaseTarget: vi.fn(), releaseSource: vi.fn(),
    releaseMaterial: vi.fn(), releaseShader: vi.fn(),
}));
vi.mock('../src/render/renderer', () => ({
    deviceGeneration: () => 1,
    Renderer: {
        createRenderTarget: () => 22, getTargetTexture: () => 32,
        bakeMaterial: gpu.bake, projectMaterialBake: gpu.project, bakeState: gpu.bakeState,
        releaseRenderTarget: gpu.releaseTarget,
    },
}));
vi.mock('../src/render/renderTexture', () => ({
    RenderTexture: { create: () => ({ target: 11, texture: 41 }), release: gpu.releaseSource },
}));
vi.mock('../src/render/material', () => ({
    Material: {
        compileShader: () => 5, create: () => 6, setUniform: vi.fn(), getUniforms: () => new Map(), tex: (id: number) => id,
        release: gpu.releaseMaterial, releaseShader: gpu.releaseShader,
    },
}));
vi.mock('../src/wasm/resourceManager', () => ({
    getResourceManager: () => ({ wrapDeviceTexture: gpu.wrap, releaseTexture: gpu.releaseTexture }),
}));

import { WaterOpticalField } from '../src/water/opticalField';
import { setDeviceGenerationReader } from '../src/render/deviceSource';

const update = (field: WaterOpticalField, size = 64) => field.update(1, size, 0, 0, 16, 0, 0, 4, 3, 0.5, 0);

beforeEach(() => {
    vi.clearAllMocks();
    gpu.bakeState.mockReturnValue(0);
    gpu.project.mockReturnValue(true);
    gpu.wrap.mockReturnValue(42);
});

it('keeps a queued optical bake pending until it completes or fails', () => {
    const field = new WaterOpticalField();
    expect(update(field)).toBeNull();
    expect(field.pending).toBe(true);
    expect(update(field)).toBeNull();
    expect(gpu.project).toHaveBeenCalledTimes(1);
    gpu.bakeState.mockReturnValueOnce(1);
    expect(update(field)?.texture).toBe(42);
    gpu.bakeState.mockReturnValueOnce(-1);
    expect(update(field)).toBeNull();
    expect(field.pending).toBe(false);
    expect(gpu.releaseSource).toHaveBeenCalledWith({ target: 11, texture: 41 });
    expect(gpu.releaseTexture).toHaveBeenCalledWith(42);
    expect(update(field)).toBeNull();
    expect(gpu.project).toHaveBeenCalledTimes(2);
});

it('cancels the source bake when the projection cannot be queued', () => {
    const field = new WaterOpticalField();
    gpu.project.mockReturnValue(false);
    expect(update(field)).toBeNull();
    expect(gpu.releaseSource).toHaveBeenCalledWith({ target: 11, texture: 41 });
    expect(gpu.releaseTarget).toHaveBeenCalledWith(22);
    expect(gpu.releaseMaterial).toHaveBeenCalledWith(6);
    expect(gpu.releaseShader).toHaveBeenCalledTimes(2);
    expect(field.pending).toBe(false);
});

it('releases a partial allocation and retries when the atlas size changes', () => {
    const field = new WaterOpticalField();
    gpu.wrap.mockReturnValueOnce(0);
    expect(update(field)).toBeNull();
    expect(gpu.releaseSource).toHaveBeenCalledWith({ target: 11, texture: 41 });
    expect(gpu.releaseTarget).toHaveBeenCalledWith(22);
    expect(update(field)).toBeNull();
    expect(gpu.wrap).toHaveBeenCalledTimes(1);
    expect(update(field, 128)).toBeNull();
    expect(gpu.wrap).toHaveBeenCalledTimes(2);
    expect(field.pending).toBe(true);
});

// The device source reads the generation the mocked renderer reports.
setDeviceGenerationReader(() => 1);
