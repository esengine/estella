// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    probes.ts
 * @brief   Light arriving at a point in the air, as nine SH coefficients.
 *
 * The bounce gather aimed from a point: the whole sphere, no normal to weight by.
 */

import type { Bvh } from './bvh';
import { rayRadiance, type HitLookup } from './solve';
import type { SkyRadiance } from './reflection';
import { shBasis, convolveCosine, convolveCosineScalar } from './sh';

/** Where one grid of probes sits, and how many. */
export interface ProbeGrid {
    /** The world box the probes fill, corner to corner. */
    min: readonly [number, number, number];
    max: readonly [number, number, number];
    /** Probes along each axis at the finest spacing, the one near geometry. */
    resolution: readonly [number, number, number];
    /**
     * Brick sizes the grid may use (1 = dense). Above one, a brick with nothing
     * near it is solved at twice its children's spacing, up to 2^(levels-1) times the finest.
     */
    levels?: number;
}

/** Cells a brick spans per axis at its own spacing; its probes are BRICK_CELLS + 1
 *  a side, far faces included, matching ProbeStore::kBrickCells. */
export const BRICK_CELLS = 4;
/** Probes a brick carries: (BRICK_CELLS + 1) cubed. */
export const BRICK_PROBES = (BRICK_CELLS + 1) ** 3;

/**
 * Where a grid's probes are solved. Dense (no `bricks`): `positions` is the grid,
 * x fastest. Sparse: four ints per brick (first finest-brick cell xyz, span), and
 * `brickProbes` maps each brick probe to its `positions` entry; shared probes are solved once.
 */
export interface ProbeLayout {
    resolution: [number, number, number];
    positions: Float64Array;
    bricks?: Int32Array;
    brickProbes?: Int32Array;
}

/** Fixed Fibonacci directions over the sphere; fixed so a bake is reproducible. */
function sphere(samples: number): Float32Array {
    const out = new Float32Array(samples * 3);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < samples; i++) {
        const y = 1 - (2 * i + 1) / samples;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        const phi = i * golden;
        out[i * 3] = Math.cos(phi) * r;
        out[i * 3 + 1] = y;
        out[i * 3 + 2] = Math.sin(phi) * r;
    }
    return out;
}

/**
 * Where probe `i` of `n` sits along one axis: on the corners, as ProbeStore's
 * trilinear read assumes. A single probe sits at the middle.
 */
export function probeAt(min: number, max: number, i: number, n: number): number {
    if (n <= 1) return (min + max) * 0.5;
    return min + (max - min) * (i / (n - 1));
}

/** Finest-brick cells along each axis: enough for every probe interval, one on a flat axis. */
function cellsFor(resolution: readonly [number, number, number]): [number, number, number] {
    return resolution.map((n) => Math.max(1, Math.ceil((n - 1) / BRICK_CELLS))) as [number, number, number];
}

/**
 * Where a grid's probes go. Above one level, bricks start 2^(levels-1) cells a
 * side and split in eight while `nearGeometry` finds something in the box widened by
 * one cell. A brick probe t sits at finest index `first * BRICK_CELLS + t * span`,
 * clamped to the last probe, as the runtime does.
 */
