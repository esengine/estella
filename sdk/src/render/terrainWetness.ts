// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Material, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';

const BIAS = 'u_terrainWetLevelBias';
let published = false;

/** Recover the fractions lost when the shader's world heights are rounded to floats. */
export function updateTerrainWetness(): void {
    const { y } = renderOrigin();
    const relative = y !== 0;
    if (!relative && !published) return;
    published = relative;
    const originFraction = y - Math.fround(y);
    for (const material of Material.materialsDeclaring(BIAS)) {
        const level = Material.getUniform(material, 'u_wetLevel');
        const waterline = typeof level === 'number' ? level : 0;
        setRuntimeMaterialUniform(material, BIAS,
            relative ? (waterline - Math.fround(waterline)) - originFraction : undefined);
    }
}
