// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { setRuntimeMaterialUniform } from '../src/render/material';
import { TextureWrap } from '../src/render/textureParams';
import { setWaterDetailProjection } from '../src/render/waterDetail';
import { getResourceManager } from '../src/wasm/resourceManager';

vi.mock('../src/render/material', () => {
    const uniforms = new Map([
        ['u_detailTile0', 2], ['u_detailTile1', 4],
        ['u_detailStrength0', 1], ['u_detailStrength1', 1],
    ]);
    return {
        isTextureRef: (value: unknown) => typeof value === 'object' && value !== null && 'textureId' in value,
        materialDeclaresUniform: () => true,
        Material: {
            getUniform: (_material: number, name: string) => name === 'u_detailMap' ? { textureId: 17 } : uniforms.get(name),
        },
        setRuntimeMaterialUniform: vi.fn(),
    };
});
vi.mock('../src/wasm/resourceManager', () => ({ getResourceManager: vi.fn() }));

it('preserves both layer phases and mirror parity while leaving a clamped axis in world space', () => {
    const getTextureWrap = vi.fn().mockReturnValue(TextureWrap.ClampToEdge | (TextureWrap.MirroredRepeat << 2));
    vi.mocked(getResourceManager).mockReturnValue({ getTextureWrap } as ReturnType<typeof getResourceManager>);
    const far = 2 ** 28;
    setWaterDetailProjection(1, far + 1, -far - 3);

    expect(getTextureWrap).toHaveBeenCalledWith(17);
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_waterDetailAnchor', { x: far, y: -far, z: 1, w: -3 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_waterDetailPhase0', { x: 0, y: -1.5, z: 0, w: 1 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_waterDetailPhase1', { x: 0, y: -0.75, z: 0, w: 1 });

    vi.mocked(setRuntimeMaterialUniform).mockClear();
    setWaterDetailProjection(1, 0, 0);
    expect(vi.mocked(setRuntimeMaterialUniform).mock.calls).toEqual([
        [1, 'u_waterDetailPhase0', undefined],
        [1, 'u_waterDetailPhase1', undefined],
        [1, 'u_waterDetailAnchor', undefined],
    ]);
});
