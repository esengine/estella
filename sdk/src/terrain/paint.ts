// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    paint.ts
 * @brief   Which paint a point of ground takes, by how high and how steep it is.
 */
import type { TerrainData } from './terrainPlugin';
import type { Splat } from './source';

const smooth = (a: number, b: number, x: number): number => {
    const t = Math.min(Math.max((x - a) / (b - a || 1e-6), 0), 1);
    return t * t * (3 - 2 * t);
};

const MIN_LEGACY_PAINT_WEIGHT = 0.001;

/** Writes the interpolated weights of one splatmap bank at normalized terrain coordinates. */
export function sampleSplat(out: number[] | Float32Array, offset: number, splat: Splat, u: number, v: number): void {
    const fx = Math.min(Math.max(u, 0), 1) * (splat.width - 1);
    const fy = Math.min(Math.max(v, 0), 1) * (splat.height - 1);
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const px = splat.pixels, topLeft = (y0 * splat.width + x0) * 4;
    if (tx === 0 && ty === 0) {
        for (let c = 0; c < 4; c++) out[offset + c] = px[topLeft + c]! / 255;
        return;
    }
    const x1 = Math.min(x0 + 1, splat.width - 1), y1 = Math.min(y0 + 1, splat.height - 1);
    const topRight = (y0 * splat.width + x1) * 4;
    const bottomLeft = (y1 * splat.width + x0) * 4, bottomRight = (y1 * splat.width + x1) * 4;
    for (let c = 0; c < 4; c++) {
        const top = px[topLeft + c]! * (1 - tx) + px[topRight + c]! * tx;
        const bottom = px[bottomLeft + c]! * (1 - tx) + px[bottomRight + c]! * tx;
        out[offset + c] = (top * (1 - ty) + bottom * ty) / 255;
    }
}

/** Fills the banks present in an initially zeroed layer weight array. */
export function sampleSplatBanks(out: number[] | Float32Array, a: Splat | null, b: Splat | null, u: number, v: number): void {
    if (a) sampleSplat(out, 0, a, u, v);
    if (b) sampleSplat(out, 4, b, u, v);
}

/** Normalizes legacy weight-only maps. A blank sample leaves the ground's procedural paint in place. */
export function normalizeLegacyPaint(weights: number[]): boolean {
    let sum = 0;
    for (const weight of weights) sum += weight;
    if (!(sum > MIN_LEGACY_PAINT_WEIGHT)) return false;
    for (let i = 0; i < weights.length; i++) weights[i] = weights[i]! / sum;
    return true;
}

/** Normalize a stored sample across both banks in place, retaining a blank sample for procedural paint. */
export function normalizeLegacyPaintBanks(first: Float32Array, second: Float32Array | undefined, at: number): boolean {
    let sum = first[at]! + first[at + 1]! + first[at + 2]! + first[at + 3]!;
    if (second) sum = sum + second[at]! + second[at + 1]! + second[at + 2]! + second[at + 3]!;
    if (!(sum > MIN_LEGACY_PAINT_WEIGHT)) return false;
    for (let c = at; c < at + 4; c++) first[c] = first[c]! / sum;
    if (second) for (let c = at; c < at + 4; c++) second[c] = second[c]! / sum;
    return true;
}

/** The weights of grass, dirt, snow and rock at a point of ground, by how high (0 to 1 of the terrain) and how steep it is. */
export function paintWeights(h: number, ny: number, t: Pick<TerrainData, 'rockSlope' | 'dirtHeight' | 'snowHeight'>): [number, number, number, number] {
    const rock = smooth(t.rockSlope - 0.08, t.rockSlope + 0.08, 1 - ny);
    const snow = smooth(t.snowHeight - 0.06, t.snowHeight + 0.06, h) * (1 - rock * 0.85);
    const dirt = smooth(t.dirtHeight - 0.15, t.dirtHeight + 0.15, h) * (1 - snow) * (1 - rock);
    const grass = (1 - rock) * (1 - snow) * (1 - dirt);
    const sum = grass + dirt + snow + rock || 1;
    return [grass / sum, dirt / sum, snow / sum, rock / sum];
}

