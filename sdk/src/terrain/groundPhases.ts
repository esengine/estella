// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Material } from '../render/material';
import type { Vec3 } from '../types';
import {
    DEFAULT_LAYER_FAR_SCALE, GROUND_HEX_BLOCK, GROUND_HEX_X, GROUND_NOISE_PERIOD,
    LAYER_HEX_FIELDS, LAYER_REPEAT_AXES, LAYER_REPEAT_BANDS, STRATA_DETAIL_SCALE,
    layerBlendFields, layerMacroFields, legacyLayerBlendFields,
} from './layerSurfaceShader';

type NoiseField = (typeof layerBlendFields)[number] | (typeof layerMacroFields)[number];
type WritePhase = (material: number, name: string, phase: { x: number; y: number; z: number; w: number }) => void;
type RepeatPhase = (coordinate: number, period: number, axis: number, layer: number) => number;
const HEX_BLOCK_PERIOD = 2 ** 32 / GROUND_HEX_BLOCK;

function signedHexBlock(block: number): number {
    return block - Math.floor((block + HEX_BLOCK_PERIOD / 2) / HEX_BLOCK_PERIOD) * HEX_BLOCK_PERIOD;
}

function bindPackedPhases(material: number, uniform: string, phases: readonly number[], write: WritePhase): void {
    for (let i = 0; i < phases.length; i += 4) {
        const [x = 0, y = 0, z = 0, w = 0] = phases.slice(i, i + 4);
        write(material, `${uniform}${i / 4}`, { x, y, z, w });
    }
}

/** Keep the fraction of each world-anchored texture period before narrowing the coordinates to floats. */
export function bindLayerRepeatPhases(
    material: number, origin: Vec3, tiles: readonly number[], farScale = DEFAULT_LAYER_FAR_SCALE,
    write: WritePhase = Material.setUniform, phase: RepeatPhase = (coordinate, period) => (coordinate % period) / period,
): void {
    const near = tiles.map(Math.fround);
    const wide = near.map(tile => Math.fround(tile * Math.fround(farScale)));
    for (const [axis, coordinate] of [origin.x, origin.y, origin.z].entries()) {
        for (const [band, periods] of [near, wide].entries()) {
            const phases = periods.map((period, layer) => phase(coordinate, period, axis, layer));
            bindPackedPhases(material, `u_ground${LAYER_REPEAT_BANDS[band]}${LAYER_REPEAT_AXES[axis]}`, phases, write);
        }
    }
}

export function bindGroundHexPhases(material: number, origin: Vec3, tiles: readonly number[], write: WritePhase = Material.setUniform): void {
    const phases = tiles.map(value => {
        const tile = Math.fround(value);
        const x = (origin.x * GROUND_HEX_X - origin.z * 2) / tile;
        const z = origin.z * 4 / tile;
        // Use blocks to carry the integer cell across the float uniform boundary.
        const blockX = Math.floor(x / GROUND_HEX_BLOCK), blockZ = Math.floor(z / GROUND_HEX_BLOCK);
        // The hash already operates modulo 2^32. Fold the blocks while they can still be represented exactly.
        const hashX = signedHexBlock(blockX), hashZ = signedHexBlock(blockZ);
        return [hashX, hashZ, x - blockX * GROUND_HEX_BLOCK, z - blockZ * GROUND_HEX_BLOCK,
            Number(hashX !== blockX || hashZ !== blockZ)];
    });
    for (const [field, name] of LAYER_HEX_FIELDS.entries()) {
        bindPackedPhases(material, `u_groundHex${name}`, phases.map(phase => phase[field]), write);
    }
}

function groundNoisePhase(coordinate: number, span: number): number {
    const period = span * GROUND_NOISE_PERIOD;
    // Center the remainder to retain precision near either side of world zero.
    return (coordinate - Math.round(coordinate / period) * period) / span;
}

function bindNoisePhases(material: number, origin: Vec3, tiles: readonly number[], fields: readonly NoiseField[], write: WritePhase): void {
    for (const { axis, span, name } of fields) {
        const coordinate = axis === 'X' ? origin.x : origin.z;
        const phases = tiles.map(tile => groundNoisePhase(coordinate, Math.fround(Math.fround(tile) * Math.fround(span))));
        bindPackedPhases(material, name, phases, write);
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
