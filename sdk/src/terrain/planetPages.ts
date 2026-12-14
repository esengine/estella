// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    planetPages.ts
 * @brief   A planet node's page: its heights, normals and paint, sampled from a provider by direction.
 *
 * @details The same three images a flat node's page holds (pages.ts), laid out the same way so the one atlas and the one page table serve both: a
 *          node's square of its face sampled `PAGE_TEXELS` times along each side with one more sample past each edge. What differs is the normal. Flat
 *          ground has one up for every sample; here up is the direction from the planet's centre, so the normal is stored in the frame at its own
 *          sample. Its x axis follows the face's u direction projected perpendicular to radial up, its y axis is up, and its z axis
 *          is perpendicular to both. The shader builds the same orthonormal frame and turns the normal back.
 */
import { PAGE_SIDE, PAGE_TEXELS, decodedPageHeightBounds, encodePageHeight, pageHeightRange, type PageImage } from './pages';
import { encodeGroundNormalAxis } from './groundNormal';
import { FACES, nodeDirections, type SphereNode } from './sphere';
import type { PlanetProvider, PlanetSamples } from './planetProvider';
import { finish, type WorkJob } from '../runtime/bakes';

/** What a planet page is made against. */
export interface PlanetPageSource {
    provider: PlanetProvider;
    world: string;
    seed: number;
    version: number;
    radius: number;
    /** The levels of the planet's tree (see sphere.ts). */
    levels: number;
    minHeight: number;
    maxHeight: number;
    /** What paints the ground over the provider's paint, if anything does; asked for each page, so one that is set later is used from then on. */
    paint?: () => import('./planetQuery').PlanetPainter | null;
}

/** The frame at a unit direction on a face: the face's u and v directions made perpendicular to it. */
export function tangentFrame(face: number, d: readonly [number, number, number], eu: [number, number, number], ev: [number, number, number]): void {
    const f = FACES[face]!;
    projectTangent(f.a, d, eu);
    projectTangent(f.b, d, ev);
}

/** Orthonormal frame for a ground normal, matching the Planet shader. */
export function planetNormalFrame(face: number, up: readonly [number, number, number],
                                  eu: [number, number, number], ev: [number, number, number]): void {
    projectTangent(FACES[face]!.a, up, eu);
    ev[0] = up[1] * eu[2] - up[2] * eu[1];
    ev[1] = up[2] * eu[0] - up[0] * eu[2];
    ev[2] = up[0] * eu[1] - up[1] * eu[0];
}

/** Outward normal from the two tangents of a radial height surface. */
export function planetSurfaceNormal(u: readonly [number, number, number], v: readonly [number, number, number],
                                    up: readonly [number, number, number], out: [number, number, number]): void {
    const x = u[1] * v[2] - u[2] * v[1], y = u[2] * v[0] - u[0] * v[2], z = u[0] * v[1] - u[1] * v[0];
    const squared = x * x + y * y + z * z;
    // Keep the scaled norm when squaring the cross product overflows or becomes subnormal.
    const length = squared >= 2 ** -1022 && Number.isFinite(squared) ? Math.sqrt(squared) : Math.hypot(x, y, z);
    if (!(length > 0) || !Number.isFinite(length)) {
        out[0] = up[0]; out[1] = up[1]; out[2] = up[2];
        return;
    }
    const nx = x / length, ny = y / length, nz = z / length;
    const sign = nx * up[0] + ny * up[1] + nz * up[2] < 0 ? -1 : 1;
    out[0] = nx * sign; out[1] = ny * sign; out[2] = nz * sign;
}

function projectTangent(axis: readonly [number, number, number], d: readonly [number, number, number], out: [number, number, number]): void {
    const k = axis[0] * d[0] + axis[1] * d[1] + axis[2] * d[2];
    const x = axis[0] - d[0] * k, y = axis[1] - d[1] * k, z = axis[2] - d[2] * k;
    // A unit face axis projected against a unit direction has bounded components.
    const len = Math.sqrt(x * x + y * y + z * z) || 1;
    out[0] = x / len; out[1] = y / len; out[2] = z / len;
}

/** Samples a node's page: the grid's directions go to the provider, and what comes back is encoded. May answer later, as the provider may. */
export function makePlanetPage(src: PlanetPageSource, node: SphereNode): PageImage | Promise<PageImage> {
    const job = preparePlanetPage(src, node, false);
    return job instanceof Promise ? job.then(finish) : finish(job);
}

