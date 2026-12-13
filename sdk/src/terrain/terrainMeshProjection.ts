// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { bindGroundHexPhases, bindLayerBlendPhases, bindLayerMacroPhases, bindLayerRepeatPhases } from './groundPhases';
import { DEFAULT_LAYER_FAR_SCALE, LEGACY_TERRAIN_TILES } from './layerSurfaceShader';
import { getResourceManager } from '../wasm/resourceManager';
import { isTextureRef, Material, materialRevision, setRuntimeMaterialUniform, type MaterialData } from '../render/material';
import { deviceGeneration } from '../render/renderer';
import { renderOrigin } from '../render/renderOrigin';
import { textureProjectionPhase } from '../render/textureParams';

const FRAME = 'u_groundMeshFrame';
const ROCK_SIDE = 'u_groundMeshRockZ';
let published = false;
let frame = { x: 0, y: 0, z: 0, generation: -1 };
let projected = new WeakMap<MaterialData, { revision: number; textures: number[]; wraps: number[] }>();

/** Keep the legacy terrain material's textures and colour variation in the mesh's render frame. */
export function updateTerrainMeshProjection(): void {
    const origin = renderOrigin();
    const relative = origin.x !== 0 || origin.y !== 0 || origin.z !== 0;
    if (!relative && !published) return;
    published = relative;
    const resources = getResourceManager();
    const generation = deviceGeneration();
    if (frame.x !== origin.x || frame.y !== origin.y || frame.z !== origin.z || frame.generation !== generation) {
        frame = { x: origin.x, y: origin.y, z: origin.z, generation };
        projected = new WeakMap();
    }
    // Many terrain material instances share their layers. A sampler may change without a material edit.
    const frameWraps = new Map<number, number>();
    const textureWrap = (id: number): number => {
        if (!id) return -1;
        const known = frameWraps.get(id);
        if (known !== undefined) return known;
        const wrap = resources?.getTextureWrap?.(id) ?? -1;
        frameWraps.set(id, wrap);
        return wrap;
    };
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
