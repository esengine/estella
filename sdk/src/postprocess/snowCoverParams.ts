// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

export const SNOW_GRAIN_DEFAULT = 120;
export const SNOW_GRAIN_MIN = 0.0001;
export const SNOW_GRAIN_LAYERS = [
    { scale: 1, weight: 0.6, offset: 0 },
    { scale: 0.43, weight: 0.28, offset: 3.7 },
    { scale: 0.19, weight: 0.12, offset: 9.1 },
] as const;

export function snowGrainPhaseParam(layer: number, axis: 'X' | 'Z'): string {
    return `u_snowDriftPhase${layer}${axis}`;
}