export function planProbes(grid: ProbeGrid,
                           nearGeometry: (min: [number, number, number], max: [number, number, number]) => boolean): ProbeLayout {
    const res: [number, number, number] = [grid.resolution[0], grid.resolution[1], grid.resolution[2]];
    const at = (axis: number, i: number) => probeAt(grid.min[axis]!, grid.max[axis]!, i, res[axis]!);
    const levels = Math.max(1, Math.min(8, Math.floor(grid.levels ?? 1)));
    const leaves: number[] = [];
    if (levels > 1) planLeaves(grid, res, levels, nearGeometry, leaves);
    // All bricks at the finest span is the dense grid with faces duplicated: write it dense.
    let coarse = false;
    for (let i = 3; i < leaves.length; i += 4) if (leaves[i]! > 1) { coarse = true; break; }
    if (!coarse) {
        const positions = new Float64Array(res[0] * res[1] * res[2] * 3);
        let k = 0;
        for (let z = 0; z < res[2]; z++) {
            for (let y = 0; y < res[1]; y++) {
                for (let x = 0; x < res[0]; x++) {
                    positions[k++] = at(0, x); positions[k++] = at(1, y); positions[k++] = at(2, z);
                }
            }
        }
        return { resolution: res, positions };
    }

    const bricks = Int32Array.from(leaves);
    const count = bricks.length / 4;
    const brickProbes = new Int32Array(count * BRICK_PROBES);
    const index = new Map<number, number>();
    const coords: number[] = [];
    const side = BRICK_CELLS + 1;
    for (let b = 0; b < count; b++) {
        const span = bricks[b * 4 + 3]!;
        for (let t = 0; t < BRICK_PROBES; t++) {
            const tx = t % side, ty = Math.floor(t / side) % side, tz = Math.floor(t / (side * side));
            const fx = Math.min(bricks[b * 4]! * BRICK_CELLS + tx * span, res[0] - 1);
            const fy = Math.min(bricks[b * 4 + 1]! * BRICK_CELLS + ty * span, res[1] - 1);
            const fz = Math.min(bricks[b * 4 + 2]! * BRICK_CELLS + tz * span, res[2] - 1);
            const key = fx + res[0] * (fy + res[1] * fz);
            let slot = index.get(key);
            if (slot === undefined) {
                slot = coords.length / 3;
                index.set(key, slot);
                coords.push(fx, fy, fz);
            }
            brickProbes[b * BRICK_PROBES + t] = slot;
        }
    }
    const positions = new Float64Array(coords.length);
    for (let i = 0; i < coords.length; i += 3) {
        positions[i] = at(0, coords[i]!); positions[i + 1] = at(1, coords[i + 1]!); positions[i + 2] = at(2, coords[i + 2]!);
    }
    return { resolution: res, positions, bricks, brickProbes };
}

/** Pushes the kept bricks into `leaves`, four numbers each (first cell xyz, span). */
function planLeaves(grid: ProbeGrid, res: [number, number, number], levels: number,
                    nearGeometry: (min: [number, number, number], max: [number, number, number]) => boolean,
                    leaves: number[]): void {
    const at = (axis: number, i: number) => probeAt(grid.min[axis]!, grid.max[axis]!, i, res[axis]!);
    const cells = cellsFor(res);
    const step = res.map((n, a) => (n > 1 ? (grid.max[a]! - grid.min[a]!) / (n - 1) : 0));
    // World bounds of a brick, widened by one finest cell.
    const near = (first: number[], span: number): boolean => {
        const lo = [0, 0, 0] as [number, number, number];
        const hi = [0, 0, 0] as [number, number, number];
        for (let a = 0; a < 3; a++) {
            const from = Math.min(first[a]! * BRICK_CELLS, res[a]! - 1);
            const to = Math.min((first[a]! + span) * BRICK_CELLS, res[a]! - 1);
            lo[a] = at(a, from) - step[a]!;
            hi[a] = at(a, to) + step[a]!;
            if (res[a] === 1) { lo[a] = grid.min[a]!; hi[a] = grid.max[a]!; }
        }
        return nearGeometry(lo, hi);
    };
    const split = (first: number[], span: number): void => {
        if (first[0]! >= cells[0] || first[1]! >= cells[1] || first[2]! >= cells[2]) return;
        if (span === 1 || !near(first, span)) { leaves.push(first[0]!, first[1]!, first[2]!, span); return; }
        const half = span / 2;
        for (let dz = 0; dz < 2; dz++) {
            for (let dy = 0; dy < 2; dy++) {
                for (let dx = 0; dx < 2; dx++) split([first[0]! + dx * half, first[1]! + dy * half, first[2]! + dz * half], half);
            }
        }
    };
    const top = 2 ** (levels - 1);
    for (let z = 0; z < cells[2]; z += top) {
        for (let y = 0; y < cells[1]; y += top) {
            for (let x = 0; x < cells[0]; x += top) split([x, y, z], top);
        }
    }

}

