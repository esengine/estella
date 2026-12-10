// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { getResourceManager } from '../wasm/resourceManager';
import { GROUND_BLEND_NOISE_CELLS } from './groundBlendShader';
import { isTextureRef, Material, setRuntimeMaterialUniform } from './material';
import { periodicRenderPhase, renderOrigin } from './renderOrigin';
import { textureProjectionPhase } from './textureParams';

const NOISE = 'u_groundBlendNoisePhase';
const LAYER = 'u_groundBlendLayerPhase';
let published = false;

/** Keep the seam noise and world-tiled second layer fixed while the camera changes render origin. */
export function updateGroundBlendProjection(): void {
    const { x, z } = renderOrigin();
    const relative = x !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    const resources = getResourceManager();
    for (const material of Material.materialsDeclaring(NOISE)) {
        const authoredScale = Material.getUniform(material, 'u_blendNoiseScale');
        const noiseSize = Math.max(Math.fround(0.01), Math.fround(typeof authoredScale === 'number' ? authoredScale : 40));
        setRuntimeMaterialUniform(material, NOISE, relative && Number.isFinite(noiseSize) ? {
            x: periodicRenderPhase(x, noiseSize, GROUND_BLEND_NOISE_CELLS),
            y: periodicRenderPhase(z, noiseSize, GROUND_BLEND_NOISE_CELLS),
        } : undefined);

        const size = Material.getUniform(material, 'u_layer2Tile');
        const tile = typeof size === 'number' ? Math.fround(size) : 0;
        const texture = Material.getUniform(material, 'u_layer2');
        const wrap = texture && isTextureRef(texture) ? resources?.getTextureWrap?.(texture.textureId) ?? -1 : -1;
        setRuntimeMaterialUniform(material, LAYER, relative && tile > 0 && Number.isFinite(tile) ? {
            x: textureProjectionPhase(x, tile, wrap & 3),
            y: textureProjectionPhase(z, tile, wrap >> 2),
        } : undefined);
    }
}
