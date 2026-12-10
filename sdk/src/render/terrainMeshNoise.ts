// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { bindLayerBlendPhases, bindLayerMacroPhases } from '../terrain/groundNoisePhases';
import { LEGACY_TERRAIN_TILES } from '../terrain/layerSurfaceShader';
import { Material, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';

const FRAME = 'u_groundNoiseRenderFrame';
let published = false;

/** Keep the legacy terrain material's noise cells stable on non-paged meshes. */
export function updateTerrainMeshNoise(): void {
    const origin = renderOrigin();
    const relative = origin.x !== 0 || origin.z !== 0;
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
        bindLayerBlendPhases(material, origin, tiles, true, write);
        bindLayerMacroPhases(material, origin, tiles, write);
        setRuntimeMaterialUniform(material, FRAME, rebased ? 1 : undefined);
    }
}
