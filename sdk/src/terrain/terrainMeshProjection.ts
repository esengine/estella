// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { bindGroundHexPhases, bindLayerBlendPhases, bindLayerMacroPhases, bindLayerRepeatPhases } from './groundPhases';
import { DEFAULT_LAYER_FAR_SCALE, LEGACY_TERRAIN_TILES } from './layerSurfaceShader';
import { isTextureRef, Material, materialRevision, setRuntimeMaterialUniform, type MaterialData } from '../render/material';
import { DeviceSource } from '../render/deviceSource';
import { Derived, readSource } from '../render/derivedState';
import { renderOrigin } from '../render/renderOrigin';
import { projectionTextureWrap, textureProjectionPhase } from '../render/textureParams';

const FRAME = 'u_groundMeshFrame';
const ROCK_SIDE = 'u_groundMeshRockZ';
let published = false;
// What each material was given, which holds for one render origin on one device.
const projections = new Derived(() => {
    renderOrigin();
    readSource(DeviceSource);
    return new WeakMap<MaterialData, { revision: number; textures: number[]; wraps: number[] }>();
});

/** Keep the legacy terrain material's textures and colour variation in the mesh's render frame. */
export function updateTerrainMeshProjection(): void {
    const origin = renderOrigin();
    const relative = origin.x !== 0 || origin.y !== 0 || origin.z !== 0;
    if (!relative && !published) return;
    published = relative;
    const textureWrap = projectionTextureWrap();
    const projected = projections.get();
    for (const material of Material.materialsDeclaring(FRAME)) {
        const data = Material.get(material);
        if (!data) continue;
        const last = projected.get(data);
        if (relative && data.pushed_ && last?.revision === materialRevision(material)
            && last.textures.every((texture, layer) => textureWrap(texture) === last.wraps[layer])) continue;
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
        const textures = tiles.map((_, layer) => {
            const texture = Material.getUniform(material, `u_layer${layer}`);
            return texture && isTextureRef(texture) ? texture.textureId : 0;
        });
        const wraps = textures.map(textureWrap);
        const scale = Material.getUniform(material, 'u_farScale');
        const farScale = typeof scale === 'number' ? scale : DEFAULT_LAYER_FAR_SCALE;
        // Top uses X for S and Z for T. Both rock walls use Y for T, and the X-facing wall uses Z for S.
        bindLayerRepeatPhases(material, origin, tiles, farScale, write, (coordinate, tile, axis, layer) =>
            textureProjectionPhase(coordinate, tile, axis === 0 ? wraps[layer]! & 3 : wraps[layer]! >> 2));
        setRuntimeMaterialUniform(material, ROCK_SIDE,
            rebased ? textureProjectionPhase(origin.z, Math.fround(tiles[3]!), wraps[3]! & 3) : undefined);
        bindGroundHexPhases(material, origin, tiles, write);
        bindLayerBlendPhases(material, origin, tiles, true, write);
        bindLayerMacroPhases(material, origin, tiles, write);
        setRuntimeMaterialUniform(material, FRAME, rebased ? 1 : undefined);
        if (rebased) projected.set(data, { revision: materialRevision(material), textures, wraps });
        else projected.delete(data);
    }
}
