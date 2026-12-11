// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

interface SurfaceNoise {
    phase: string;
    size: string;
    defaultSize: number;
    minSize: number;
    plane?: 'xy';
    layers: readonly { scale: number; weight: number; offset: number | readonly [number, number] }[];
}

export const SNOW_DRIFT_NOISE: SurfaceNoise = {
    phase: 'u_snowDriftPhase', size: 'u_grainScale', defaultSize: 120, minSize: 0.0001,
    layers: [
        { scale: 1, weight: 0.6, offset: 0 },
        { scale: 0.43, weight: 0.28, offset: 3.7 },
        { scale: 0.19, weight: 0.12, offset: 9.1 },
    ],
};

export const PUDDLE_NOISE: SurfaceNoise = {
    phase: 'u_puddlePhase', size: 'u_puddleScale', defaultSize: 350, minSize: 1,
    layers: [
        { scale: 1, weight: 0.55, offset: 0 },
        { scale: 1 / 2.3, weight: 0.3, offset: 17 },
        { scale: 1 / 5.1, weight: 0.15, offset: 41 },
    ],
};

export const WET_SPOT_NOISE: SurfaceNoise = {
    phase: 'u_wetSpotPhase', size: 'u_wetMapMetre', defaultSize: 100, minSize: 0.0001,
    layers: [
        { scale: 0.04, weight: 0.75, offset: 0 },
        { scale: 0.32, weight: 0.25, offset: 7 },
    ],
};

export const MIST_WARP_SCALE = 0.6;
export const MIST_BANK_NOISE: SurfaceNoise = {
    phase: 'u_mistBankPhase', size: 'u_scale', defaultSize: 520, minSize: 1, plane: 'xy',
    layers: [
        { scale: 1, weight: 4 / 7, offset: 0 },
        { scale: 1 / 2.03, weight: 2 / 7, offset: [17.3, 9.1] },
        { scale: 1 / (2.03 * 2.03), weight: 1 / 7, offset: [52.419, 27.573] },
    ],
};

export const MIST_WARP_NOISE: SurfaceNoise = {
    ...MIST_BANK_NOISE,
    phase: 'u_mistWarpPhase',
    layers: MIST_BANK_NOISE.layers.map(layer => ({ ...layer, scale: layer.scale / MIST_WARP_SCALE })),
};

export const SURFACE_NOISE_FIELDS = [SNOW_DRIFT_NOISE, PUDDLE_NOISE, WET_SPOT_NOISE, MIST_BANK_NOISE, MIST_WARP_NOISE];

export function surfaceNoisePhaseParam(field: SurfaceNoise, layer: number, axis: 0 | 1): string {
    const axes = field.plane === 'xy' ? 'XY' : 'XZ';
    return `${field.phase}${layer}${axes[axis]}`;
}

export function surfaceNoiseParams(field: SurfaceNoise): string {
    return field.layers.flatMap((_, i) => ([0, 1] as const).map(axis =>
        `#pragma param ${surfaceNoisePhaseParam(field, i, axis)} float default(0) ui(hidden)`)).join('\n');
}

function glslFloat(value: number): string {
    return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

export function surfaceNoiseGlsl(field: SurfaceNoise, position: string): string {
    return field.layers.map(({ scale, weight, offset }, i) => {
        const cell = `max(${field.size}, ${glslFloat(field.minSize)}) * ${glslFloat(scale)}`;
        const phase = `vec2(${surfaceNoisePhaseParam(field, i, 0)}, ${surfaceNoisePhaseParam(field, i, 1)})`;
        const bias = typeof offset === 'number' ? glslFloat(offset) : `vec2(${offset.map(glslFloat).join(', ')})`;
        return `periodicNoise2d(${position} / (${cell}) + ${phase} + ${bias}) * ${weight}`;
    }).join('\n        + ');
}
