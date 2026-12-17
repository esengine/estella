// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    meshSdf.ts
 * @brief   A mesh's signed distance field, baked at import: what the dynamic GI traces rays against.
 *
 * @details A padded grid over the mesh's bounds of signed distances in mesh units, negative inside. See docs/GI_LUMEN_DESIGN.md.
 *          Triangles write exact distances and face-normal signs into a narrow band; the rest take the distance to a neighbour's
 *          nearest surface point; far signs come a connected region at a time. Only parts thinner than the grid are inflated,
 *          so a 10 cm wall in a 40 cm cell still blocks a ray while a gap between a crate and a wall stays open.
 */
import { MeshChannel, MeshChannelType, type MeshData } from 'esengine';

export interface MeshSdfOptions {
    /** Target cell size in mesh units; raised when the longest side would need more than `maxDim` cells. */
    cellSize: number;
    maxDim?: number;
    /** Cells of padding, so a ray just outside the bounds still reads a distance. */
    pad?: number;
    /** How far thin parts are grown, in cells. */
    inflate?: number;
}

import type { MeshSdf } from '../../../sdk/src/gi/meshSdfFormat';
export type { MeshSdf } from '../../../sdk/src/gi/meshSdfFormat';
export { encodeMeshSdf, decodeMeshSdf, sampleMeshSdf, toHalf, fromHalf } from '../../../sdk/src/gi/meshSdfFormat';

const BAND = 3;
/** A straight distance is at least this share of a chamfered one. */
const CHAMFER_FLOOR = 0.886;
const INF = 1e30;

/** Null where the mesh has no float position channel. */
export function meshPositions(data: MeshData): Float32Array | null {
    const channel = data.channels.find((c) => c.semantic === MeshChannel.Position && c.components >= 3 && c.type === MeshChannelType.Float32);
    if (!channel) return null;
    const view = new DataView(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength);
    const out = new Float32Array(data.vertexCount * 3);
    for (let v = 0; v < data.vertexCount; v++) {
        for (let k = 0; k < 3; k++) out[v * 3 + k] = view.getFloat32(v * data.vertexStride + channel.offset + k * 4, true);
    }
    return out;
}

/** Ericson, Real-Time Collision Detection 5.1.5. */
function closestOnTriangle(p: number[], a: number[], b: number[], c: number[], out: number[]): void {
    const abx = b[0]! - a[0]!, aby = b[1]! - a[1]!, abz = b[2]! - a[2]!;
    const acx = c[0]! - a[0]!, acy = c[1]! - a[1]!, acz = c[2]! - a[2]!;
    const apx = p[0]! - a[0]!, apy = p[1]! - a[1]!, apz = p[2]! - a[2]!;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    const set = (x: number, y: number, z: number) => { out[0] = x; out[1] = y; out[2] = z; };
    if (d1 <= 0 && d2 <= 0) return set(a[0]!, a[1]!, a[2]!);
    const bpx = p[0]! - b[0]!, bpy = p[1]! - b[1]!, bpz = p[2]! - b[2]!;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return set(b[0]!, b[1]!, b[2]!);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        return set(a[0]! + abx * v, a[1]! + aby * v, a[2]! + abz * v);
    }
    const cpx = p[0]! - c[0]!, cpy = p[1]! - c[1]!, cpz = p[2]! - c[2]!;
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return set(c[0]!, c[1]!, c[2]!);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        const w = d2 / (d2 - d6);
        return set(a[0]! + acx * w, a[1]! + acy * w, a[2]! + acz * w);
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return set(b[0]! + (c[0]! - b[0]!) * w, b[1]! + (c[1]! - b[1]!) * w, b[2]! + (c[2]! - b[2]!) * w);
    }
    const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
    set(a[0]! + abx * v + acx * w, a[1]! + aby * v + acy * w, a[2]! + abz * v + acz * w);
}

