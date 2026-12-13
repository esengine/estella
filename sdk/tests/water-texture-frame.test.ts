// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { setRuntimeMaterialUniform } from '../src/render/material';
import { TextureWrap } from '../src/render/textureParams';
import { setWaterTextureProjection } from '../src/render/waterTiling';
import { getResourceManager } from '../src/wasm/resourceManager';

vi.mock('../src/render/material', () => {
    const uniforms = new Map([
        ['u_detailTile0', 2], ['u_detailTile1', 4],
        ['u_detailStrength0', 1], ['u_detailStrength1', 1],
        ['u_rippleLength', 40 / 3],
        ['u_rippleTile', 3], ['u_rippleFineSize', 0.5], ['u_rippleWideSize', 2], ['u_gustSize', 100],
    ]);
    const textures = new Map([['u_detailMap', { textureId: 17 }], ['u_foamMap', { textureId: 19 }]]);
    return {
        isTextureRef: (value: unknown) => typeof value === 'object' && value !== null && 'textureId' in value,
        materialDeclaresUniform: () => true,
        Material: {
            getUniform: (_material: number, name: string) => textures.get(name) ?? uniforms.get(name),
        },
        setRuntimeMaterialUniform: vi.fn(),
    };
});
vi.mock('../src/wasm/resourceManager', () => ({ getResourceManager: vi.fn() }));

it('preserves water texture and gust phases with independent sampler wraps', () => {
    const getTextureWrap = vi.fn((texture: number) => texture === 17
        ? TextureWrap.ClampToEdge | (TextureWrap.MirroredRepeat << 2)
        : TextureWrap.Repeat | (TextureWrap.ClampToEdge << 2));
    vi.mocked(getResourceManager).mockReturnValue({ getTextureWrap } as unknown as ReturnType<typeof getResourceManager>);
    const far = 2 ** 28;
    setWaterTextureProjection(1, far + 1, -far - 3);

    expect(getTextureWrap).toHaveBeenCalledWith(17);
    expect(getTextureWrap).toHaveBeenCalledWith(19);
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_waterTextureAnchor', { x: far, y: -far, z: 1, w: -3 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_waterDetailPhase0', { x: 0, y: -1.5, z: 0, w: 1 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_waterDetailPhase1', { x: 0, y: -0.75, z: 0, w: 1 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_foamTexturePhase', { x: 2 / 3, y: 0, z: 1, w: 0 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_ripplePhase', { x: 0, y: -0.475, z: 0, w: 0.85 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_rippleWidePhase', { x: 0, y: -1.2375, z: 0, w: 1 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_rippleGustPhase', { x: 4354.57, y: -4354.59, z: 9516.05, w: -9516.05588235294 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_foamBreakupPhase', { x: 7216.0625, y: -7216.1875 });

    vi.mocked(setRuntimeMaterialUniform).mockClear();
    setWaterTextureProjection(1, 0, 0);
    expect(vi.mocked(setRuntimeMaterialUniform).mock.calls).toEqual([
        [1, 'u_waterDetailPhase0', undefined],
        [1, 'u_waterDetailPhase1', undefined],
        [1, 'u_foamTexturePhase', undefined],
        [1, 'u_ripplePhase', undefined],
        [1, 'u_rippleWidePhase', undefined],
        [1, 'u_rippleGustPhase', undefined],
        [1, 'u_foamBreakupPhase', undefined],
        [1, 'u_waterTextureAnchor', undefined],
    ]);
});
