// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, expect, it, vi } from 'vitest';
import { setRuntimeMaterialUniform } from '../src/render/material';
import { followRenderOrigin, resetRenderOrigin, setRenderOriginStep } from '../src/render/renderOrigin';
import { TextureWrap } from '../src/render/textureParams';
import { bindVoxelBaseTexture, updateVoxelTextureProjection } from '../src/render/voxelTextureProjection';
import { getResourceManager } from '../src/wasm/resourceManager';

vi.mock('../src/render/material', () => {
    const material = {};
    return {
        Material: {
            get: () => material,
            materialsDeclaring: () => [1],
            getUniform: (_: number, name: string) => {
                if (name === 'u_voxelTile') return 3;
                if (name === 'u_voxelMap1') return { textureId: 17 };
                return undefined;
            },
        },
        isTextureRef: (value: unknown) => typeof value === 'object' && value !== null && 'textureId' in value,
        setRuntimeMaterialUniform: vi.fn(),
    };
});
vi.mock('../src/wasm/resourceManager', () => ({ getResourceManager: vi.fn() }));

afterEach(() => {
    resetRenderOrigin();
    updateVoxelTextureProjection();
    vi.clearAllMocks();
});

it('keeps base and material texture phases independent as wraps and render origins change', () => {
    const getTextureWrap = vi.fn((texture: number) => texture === 17
        ? TextureWrap.ClampToEdge | (TextureWrap.Repeat << 2)
        : TextureWrap.Repeat | (TextureWrap.MirroredRepeat << 2));
    vi.mocked(getResourceManager).mockReturnValue({ getTextureWrap } as unknown as ReturnType<typeof getResourceManager>);
    bindVoxelBaseTexture(1, 11);
    const world = 3 * 2 ** 26;
    setRenderOriginStep(1);
    followRenderOrigin(world + 4, -world - 4, world + 3);
    updateVoxelTextureProjection();
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_voxelPhaseS0', { x: 1 / 3, y: -1 / 3, z: 0 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_voxelPhaseT0', { x: 4 / 3, y: -4 / 3, z: 1 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_voxelPhaseS1', {
        x: (world + 4) / 3, y: (-world - 4) / 3, z: (world + 3) / 3,
    });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_voxelPhaseT1', { x: 1 / 3, y: -1 / 3, z: 0 });

    getTextureWrap.mockReturnValue(TextureWrap.Repeat);
    followRenderOrigin(world + 8, -world - 4, world + 3);
    updateVoxelTextureProjection();
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_voxelPhaseT0', { x: 2 / 3, y: -1 / 3, z: 0 });

    setRenderOriginStep(0);
    updateVoxelTextureProjection();
    expect(vi.mocked(setRuntimeMaterialUniform).mock.calls.slice(-8).every(call => call[2] === undefined)).toBe(true);
});
