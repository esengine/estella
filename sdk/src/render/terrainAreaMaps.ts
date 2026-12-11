// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { isTextureRef, Material, materialDeclaresUniform, packUniformFloats, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';

const FRAME = 'u_colorMapRenderCorner';
const COMPONENT_AREA = 'u_componentMapRenderArea';
let published = false;

/** Place authored rectangles and terrain bounds in the same frame as the mesh vertices. */
export function updateTerrainAreaMaps(): void {
    const { x, z } = renderOrigin();
    const relative = x !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    for (const material of Material.materialsDeclaring(FRAME)) {
        const componentArea = materialDeclaresUniform(material, COMPONENT_AREA);
        const pages = Material.getUniform(material, 'u_terrainPages');
        if (!relative || (typeof pages === 'number' && pages > 0.5)) {
            setRuntimeMaterialUniform(material, FRAME, undefined);
            if (componentArea) setRuntimeMaterialUniform(material, COMPONENT_AREA, undefined);
            continue;
        }
        const color = Material.getUniform(material, 'u_colorMapStrength');
        const occlusion = Material.getUniform(material, 'u_occlusionStrength');
        const horizon = Material.getUniform(material, 'u_horizonShadow');
        if (![color, occlusion, horizon].some(value => typeof value === 'number' && value > 0)) {
            setRuntimeMaterialUniform(material, FRAME, undefined);
            if (componentArea) setRuntimeMaterialUniform(material, COMPONENT_AREA, undefined);
            continue;
        }
        const originValue = Material.getUniform(material, 'u_terrainOrigin');
        const areaValue = Material.getUniform(material, 'u_colorMapArea');
        const origin = originValue !== undefined && !isTextureRef(originValue) ? packUniformFloats(originValue) : undefined;
        const area = areaValue !== undefined && !isTextureRef(areaValue) ? packUniformFloats(areaValue) : undefined;
        const relativeX = (origin?.[1] ?? 0) - x, relativeZ = (origin?.[3] ?? 0) - z;
        setRuntimeMaterialUniform(material, FRAME, {
            x: relativeX + (area?.[1] ?? 0),
            y: relativeZ + (area?.[2] ?? 0),
            z: 1,
        });
        if (componentArea) {
            const flags = Material.getUniform(material, 'u_componentAreaMaps');
            const boundsValue = Material.getUniform(material, 'u_terrainBounds');
            const components = flags !== undefined && !isTextureRef(flags) ? packUniformFloats(flags) : undefined;
            const bounds = boundsValue !== undefined && !isTextureRef(boundsValue) ? packUniformFloats(boundsValue) : undefined;
            const minX = bounds?.[1] ?? -1e9, minZ = bounds?.[2] ?? -1e9;
            // Subtract the edges before they are packed into float32 uniforms.
            setRuntimeMaterialUniform(material, COMPONENT_AREA, components && (components[1] > 0.5 || components[2] > 0.5)
                ? { x: relativeX + minX, y: relativeZ + minZ, z: (bounds?.[3] ?? 1e9) - minX, w: (bounds?.[4] ?? 1e9) - minZ }
                : undefined);
        }
    }
}