/** Null for a mesh with no triangles. */
export function bakeMeshSdf(data: MeshData, options: MeshSdfOptions): MeshSdf | null {
    const positions = meshPositions(data);
    if (!positions || data.indices.length < 3) return null;
    const maxDim = options.maxDim ?? 64, pad = options.pad ?? 2, inflateCells = options.inflate ?? 0.5;
    const extent = [0, 1, 2].map((k) => data.aabbMax[k]! - data.aabbMin[k]!);
    const longest = Math.max(...extent, 1e-6);
    const cell = Math.max(options.cellSize, longest / Math.max(maxDim - 2 * pad, 1));
    const dims = extent.map((e) => Math.max(Math.ceil(e / cell), 1) + 2 * pad) as [number, number, number];
    const origin = [0, 1, 2].map((k) => data.aabbMin[k]! - pad * cell) as [number, number, number];
    const [nx, ny, nz] = dims, total = nx * ny * nz;
    const dist = new Float32Array(total).fill(INF);
    const sign = new Int8Array(total);  // -1 inside by a face normal, +1 outside, 0 unknown
    const near = new Uint8Array(total);
    const nearest = new Float32Array(total * 3);  // the surface point a cell's distance is to

    const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0], p = [0, 0, 0], q = [0, 0, 0];
    for (let t = 0; t < data.indices.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const i = data.indices[t + k]! * 3;
            (k === 0 ? a : k === 1 ? b : c).splice(0, 3, positions[i]!, positions[i + 1]!, positions[i + 2]!);
        }
        const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!, vx = c[0]! - a[0]!, vy = c[1]! - a[1]!, vz = c[2]! - a[2]!;
        let fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
        const fl = Math.hypot(fx, fy, fz);
        if (fl < 1e-20) continue;
        fx /= fl; fy /= fl; fz /= fl;
        const lo = [0, 1, 2].map((k) => Math.max(Math.floor((Math.min(a[k]!, b[k]!, c[k]!) - origin[k]!) / cell) - BAND, 0));
        const hi = [0, 1, 2].map((k) => Math.min(Math.floor((Math.max(a[k]!, b[k]!, c[k]!) - origin[k]!) / cell) + BAND, dims[k]! - 1));
        for (let z = lo[2]!; z <= hi[2]!; z++) {
            for (let y = lo[1]!; y <= hi[1]!; y++) {
                for (let x = lo[0]!; x <= hi[0]!; x++) {
                    p[0] = origin[0] + (x + 0.5) * cell; p[1] = origin[1] + (y + 0.5) * cell; p[2] = origin[2] + (z + 0.5) * cell;
                    closestOnTriangle(p, a, b, c, q);
                    const dx = p[0] - q[0]!, dy = p[1] - q[1]!, dz = p[2] - q[2]!;
                    const d = Math.hypot(dx, dy, dz), i = x + y * nx + z * nx * ny;
                    if (d >= dist[i]!) continue;
                    dist[i] = d;
                    near[i] = 1;
                    nearest[i * 3] = q[0]!; nearest[i * 3 + 1] = q[1]!; nearest[i * 3 + 2] = q[2]!;
                    // A cell on the surface itself keeps the last known side.
                    const side = dx * fx + dy * fy + dz * fz;
                    if (Math.abs(side) > 1e-6 * cell) sign[i] = side > 0 ? 1 : -1;
                }
            }
        }
    }

    // Straight distance to a neighbour's surface point, not a chamfer sum: that is up to 12.8% long, and a trace stepping it
    // goes through a sheet.
    spread(dist, nearest, near, dims, origin, cell);

    // A far region the border reaches is outside; an enclosed one takes the majority sign of the band round it, so the air
    // of a closed room (faces' fronts) stays outside while a solid's middle (faces' backs) is inside.
    const outside = new Uint8Array(total);
    const region = new Int32Array(total).fill(-1);
    const stack: number[] = [];
    for (let start = 0, regions = 0; start < total; start++) {
        if (near[start] || region[start] >= 0) continue;
        const members: number[] = [];
        let border = false, fronts = 0, backs = 0;
        region[start] = regions; stack.push(start);
        while (stack.length > 0) {
            const i = stack.pop()!;
            members.push(i);
            const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
            if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) border = true;
            for (let k = 0; k < 6; k++) {
                const X = x + (k === 0 ? -1 : k === 1 ? 1 : 0), Y = y + (k === 2 ? -1 : k === 3 ? 1 : 0), Z = z + (k === 4 ? -1 : k === 5 ? 1 : 0);
                if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
                const j = X + Y * nx + Z * nx * ny;
                if (near[j]) { if (sign[j]! > 0) fronts++; else if (sign[j]! < 0) backs++; continue; }
                if (region[j] < 0) { region[j] = regions; stack.push(j); }
            }
        }
        if (border || fronts > backs) for (const i of members) outside[i] = 1;
        regions++;
    }

    const inflate = inflateCells * cell;
    const out = new Float32Array(total);
    for (let i = 0; i < total; i++) {
        const negative = near[i] ? sign[i]! < 0 : !outside[i];
        out[i] = negative ? -dist[i]! : dist[i]!;
    }
    const sheet = peelUnbounded(out, dims, cell);
    if (inflate > 0) growThin(out, dims, cell, inflate, sheet);
    return { dims, cell, origin, distance: out, inflate };
}

/**
 * Flips to outside, in place, the band behind a backless face (a sheet), from where it meets outside cells until within a
 * cell of the face; returns the cells left inside, for `growThin`. A closed body is untouched: its sign turns only at a surface.
 */
