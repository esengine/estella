// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** A stable lattice value shared by heightfields, infinite ground and world fields. */
export function hash2(x: number, y: number, seed: number): number {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967295;
}

export interface NoiseSlope { x: number; y: number }

/** Value noise in [0, 1]. Only a slope or erosion query needs the derivatives. */
export function noiseValue(x: number, y: number, seed: number, slope?: NoiseSlope): number {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
    const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
    const k1 = b - a, k2 = c - a, k3 = a - b - c + d;
    if (slope) {
        slope.x = (k1 + k3 * sy) * (6 * fx * (1 - fx));
        slope.y = (k2 + k3 * sx) * (6 * fy * (1 - fy));
    }
    return a + k1 * sx + k2 * sy + k3 * sx * sy;
}