/** Providers receive a complete grid as before. The engine can encode their answer in batches. */
export function preparePlanetPage(src: PlanetPageSource, node: SphereNode, incremental = true): WorkJob<PageImage> | Promise<WorkJob<PageImage>> {
    const n = PAGE_SIDE;
    const dirs = nodeDirections(src.levels, node, PAGE_TEXELS, 1);
    const got = src.provider.sample({ world: src.world, seed: src.seed, version: src.version, radius: src.radius, directions: dirs, count: n * n });
    const prepare = ({ heights, paint }: PlanetSamples): WorkJob<PageImage> => {
        // A provider may reuse its output buffers for another query before the next frame.
        return encodePlanetPage(src, node, dirs, incremental ? heights.slice() : heights, incremental ? paint?.slice() : paint);
    };
    return got instanceof Promise ? got.then(prepare) : prepare(got);
}

function* encodePlanetPage(src: PlanetPageSource, node: SphereNode, dirs: Float32Array, h: Float32Array, given?: Float32Array): WorkJob<PageImage> {
    const n = PAGE_SIDE;
    let min = Infinity, max = -Infinity;
    for (let j = 1; j <= n - 2; j++) for (let i = 1; i <= n - 2; i++) { const v = h[j * n + i]!; min = Math.min(min, v); max = Math.max(max, v); }
    const range = pageHeightRange(src);
    const [low, span] = range;
    const heights = new Uint8Array(n * n * 4), paint = new Uint8Array(n * n * 4), paint2 = new Uint8Array(n * n * 4);
    // Each sample supplies neighbors on both axes. Keep three rows of their positions,
    // so each direction is scaled to metres once and only one more row is made per row encoded.
    const positionRow = (j: number, out: Float64Array): void => {
        const start = j * n;
        for (let i = 0; i < n; i++) {
            const k = start + i;
            const r = src.radius + h[k]!;
            out[i * 3] = dirs[k * 3]! * r;
            out[i * 3 + 1] = dirs[k * 3 + 1]! * r;
            out[i * 3 + 2] = dirs[k * 3 + 2]! * r;
        }
    };
    const eu: [number, number, number] = [0, 0, 0], ev: [number, number, number] = [0, 0, 0];
    const dir: [number, number, number] = [0, 0, 0];
    const u: [number, number, number] = [0, 0, 0], v: [number, number, number] = [0, 0, 0];
    const normal: [number, number, number] = [0, 0, 0];
    const painter = src.paint?.() ?? null;
    const heightProgress = painter ? 0.75 : 1;
    let above = new Float64Array(n * 3), row = new Float64Array(n * 3), below = new Float64Array(n * 3);
    positionRow(0, row);
    positionRow(1, below);
    for (let j = 0; j < n; j++) {
        const front = j > 0 ? above : row;
        const back = j < n - 1 ? below : row;
        for (let i = 0; i < n; i++) {
            const k = j * n + i;
            const enc = encodePageHeight(h[k]!, low, span);
            // The surface's tangents toward +u and +v from the samples either side, and the normal they make, outward.
            const centre = i * 3, left = i > 0 ? centre - 3 : centre, right = i < n - 1 ? centre + 3 : centre;
            for (let axis = 0; axis < 3; axis++) {
                u[axis] = row[right + axis]! - row[left + axis]!;
                v[axis] = back[centre + axis]! - front[centre + axis]!;
            }
            dir[0] = dirs[k * 3]!; dir[1] = dirs[k * 3 + 1]!; dir[2] = dirs[k * 3 + 2]!;
            planetSurfaceNormal(u, v, dir, normal);
            planetNormalFrame(node.face, dir, eu, ev);
            const [nx, ny, nz] = normal;
            const lx = nx * eu[0] + ny * eu[1] + nz * eu[2];
            const lz = nx * ev[0] + ny * ev[1] + nz * ev[2];
            const up = nx * dir[0] + ny * dir[1] + nz * dir[2];
            const len = Math.sqrt(lx * lx + up * up + lz * lz) || 1;
            heights[k * 4] = enc >> 8;
            heights[k * 4 + 1] = enc & 255;
            heights[k * 4 + 2] = encodeGroundNormalAxis(lx / len);
            heights[k * 4 + 3] = encodeGroundNormalAxis(lz / len);
            // The paint the provider gave; without it, rock where it is steep and grass elsewhere, so a planet with no paint is still readable.
            let w0 = 0, w1 = 0, w2 = 0, w3 = 0;
            if (given) { w0 = given[k * 4]!; w1 = given[k * 4 + 1]!; w2 = given[k * 4 + 2]!; w3 = given[k * 4 + 3]!; }
            else { const steep = Math.min(Math.max((0.9 - up / len) * 6, 0), 1); w0 = 1 - steep; w3 = steep; }
            paint[k * 4] = Math.round(Math.min(Math.max(w0, 0), 1) * 255);
            paint[k * 4 + 1] = Math.round(Math.min(Math.max(w1, 0), 1) * 255);
            paint[k * 4 + 2] = Math.round(Math.min(Math.max(w2, 0), 1) * 255);
            paint[k * 4 + 3] = Math.round(Math.min(Math.max(w3, 0), 1) * 255);
        }
        if ((j + 1) % 4 === 0) yield heightProgress * (j + 1) / n;
        const previous = above;
        above = row;
        row = below;
        below = previous;
        if (j + 2 < n) positionRow(j + 2, below);
    }
    if (painter) yield* applyPaintLattice(painter, dirs, src.radius, given, paint);
    return { heights, paint, paint2, ...decodedPageHeightBounds(min, max, range) };
}

