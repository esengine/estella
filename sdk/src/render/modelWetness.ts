// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { isTextureRef, Material, packUniformFloats, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';

const FRAME = 'u_modelWetFrame';
let published = false;

/** Move the wet mask's authored corner into the same frame as the model's vertices. */
export function updateModelWetness(): void {
    const { x, z } = renderOrigin();
    const relative = x !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    for (const material of Material.materialsDeclaring(FRAME)) {
        const wetness = relative ? Material.getUniform(material, 'u_wetness') : undefined;
        if (typeof wetness !== 'number' || wetness <= 0) {
            setRuntimeMaterialUniform(material, FRAME, undefined);
            continue;
        }
        const origin = Material.getUniform(material, 'u_wetOrigin');
        const packed = origin !== undefined && !isTextureRef(origin) ? packUniformFloats(origin) : undefined;
        setRuntimeMaterialUniform(material, FRAME, { x: (packed?.[1] ?? 0) - x, y: (packed?.[2] ?? 0) - z, z: 1 });
    }
}
