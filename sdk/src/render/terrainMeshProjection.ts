// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { bindGroundHexPhases, bindLayerBlendPhases, bindLayerMacroPhases, bindLayerRepeatPhases } from '../terrain/groundPhases';
import { DEFAULT_LAYER_FAR_SCALE, LEGACY_TERRAIN_TILES } from '../terrain/layerSurfaceShader';
import { getResourceManager } from '../wasm/resourceManager';
import { isTextureRef, Material, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';
import { textureRepeatPeriod } from './textureParams';

const FRAME = 'u_groundMeshFrame';
const ROCK_SIDE = 'u_groundMeshRockZ';
let published = false;

function samplerPhase(coordinate: number, tile: number, wrap: number): number {
    const period = textureRepeatPeriod(tile, wrap);
    // A clamped axis retains its absolute coordinate so it still samples the correct edge.
    return (period ? coordinate % period : coordinate) / tile;
}

/** Keep the legacy terrain material's textures and colour variation in the mesh's render frame. */
export function updateTerrainMeshProjection(): void {
    const origin = renderOrigin();
    const relative = origin.x !== 0 || origin.y !== 0 || origin.z !== 0;
    if (!relative && !published) return;
    published = relative;
    for (const material of Material.materialsDeclaring(FRAME)) {
        const pages = Material.getUniform(material, 'u_terrainPages');
        const rebased = relative && !(typeof pages === 'number' && pages > 0.5);
        // Paged terrain binds its own phases in each patch's local frame.
        if (!rebased && Material.getUniform(material, FRAME) !== 1) continue;
        const tiles = LEGACY_TERRAIN_TILES.map((fallback, layer) => {
            const tile = Material.getUniform(material, `u_tile${layer}`);
            return typeof tile === 'number' ? tile : fallback;
        });
        const write = rebased ? setRuntimeMaterialUniform
            : (handle: number, name: string) => setRuntimeMaterialUniform(handle, name, undefined);
        const resources = getResourceManager();
        const wraps = tiles.map((_, layer) => {
            const texture = Material.getUniform(material, `u_layer${layer}`);
            return texture && isTextureRef(texture) ? resources?.getTextureWrap?.(texture.textureId) ?? -1 : -1;
        });
        const scale = Material.getUniform(material, 'u_farScale');
        const farScale = typeof scale === 'number' ? scale : DEFAULT_LAYER_FAR_SCALE;
        // Top uses X for S and Z for T. Both rock walls use Y for T, and the X-facing wall uses Z for S.
        bindLayerRepeatPhases(material, origin, tiles, farScale, write, (coordinate, tile, axis, layer) =>
            samplerPhase(coordinate, tile, axis === 0 ? wraps[layer]! & 3 : wraps[layer]! >> 2));
        setRuntimeMaterialUniform(material, ROCK_SIDE, rebased ? samplerPhase(origin.z, Math.fround(tiles[3]!), wraps[3]! & 3) : undefined);
        bindGroundHexPhases(material, origin, tiles, write);
        bindLayerBlendPhases(material, origin, tiles, true, write);
        bindLayerMacroPhases(material, origin, tiles, write);
        setRuntimeMaterialUniform(material, FRAME, rebased ? 1 : undefined);
    }
}