/**
 * A solved layout as its grid: dense as is; sparse, each brick's BRICK_PROBES
 * probes in turn. `stride` is 27 for irradiance, 9 for sky visibility.
 */
export function gatherBricks(layout: ProbeLayout, solved: Float32Array, stride: number): Float32Array {
    if (!layout.bricks || !layout.brickProbes) return solved;
    const out = new Float32Array(layout.brickProbes.length * stride);
    for (let i = 0; i < layout.brickProbes.length; i++) {
        out.set(solved.subarray(layout.brickProbes[i]! * stride, layout.brickProbes[i]! * stride + stride), i * stride);
    }
    return out;
}

/**
 * Brick `b` sampled trilinearly at finest-grid point `f`, matching the runtime's
 * read (ProbeStore::sampleBricks, the shaders' probeGridIrradiance).
 */
function readBrick(bricks: Int32Array, data: Float32Array, stride: number, b: number, f: readonly number[],
                   out: Float64Array): void {
    const side = BRICK_CELLS + 1;
    const low = [0, 0, 0], frac = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
        const local = (f[a]! - bricks[b * 4 + a]! * BRICK_CELLS) / bricks[b * 4 + 3]!;
        low[a] = Math.min(Math.max(Math.floor(local), 0), BRICK_CELLS - 1);
        frac[a] = Math.min(Math.max(local - low[a]!, 0), 1);
    }
    out.fill(0);
    for (let corner = 0; corner < 8; corner++) {
        const dx = corner & 1, dy = (corner >> 1) & 1, dz = (corner >> 2) & 1;
        const w = (dx ? frac[0]! : 1 - frac[0]!) * (dy ? frac[1]! : 1 - frac[1]!) * (dz ? frac[2]! : 1 - frac[2]!);
        if (w === 0) continue;
        const t = (low[0]! + dx) + side * ((low[1]! + dy) + side * (low[2]! + dz));
        const at = (b * BRICK_PROBES + t) * stride;
        for (let k = 0; k < stride; k++) out[k]! += data[at + k]! * w;
    }
}

/**
 * Makes a sparse grid continuous where brick sizes meet, in place. Each boundary
 * probe takes the coarsest touching brick's value, settled coarsest first, so reads
 * are continuous across faces, edges and corners.
 */
export function stitchBricks(resolution: readonly [number, number, number], bricks: Int32Array, data: Float32Array,
                             stride: number): void {
    const count = bricks.length / 4;
    const cells = cellsFor(resolution);
    const owner = new Int32Array(cells[0] * cells[1] * cells[2]).fill(-1);
    for (let b = 0; b < count; b++) {
        const span = bricks[b * 4 + 3]!;
        for (let z = bricks[b * 4 + 2]!; z < Math.min(bricks[b * 4 + 2]! + span, cells[2]); z++) {
            for (let y = bricks[b * 4 + 1]!; y < Math.min(bricks[b * 4 + 1]! + span, cells[1]); y++) {
                for (let x = bricks[b * 4]!; x < Math.min(bricks[b * 4]! + span, cells[0]); x++) {
                    owner[x + cells[0] * (y + cells[1] * z)] = b;
                }
            }
        }
    }
    const order = Array.from({ length: count }, (_, b) => b).sort((p, q) => bricks[q * 4 + 3]! - bricks[p * 4 + 3]!);
    const side = BRICK_CELLS + 1;
    const value = new Float64Array(stride);
    const f = [0, 0, 0];
    for (const b of order) {
        const span = bricks[b * 4 + 3]!;
        for (let t = 0; t < BRICK_PROBES; t++) {
            const tx = t % side, ty = Math.floor(t / side) % side, tz = Math.floor(t / (side * side));
            if (tx !== 0 && tx !== BRICK_CELLS && ty !== 0 && ty !== BRICK_CELLS && tz !== 0 && tz !== BRICK_CELLS) continue;
            f[0] = bricks[b * 4]! * BRICK_CELLS + tx * span;
            f[1] = bricks[b * 4 + 1]! * BRICK_CELLS + ty * span;
            f[2] = bricks[b * 4 + 2]! * BRICK_CELLS + tz * span;
            // A point on a cell boundary touches two cells along that axis.
            let coarsest = b;
            for (let corner = 0; corner < 8; corner++) {
                const c = [0, 0, 0];
                let inside = true;
                for (let a = 0; a < 3; a++) {
                    const back = (corner >> a) & 1;
                    if (back && f[a]! % BRICK_CELLS !== 0) { inside = false; break; }
                    c[a] = Math.floor(f[a]! / BRICK_CELLS) - back;
                    if (c[a]! < 0 || c[a]! >= cells[a]!) { inside = false; break; }
                }
                if (!inside) continue;
                const o = owner[c[0]! + cells[0] * (c[1]! + cells[1] * c[2]!)]!;
                if (o >= 0 && bricks[o * 4 + 3]! > bricks[coarsest * 4 + 3]!) coarsest = o;
            }
            if (coarsest === b) continue;
            readBrick(bricks, data, stride, coarsest, f, value);
            const at = (b * BRICK_PROBES + t) * stride;
            for (let k = 0; k < stride; k++) data[at + k] = value[k]!;
        }
    }
}

