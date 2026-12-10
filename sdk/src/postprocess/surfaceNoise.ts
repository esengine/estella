// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

interface SurfaceNoise {
    phase: string;
    size: string;
    defaultSize: number;
    minSize: number;
    layers: readonly { scale: number; weight: number; offset: number }[];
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

export const SURFACE_NOISE_FIELDS = [SNOW_DRIFT_NOISE, PUDDLE_NOISE, WET_SPOT_NOISE];

export function surfaceNoisePhaseParam(field: SurfaceNoise, layer: number, axis: 'X' | 'Z'): string {
    return `${field.phase}${layer}${axis}`;
}

export function surfaceNoiseParams(field: SurfaceNoise): string {
    return field.layers.flatMap((_, i) => (['X', 'Z'] as const).map(axis =>
        `#pragma param ${surfaceNoisePhaseParam(field, i, axis)} float default(0) ui(hidden)`)).join('\n');
}

function glslFloat(value: number): string {
    return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

export function surfaceNoiseGlsl(field: SurfaceNoise, position: string): string {
    return field.layers.map(({ scale, weight, offset }, i) => {
        const cell = `max(${field.size}, ${glslFloat(field.minSize)}) * ${glslFloat(scale)}`;
        const phase = `vec2(${surfaceNoisePhaseParam(field, i, 'X')}, ${surfaceNoisePhaseParam(field, i, 'Z')})`;
        return `periodicNoise2d(${position} / (${cell}) + ${phase} + ${glslFloat(offset)}) * ${weight}`;
    }).join('\n        + ');
}