function peelUnbounded(field: Float32Array, dims: readonly [number, number, number], cell: number): Uint8Array {
    const [nx, ny, nz] = dims, total = nx * ny * nz, clear = 0.9 * cell;
    const sheet = new Uint8Array(total), peeled = new Uint8Array(total);
    const queue: number[] = [];
    for (let i = 0; i < total; i++) if (field[i]! > clear) queue.push(i);
    for (let head = 0; head < queue.length; head++) {
        const i = queue[head]!, x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
        for (let k = 0; k < 6; k++) {
            const X = x + (k === 0 ? -1 : k === 1 ? 1 : 0), Y = y + (k === 2 ? -1 : k === 3 ? 1 : 0), Z = z + (k === 4 ? -1 : k === 5 ? 1 : 0);
            if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
            const j = X + Y * nx + Z * nx * ny;
            if (field[j]! >= -clear) { if (peeled[i] && field[j]! < 0) sheet[j] = 1; continue; }
            field[j] = -field[j]!;
            peeled[j] = 1;
            queue.push(j);
        }
    }
    return sheet;
}

/** Each unfixed cell takes the nearest of its neighbours' surface points and its straight distance to it. */
function spread(dist: Float32Array, nearest: Float32Array, fixed: Uint8Array, dims: readonly [number, number, number], origin: readonly number[], cell: number): void {
    const [nx, ny, nz] = dims, total = nx * ny * nz;
    const known = Uint8Array.from(fixed);
    const sweep = (forward: boolean) => {
        for (let n = 0; n < total; n++) {
            const idx = forward ? n : total - 1 - n;
            if (fixed[idx]) continue;
            const x = idx % nx, y = Math.floor(idx / nx) % ny, z = Math.floor(idx / (nx * ny));
            const px = origin[0]! + (x + 0.5) * cell, py = origin[1]! + (y + 0.5) * cell, pz = origin[2]! + (z + 0.5) * cell;
            for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const X = x + dx, Y = y + dy, Z = z + dz;
                if ((dx === 0 && dy === 0 && dz === 0) || X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
                const j = X + Y * nx + Z * nx * ny;
                if (!known[j]) continue;
                const d = Math.hypot(px - nearest[j * 3]!, py - nearest[j * 3 + 1]!, pz - nearest[j * 3 + 2]!);
                if (d >= dist[idx]!) continue;
                dist[idx] = d; known[idx] = 1;
                nearest[idx * 3] = nearest[j * 3]!; nearest[idx * 3 + 1] = nearest[j * 3 + 1]!; nearest[idx * 3 + 2] = nearest[j * 3 + 2]!;
            }
        }
    };
    sweep(true); sweep(false); sweep(true); sweep(false);
}

/**
 * Chamfer distance over unfixed cells. Its sums run up to 12.8% long; `scale` = CHAMFER_FLOOR keeps them from overestimating.
 */
function chamfer(values: Float32Array, fixed: Uint8Array, dims: readonly [number, number, number], cell: number, scale = 1): void {
    const [nx, ny, nz] = dims, total = nx * ny * nz;
    const offsets: Array<[number, number, number, number]> = [];
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        offsets.push([dx, dy, dz, Math.hypot(dx, dy, dz) * cell * scale]);
    }
    const sweep = (forward: boolean) => {
        const relevant = offsets.filter(([dx, dy, dz]) => {
            const lead = dz !== 0 ? dz : dy !== 0 ? dy : dx;
            return forward ? lead < 0 : lead > 0;
        });
        for (let n = 0; n < total; n++) {
            const idx = forward ? n : total - 1 - n;
            if (fixed[idx]) continue;
            const x = idx % nx, y = Math.floor(idx / nx) % ny, z = Math.floor(idx / (nx * ny));
            let best = values[idx]!;
            for (const [dx, dy, dz, w] of relevant) {
                const X = x + dx, Y = y + dy, Z = z + dz;
                if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
                const d = values[X + Y * nx + Z * nx * ny]! + w;
                if (d < best) best = d;
            }
            values[idx] = best;
        }
    };
    sweep(true); sweep(false); sweep(true); sweep(false);
}

/**
 * Grows by `inflate`, in place, the parts thinner than the grid: the `sheet` cells, and what wearing the body down a quarter
 * cell and growing it back loses. The field becomes the nearer of the body and those grown parts.
 */
function growThin(field: Float32Array, dims: readonly [number, number, number], cell: number, inflate: number, sheet: Uint8Array): void {
    const total = field.length, worn = 0.25 * cell;
    const core = new Float32Array(total), deep = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
        deep[i] = field[i]! <= -worn ? 1 : 0;
        core[i] = deep[i] ? field[i]! + worn : INF;
    }
    chamfer(core, deep, dims, cell);
    const thin = new Float32Array(total), seed = new Uint8Array(total);
    let any = false;
    for (let i = 0; i < total; i++) {
        const d = field[i]!;
        seed[i] = sheet[i] || (Math.abs(d) < 2 * cell && core[i]! - worn - d > 0.25 * cell) ? 1 : 0;
        thin[i] = seed[i] ? Math.abs(d) : INF;
        if (seed[i]) any = true;
    }
    if (!any) return;
    chamfer(thin, seed, dims, cell, CHAMFER_FLOOR);
    for (let i = 0; i < total; i++) field[i] = Math.min(field[i]!, thin[i]! - inflate);
}