/**
 * Nine RGB coefficients per probe, x fastest. `atlas` is the solved light field by
 * texel. With `skyVisibility`, escaping rays add to sky visibility instead of
 * gathering the sky; the sky's bounce off surfaces is still in the atlas.
 */
export function solveProbes(grid: ProbeGrid, bvh: Bvh, lookup: HitLookup,
                            atlas: Float32Array, atlasSize: number, samples: number,
                            sky: SkyRadiance, skyVisibility?: Float32Array): Float32Array {
    const { positions } = planProbes({ ...grid, levels: 1 }, () => false);
    const out = new Float32Array((positions.length / 3) * 27);
    solveProbesAt(positions, 0, positions.length / 3, bvh, lookup, atlas, atlasSize, samples, sky, out, skyVisibility);
    return out;
}

/**
 * {@link solveProbes} for probes `from` to `to` of a position list. Each probe
 * writes only its own entries and seeds its rays by its index, so any split gives the same answer.
 */
export function solveProbesAt(positions: Float64Array, from: number, to: number, bvh: Bvh, lookup: HitLookup,
                              atlas: Float32Array, atlasSize: number, samples: number,
                              sky: SkyRadiance, out: Float32Array, skyVisibility?: Float32Array | null): void {
    if (to <= from) return;
    const dirs = sphere(samples);
    const basis = new Float32Array(9);
    const seen = new Float32Array(3);
    const weight = (4 * Math.PI) / samples;

    for (let p = from; p < to; p++) {
        const px = positions[p * 3]!, py = positions[p * 3 + 1]!, pz = positions[p * 3 + 2]!;
        const at = p * 27;
        const vAt = p * 9;
        for (let i = 0; i < 27; i++) out[at + i] = 0;
        if (skyVisibility) for (let i = 0; i < 9; i++) skyVisibility[vAt + i] = 0;
        for (let s = 0; s < samples; s++) {
            const dx = dirs[s * 3]!, dy = dirs[s * 3 + 1]!, dz = dirs[s * 3 + 2]!;
            shBasis(dx, dy, dz, basis);
            if (!rayRadiance(bvh, lookup, atlas, atlasSize, px, py, pz, dx, dy, dz,
                             seen, 0, at * samples + s)) {
                if (skyVisibility) {
                    for (let i = 0; i < 9; i++) skyVisibility[vAt + i]! += basis[i]! * weight;
                    continue;
                }
                sky(dx, dy, dz, seen, 0);
            }
            const r = seen[0]!, g = seen[1]!, b = seen[2]!;
            for (let i = 0; i < 9; i++) {
                const w = basis[i]! * weight;
                out[at + i * 3]! += r * w;
                out[at + i * 3 + 1]! += g * w;
                out[at + i * 3 + 2]! += b * w;
            }
        }
        convolveCosine(out, at);
        if (skyVisibility) convolveCosineScalar(skyVisibility, vAt);
    }
}
