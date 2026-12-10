// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { isTextureRef, Material, packUniformFloats, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';

const FRAME = 'u_colorMapRenderCorner';
let published = false;

/** Place a mesh's authored area map in the same frame as its vertices. */
export function updateTerrainAreaMaps(): void {
    const { x, z } = renderOrigin();
    const relative = x !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    for (const material of Material.materialsDeclaring(FRAME)) {
        const pages = Material.getUniform(material, 'u_terrainPages');
        if (!relative || (typeof pages === 'number' && pages > 0.5)) {
            setRuntimeMaterialUniform(material, FRAME, undefined);
            continue;
        }
        const color = Material.getUniform(material, 'u_colorMapStrength');
        const occlusion = Material.getUniform(material, 'u_occlusionStrength');
        const horizon = Material.getUniform(material, 'u_horizonShadow');
        if (![color, occlusion, horizon].some(value => typeof value === 'number' && value > 0)) {
            setRuntimeMaterialUniform(material, FRAME, undefined);
            continue;
        }
        const originValue = Material.getUniform(material, 'u_terrainOrigin');
        const areaValue = Material.getUniform(material, 'u_colorMapArea');
        const origin = originValue !== undefined && !isTextureRef(originValue) ? packUniformFloats(originValue) : undefined;
        const area = areaValue !== undefined && !isTextureRef(areaValue) ? packUniformFloats(areaValue) : undefined;
        setRuntimeMaterialUniform(material, FRAME, {
            x: ((origin?.[1] ?? 0) - x) + (area?.[1] ?? 0),
            y: ((origin?.[3] ?? 0) - z) + (area?.[2] ?? 0),
            z: 1,
        });
    }
}
