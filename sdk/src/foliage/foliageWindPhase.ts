// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { App } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { worldUnitScale } from '../ecs/worldUnits';
import { Material, setRuntimeMaterialUniform } from '../render/material';
import { onRenderOriginPushed, renderOrigin } from '../render/renderOrigin';

const PHASE = 'u_foliageWindPhase';
const FRAME = 'u_foliageWindFrame';
const TAU = 2 * Math.PI;

export function installFoliageWindPhase(app: App): () => void {
    let rebased = false;
    const publish = (): void => {
        const { x, z } = renderOrigin();
        const relative = x !== 0 || z !== 0;
        if (!relative && !rebased) return;
        rebased = relative;
        for (const material of Material.materialsDeclaring(PHASE)) {
            if (!relative) {
                setRuntimeMaterialUniform(material, FRAME, undefined);
                setRuntimeMaterialUniform(material, PHASE, undefined);
                continue;
            }
            const direction = Material.getUniform(material, 'u_windDirection');
            const scale = Material.getUniform(material, 'u_gustScale');
            const angle = (typeof direction === 'number' ? Math.fround(direction) : 40) * Math.PI / 180;
            const frequency = Math.fround(typeof scale === 'number' ? scale : 0.02 / worldUnitScale());
            // Use the same float coefficients on both sides of the split. Keep whole
            // world coordinates out of the shader's phase, including its time term.
            const fx = Math.fround(Math.sin(angle) * frequency);
            const fz = Math.fround(Math.cos(angle) * frequency);
            setRuntimeMaterialUniform(material, PHASE, {
                x: (x * fx % TAU + z * fz % TAU) % TAU,
                y: x * Math.fround(0.7) % TAU,
                z: fx,
                w: fz,
            });
            setRuntimeMaterialUniform(material, FRAME, 1);
        }
    };
    const stop = onRenderOriginPushed(app.world, publish);
    app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([], publish, { name: 'FoliageWindPhaseSystem' }));
    return () => {
        stop();
        if (!rebased) return;
        for (const material of Material.materialsDeclaring(PHASE)) {
            setRuntimeMaterialUniform(material, FRAME, undefined);
            setRuntimeMaterialUniform(material, PHASE, undefined);
        }
    };
}