/** How many samples apart a painter is asked: it paints as a biome does, over many metres, and is read at every few texels and filtered between. */
const PAINT_STRIDE = 8;

/**
 * The painter is sampled on a lattice shared at page edges. A point where the
 * painter leaves the base alone contributes the texel's own base paint to the
 * interpolation, preserving slope colours and details between painter samples.
 */
function* applyPaintLattice(painter: import('./planetQuery').PlanetPainter, dirs: Float32Array, radius: number,
                            given: Float32Array | undefined, paint: Uint8Array): WorkJob<void> {
    const n = PAGE_SIDE;
    const cells = Math.floor((n - 3) / PAINT_STRIDE) + 1;
    const grid: (number[] | undefined)[] = new Array(cells * cells);
    let changed = false;
    // A coarse page's points are far apart, and a painter that reads the ground can then read only what each of them needs.
    const a0 = (n + 1) * 3, a1 = a0 + PAINT_STRIDE * 3;
    const apart = Math.hypot(dirs[a1]! - dirs[a0]!, dirs[a1 + 1]! - dirs[a0 + 1]!, dirs[a1 + 2]! - dirs[a0 + 2]!) * radius;
    for (let b = 0; b < cells; b++) {
        for (let a = 0; a < cells; a++) {
            const i = 1 + a * PAINT_STRIDE, j = 1 + b * PAINT_STRIDE, k = j * n + i;
            const pixel = k * 4;
            const base = Array.from({ length: 4 }, (_, c) => given?.[pixel + c] ?? paint[pixel + c]! / 255);
            const got = painter(dirs[k * 3]!, dirs[k * 3 + 1]!, dirs[k * 3 + 2]!, base, apart);
            const weights = [got[0] ?? 0, got[1] ?? 0, got[2] ?? 0, got[3] ?? 0];
            // Normalising an unchanged blend can differ by floating-point round-off.
            if (weights.every((weight, c) => Math.abs(weight - base[c]!) < 1e-6)) continue;
            grid[b * cells + a] = weights;
            changed = true;
        }
        yield 0.75 + 0.1 * (b + 1) / cells;
    }
    if (!changed) return;

    for (let j = 0; j < n; j++) {
        const fb = Math.min(Math.max((j - 1) / PAINT_STRIDE, 0), cells - 1);
        const b0 = Math.min(Math.floor(fb), cells - 2);
        const tb = fb - b0;
        for (let i = 0; i < n; i++) {
            const fa = Math.min(Math.max((i - 1) / PAINT_STRIDE, 0), cells - 1);
            const a0 = Math.min(Math.floor(fa), cells - 2);
            const ta = fa - a0;
            const p00 = grid[b0 * cells + a0], p10 = grid[b0 * cells + a0 + 1];
            const p01 = grid[(b0 + 1) * cells + a0], p11 = grid[(b0 + 1) * cells + a0 + 1];
            if (!p00 && !p10 && !p01 && !p11) continue;
            const pixel = (j * n + i) * 4;
            for (let c = 0; c < 4; c++) {
                const base = given?.[pixel + c] ?? paint[pixel + c]! / 255;
                const top = (p00?.[c] ?? base) * (1 - ta) + (p10?.[c] ?? base) * ta;
                const bottom = (p01?.[c] ?? base) * (1 - ta) + (p11?.[c] ?? base) * ta;
                const weight = top * (1 - tb) + bottom * tb;
                paint[pixel + c] = Math.round(Math.min(Math.max(weight, 0), 1) * 255);
            }
        }
        if ((j + 1) % 4 === 0) yield 0.85 + 0.15 * (j + 1) / n;
    }
}
