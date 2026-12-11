// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { getResourceManager } from '../wasm/resourceManager';
import { isTextureRef, Material, setRuntimeMaterialUniform, type MaterialData } from './material';
import { renderOrigin } from './renderOrigin';
import { TextureWrap, textureProjectionPhase } from './textureParams';

export const VOXEL_BASE_PHASE = 'u_voxelPhaseS0';
const baseTextures = new WeakMap<MaterialData, number>();
let published = false;

/** The base texture comes from the mesh, while the other layers are material parameters. */
export function bindVoxelBaseTexture(material: number, texture: number): void {
    const data = Material.get(material);
    if (data) baseTextures.set(data, texture);
}

/** Preserve each sampler axis's world-space phase before narrowing the coordinates for the GPU. */
export function updateVoxelTextureProjection(): void {
    const { x, y, z } = renderOrigin();
    const relative = x !== 0 || y !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    const resources = getResourceManager();
    const fallback = TextureWrap.MirroredRepeat | (TextureWrap.MirroredRepeat << 2);
    for (const material of Material.materialsDeclaring(VOXEL_BASE_PHASE)) {
        const size = Material.getUniform(material, 'u_voxelTile');
        const tile = Math.fround(typeof size === 'number' ? size : 8);
        const usePhase = relative && tile > 0 && Number.isFinite(tile);
        const data = Material.get(material);
        for (let layer = 0; layer < 4; layer++) {
            const map = layer > 0 ? Material.getUniform(material, `u_voxelMap${layer}`) : undefined;
            const texture = layer === 0 && data ? baseTextures.get(data) : (map && isTextureRef(map) ? map.textureId : undefined);
            const wrap = usePhase && texture ? resources?.getTextureWrap?.(texture) ?? -1 : -1;
            // A two-tile period also works for regular repeat when there is no sampler metadata.
            const mode = wrap >= 0 ? wrap : fallback;
            const phase = (axis: number) => usePhase ? {
                x: textureProjectionPhase(x, tile, axis),
                y: textureProjectionPhase(y, tile, axis),
                z: textureProjectionPhase(z, tile, axis),
            } : undefined;
            setRuntimeMaterialUniform(material, `u_voxelPhaseS${layer}`, phase(mode & 3));
            setRuntimeMaterialUniform(material, `u_voxelPhaseT${layer}`, phase(mode >> 2));
        }
    }
}
