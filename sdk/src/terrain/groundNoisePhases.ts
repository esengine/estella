// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Material } from '../render/material';
import type { Vec3 } from '../types';
import { GROUND_NOISE_PERIOD, layerBlendFields, layerMacroFields, legacyLayerBlendFields, STRATA_DETAIL_SCALE } from './layerSurfaceShader';

type NoiseField = (typeof layerBlendFields)[number] | (typeof layerMacroFields)[number];
type WritePhase = (material: number, name: string, phase: { x: number; y: number; z: number; w: number }) => void;

function groundNoisePhase(coordinate: number, span: number): number {
    const period = span * GROUND_NOISE_PERIOD;
    // Center the remainder to retain precision near either side of world zero.
    return (coordinate - Math.round(coordinate / period) * period) / span;
}

function bindNoisePhases(material: number, origin: Vec3, tiles: readonly number[], fields: readonly NoiseField[], write: WritePhase): void {
    for (const { axis, span, name } of fields) {
        const coordinate = axis === 'X' ? origin.x : origin.z;
        const phases = tiles.map(tile => groundNoisePhase(coordinate, Math.fround(Math.fround(tile) * Math.fround(span))));
        for (let i = 0; i < phases.length; i += 4) {
            const [x = 0, y = 0, z = 0, w = 0] = phases.slice(i, i + 4);
            write(material, `${name}${i / 4}`, { x, y, z, w });
        }
    }
}

export function bindLayerBlendPhases(material: number, origin: Vec3, tiles: readonly number[], legacy: boolean, write: WritePhase = Material.setUniform): void {
    bindNoisePhases(material, origin, tiles, legacy ? legacyLayerBlendFields : layerBlendFields, write);
}

export function bindLayerMacroPhases(material: number, origin: Vec3, tiles: readonly number[], write: WritePhase = Material.setUniform): void {
    bindNoisePhases(material, origin, tiles, layerMacroFields, write);
}

export function bindStrataWarpPhase(material: number, origin: Vec3, span: number): void {
    const detail = Math.fround(span * Math.fround(STRATA_DETAIL_SCALE));
    Material.setUniform(material, 'u_strataPhase', {
        x: groundNoisePhase(origin.x, span), y: groundNoisePhase(origin.z, span),
        z: groundNoisePhase(origin.x, detail), w: groundNoisePhase(origin.z, detail),
    });
}
