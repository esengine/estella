// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { worldUnitScale } from '../ecs/worldUnits';
import { Material, materialDeclaresUniform, setRuntimeMaterialUniform } from './material';
import { renderOrigin } from './renderOrigin';

const PHASE = 'u_vegetationWindPhase';
const FRAME = 'u_vegetationWindFrame';
const TREE_SEED = 'u_treeWindSeedOrigin';
const TAU = 2 * Math.PI;
export const FOLIAGE_GUST_SCALE = 0.02;
export const TREE_GUST_SCALE = 0.002;
// Two spatial waves in cycles per unit give trees different timing without a hash that jumps at cell boundaries.
export const TREE_TIMING_WAVES = [[8191 / 65536, 18427 / 65536], [-21739 / 65536, 13007 / 65536]] as const;

// Gust and flutter offsets at the render origin, followed by the gust's XZ frequencies.
export const VEGETATION_WIND_PARAMS = `#pragma param ${PHASE} vec4 default(0,0,0,0) ui(hidden)
#pragma param ${FRAME} float default(0) ui(hidden)`;

let published = false;

/** Refresh after camera rebasing and before drawing, including previews that don't step a schedule. */
export function updateVegetationWind(): void {
    const { x, z } = renderOrigin();
    const relative = x !== 0 || z !== 0;
    if (!relative && !published) return;
    published = relative;
    const [first, second] = TREE_TIMING_WAVES;
    const seedOrigin = {
        x: (x * first[0] % 1 + z * first[1] % 1) % 1,
        y: (x * second[0] % 1 + z * second[1] % 1) % 1,
    };
    for (const material of Material.materialsDeclaring(PHASE)) {
        const tree = materialDeclaresUniform(material, TREE_SEED);
        if (tree) setRuntimeMaterialUniform(material, TREE_SEED, relative ? seedOrigin : undefined);
        if (!relative) {
            setRuntimeMaterialUniform(material, FRAME, undefined);
            setRuntimeMaterialUniform(material, PHASE, undefined);
            continue;
        }
        const direction = Material.getUniform(material, 'u_windDirection');
        const scale = Material.getUniform(material, 'u_gustScale');
        const angle = (typeof direction === 'number' ? Math.fround(direction) : 40) * Math.PI / 180;
        const defaultScale = (tree ? TREE_GUST_SCALE : FOLIAGE_GUST_SCALE) / worldUnitScale();
        const frequency = Math.fround(typeof scale === 'number' ? scale : defaultScale);
        // Use the same float coefficients on both sides of the split. Keep whole
        // world coordinates out of the shader's phase, including its time term.
        const fx = Math.fround(Math.sin(angle) * frequency);
        const fz = Math.fround(Math.cos(angle) * frequency);
        setRuntimeMaterialUniform(material, PHASE, {
            x: (x * fx % TAU + z * fz % TAU) % TAU,
            y: tree ? 0 : x * Math.fround(0.7) % TAU,
            z: fx,
            w: fz,
        });
        setRuntimeMaterialUniform(material, FRAME, 1);
    }
}
