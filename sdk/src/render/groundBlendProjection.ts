// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { getResourceManager } from '../wasm/resourceManager';
import { isTextureRef, Material, setRuntimeMaterialUniform } from './material';
import { periodicRenderPhase, renderOrigin } from './renderOrigin';
import { PERIODIC_NOISE2D_CELLS } from './shaderLib';
import { textureProjectionPhase } from './textureParams';

const NOISE = 'u_groundBlendNoisePhase';
const LAYER = 'u_groundBlendLayerPhase';
let published = false;

/** Keep the seam noise and world-tiled second layer fixed while the camera changes render origin. */
export function updateGroundBlendProjection(): void {
    const { x, y, z } = renderOrigin();
    const relative = x !== 0 || y !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    const resources = getResourceManager();
    for (const material of Material.materialsDeclaring(NOISE)) {
        const authoredScale = Material.getUniform(material, 'u_blendNoiseScale');
        const noiseSize = Math.max(Math.fround(0.01), Math.fround(typeof authoredScale === 'number' ? authoredScale : 40));
        setRuntimeMaterialUniform(material, NOISE, relative && Number.isFinite(noiseSize) ? {
            x: periodicRenderPhase(x, noiseSize, PERIODIC_NOISE2D_CELLS),
            y: periodicRenderPhase(y, noiseSize, PERIODIC_NOISE2D_CELLS),
            z: periodicRenderPhase(z, noiseSize, PERIODIC_NOISE2D_CELLS),
            w: 0,
        } : undefined);

        const size = Material.getUniform(material, 'u_layer2Tile');
        const tile = typeof size === 'number' ? Math.fround(size) : 0;
        const texture = Material.getUniform(material, 'u_layer2');
        const wrap = texture && isTextureRef(texture) ? resources?.getTextureWrap?.(texture.textureId) ?? -1 : -1;
        setRuntimeMaterialUniform(material, LAYER, relative && tile > 0 && Number.isFinite(tile) ? {
            x: textureProjectionPhase(x, tile, wrap & 3),
            // Read along u on a planet's side that faces x, along v on one that faces z; a texture that repeats both ways has one answer.
            y: textureProjectionPhase(y, tile, wrap & 3),
            z: textureProjectionPhase(z, tile, wrap >> 2),
            w: 0,
        } : undefined);
    }
}
