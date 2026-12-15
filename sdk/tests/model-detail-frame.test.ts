// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, expect, it, vi } from 'vitest';
import { setRuntimeMaterialUniform } from '../src/render/material';
import { updateGroundBlendProjection } from '../src/render/groundBlendProjection';
import { updateModelDetailProjection } from '../src/render/modelDetail';
import { followRenderOrigin, resetRenderOrigin, setRenderOriginStep } from '../src/render/renderOrigin';
import { getResourceManager } from '../src/wasm/resourceManager';

vi.mock('../src/render/material', () => ({
    isTextureRef: (value: unknown) => typeof value === 'object' && value !== null,
    Material: {
        materialsDeclaring: () => [1],
        getUniform: (_handle: number, name: string) => name === 'u_detailSize' || name === 'u_layer2Tile' ? 3 : { textureId: 17 },
    },
    setRuntimeMaterialUniform: vi.fn(),
}));
vi.mock('../src/wasm/resourceManager', () => ({ getResourceManager: vi.fn() }));

afterEach(() => {
    resetRenderOrigin();
    updateGroundBlendProjection();
    updateModelDetailProjection();
    vi.clearAllMocks();
});

it('preserves mirror parity independently of a repeated or clamped axis', () => {
    const getTextureWrap = vi.fn().mockReturnValue(2 << 2); // Repeat S, mirror T.
    vi.mocked(getResourceManager).mockReturnValue({ getTextureWrap } as unknown as ReturnType<typeof getResourceManager>);
    const far = 3 * 2 ** 26;
    setRenderOriginStep(1);
    followRenderOrigin(far + 4, -far - 4, far + 3);
    updateModelDetailProjection();

    expect(getTextureWrap).toHaveBeenCalledWith(17);
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_modelDetailPhaseS', { x: 1 / 3, y: -1 / 3, z: 0, w: 1 });
    expect(setRuntimeMaterialUniform).toHaveBeenCalledWith(1, 'u_modelDetailPhaseT', { x: 4 / 3, y: -4 / 3, z: 1, w: 1 });

    getTextureWrap.mockReturnValue(1 | (2 << 2)); // Clamp S on the same material.
    updateModelDetailProjection();
    expect(setRuntimeMaterialUniform).toHaveBeenLastCalledWith(1, 'u_modelDetailPhaseT', { x: 4 / 3, y: -4 / 3, z: 1, w: 1 });
    expect(setRuntimeMaterialUniform).toHaveBeenNthCalledWith(3, 1, 'u_modelDetailPhaseS', undefined);
});

it('keeps both projections of world Y when Ground Blend moves across a planet', () => {
    const getTextureWrap = vi.fn().mockReturnValue(2 << 2);
    vi.mocked(getResourceManager).mockReturnValue({ getTextureWrap } as unknown as ReturnType<typeof getResourceManager>);
    const far = 3 * 2 ** 26;
    setRenderOriginStep(1);
    followRenderOrigin(far + 4, -far - 4, far + 3);
    updateGroundBlendProjection();

    // X-facing surfaces use Y as S (repeat) and Z-facing surfaces use it as T (mirror).
    expect(getTextureWrap).toHaveBeenCalledWith(17);
    expect(setRuntimeMaterialUniform).toHaveBeenLastCalledWith(1, 'u_groundBlendLayerPhase',
        { x: 1 / 3, y: -1 / 3, z: 1, w: -4 / 3 });

    getTextureWrap.mockReturnValue(2 | (1 << 2));
    updateGroundBlendProjection();
    expect(setRuntimeMaterialUniform).toHaveBeenLastCalledWith(1, 'u_groundBlendLayerPhase',
        { x: 4 / 3, y: -4 / 3, z: (far + 3) / 3, w: (-far - 4) / 3 });
    resetRenderOrigin();
    updateGroundBlendProjection();
    expect(setRuntimeMaterialUniform).toHaveBeenLastCalledWith(1, 'u_groundBlendLayerPhase', undefined);
});
