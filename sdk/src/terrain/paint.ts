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
    sampleSplatGrid(out, offset, splat, u, v);
}

/** Reuse the same texel coordinates for matching maps, with independent sampling for authored maps of different sizes. */
export function sampleSplatPair(first: number[] | Float32Array, firstAt: number, a: Splat,
                                second: number[] | Float32Array, secondAt: number, b: Splat, u: number, v: number): void {
    if (a.width === b.width && a.height === b.height) {
        sampleSplatGrid(first, firstAt, a, u, v, b.pixels, second, secondAt);
    } else {
        sampleSplat(first, firstAt, a, u, v);
        sampleSplat(second, secondAt, b, u, v);
    }
}

function sampleSplatGrid(out: number[] | Float32Array, offset: number, splat: Splat, u: number, v: number,
                          extra?: Uint8Array, out2 = out, offset2 = 0): void {
    const fx = Math.min(Math.max(u, 0), 1) * (splat.width - 1);
    const fy = Math.min(Math.max(v, 0), 1) * (splat.height - 1);
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const px = splat.pixels, stride = splat.width * 4, topLeft = y0 * stride + x0 * 4;
    if (tx === 0 && ty === 0) {
        for (let c = 0; c < 4; c++) out[offset + c] = px[topLeft + c]! / 255;
        if (extra) for (let c = 0; c < 4; c++) out2[offset2 + c] = extra[topLeft + c]! / 255;
        return;
    }
    if (tx === 0 || ty === 0) {
        const along = ty === 0 ? tx : ty;
        const delta = ty === 0 ? 4 : stride;
        readSplatLine(out, offset, px, topLeft, delta, along);
        if (extra) readSplatLine(out2, offset2, extra, topLeft, delta, along);
        return;
    }
    // Nonzero fractions start before the last texel on both axes.
    readSplatChannels(out, offset, px, topLeft, stride, tx, ty);
    if (extra) readSplatChannels(out2, offset2, extra, topLeft, stride, tx, ty);
}

function readSplatLine(out: number[] | Float32Array, offset: number, px: Uint8Array, start: number, delta: number, t: number): void {
    for (let c = 0; c < 4; c++) out[offset + c] = (px[start + c]! * (1 - t) + px[start + delta + c]! * t) / 255;
}

function readSplatChannels(out: number[] | Float32Array, offset: number, px: Uint8Array, topLeft: number, stride: number,
                           tx: number, ty: number): void {
    const topRight = topLeft + 4, bottomLeft = topLeft + stride, bottomRight = bottomLeft + 4;
    for (let c = 0; c < 4; c++) {
        const top = px[topLeft + c]! * (1 - tx) + px[topRight + c]! * tx;
        const bottom = px[bottomLeft + c]! * (1 - tx) + px[bottomRight + c]! * tx;
        out[offset + c] = (top * (1 - ty) + bottom * ty) / 255;
    }
}

/** Fills the banks present in an initially zeroed layer weight array. */
export function sampleSplatBanks(out: number[] | Float32Array, a: Splat | null, b: Splat | null, u: number, v: number): void {
    if (a && b) sampleSplatPair(out, 0, a, out, 4, b, u, v);
    else if (a) sampleSplat(out, 0, a, u, v);
    else if (b) sampleSplat(out, 4, b, u, v);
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
export function paintWeights(h: number, ny: number, t: Pick<TerrainData, 'rockSlope' | 'dirtHeight' | 'snowHeight'>,
                             out?: [number, number, number, number]): [number, number, number, number] {
    const rock = smooth(t.rockSlope - 0.08, t.rockSlope + 0.08, 1 - ny);
    const snow = smooth(t.snowHeight - 0.06, t.snowHeight + 0.06, h) * (1 - rock * 0.85);
    // Split the exposed soil once. A smaller patch of dirt under snow or
    // rock does not mean more of that patch should turn back into grass.
    const soil = (1 - snow) * (1 - rock);
    const dirt = smooth(t.dirtHeight - 0.15, t.dirtHeight + 0.15, h) * soil;
    const grass = soil - dirt;
    const sum = grass + dirt + snow + rock || 1;
    if (!out) return [grass / sum, dirt / sum, snow / sum, rock / sum];
    out[0] = grass / sum; out[1] = dirt / sum; out[2] = snow / sum; out[3] = rock / sum;
    return out;
}

