// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { isTextureRef, Material, setRuntimeMaterialUniform } from './material';
import { periodicRenderPhase, renderOrigin } from './renderOrigin';
import { PERIODIC_NOISE2D_CELLS } from './shaderLib';
import { projectionTextureWrap, textureProjectionPhase } from './textureParams';

const NOISE = 'u_groundBlendNoisePhase';
const LAYER = 'u_groundBlendLayerPhase';
let published = false;

/** Keep the seam noise and world-tiled second layer fixed while the camera changes render origin. */
export function updateGroundBlendProjection(): void {
    const { x, y, z } = renderOrigin();
    const relative = x !== 0 || y !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    const textureWrap = projectionTextureWrap();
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
        const tiled = relative && tile > 0 && Number.isFinite(tile);
        const texture = tiled ? Material.getUniform(material, 'u_layer2') : undefined;
        const wrap = texture && isTextureRef(texture) ? textureWrap(texture.textureId) : -1;
        setRuntimeMaterialUniform(material, LAYER, tiled ? {
            x: textureProjectionPhase(x, tile, wrap & 3),
            // World Y is S on an X-facing slope and T on a Z-facing slope. Keep both phases.
            y: textureProjectionPhase(y, tile, wrap & 3),
            z: textureProjectionPhase(z, tile, wrap >> 2),
            w: textureProjectionPhase(y, tile, wrap >> 2),
        } : undefined);
    }
}
