// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    surface.ts
 * @brief   The ground as one set of triangles: what is drawn near the eye, what is collided with and what a query answers.
 *
 * @details The ground is the lattice of `cellSize` cells in the terrain's space (a node at every multiple of the cell), each node as
 *          high as the source says there (an area's nodes past its edge take the edge's height), and each cell cut in two along the
 *          diagonal from its (1, 0) corner to its (0, 1) corner. That is the finest level the quadtree draws (a patch's vertices fall
 *          on the lattice and are cut the same way), the triangles collision is built from, and what `heightAt` and `normalAt` read, so
 *          all three agree to the GPU's 16-bit height encoding. Coarser levels farther from the eye are drawn coarser; nothing collides
 *          with them. The rule does not change with the camera, the order tiles are made in, or a reload.
 */
import type { TerrainSource } from './source';
import { copyCollisionPatchIndices, TERRAIN_PATCH_CELLS } from './patchTopology';
import { clipSurfaceTile } from './surfaceTileClip';

/** Cells along a collision tile's side. */
export const TILE_CELLS = TERRAIN_PATCH_CELLS;

/** A tile's triangles: positions relative to its corner (x0, 0, z0) in the terrain's space, wound counter-clockwise from above. */
export interface SurfaceTile { x0: number; z0: number; positions: Float32Array; indices: Uint32Array }

type CellSample = [number, number, number, number, number, number];
const TRIANGLE_EDGE_TOLERANCE = 1e-9;

function rayOverlapsCellHeight(entryY: number, exitY: number, originYMagnitude: number,
                               a: number, b: number, c: number, d: number): boolean {
    const low = Math.min(a, b, c, d), high = Math.max(a, b, c, d);
    // Include edge hits and the height extrapolation allowed by the triangle test's barycentric tolerance.
    const margin = 4 * TRIANGLE_EDGE_TOLERANCE * (high - low)
        + 8 * Number.EPSILON * Math.max(originYMagnitude, Math.abs(low), Math.abs(high));
    return !(Math.min(entryY, exitY) > high + margin || Math.max(entryY, exitY) < low - margin);
}

/** At the closed upper edge of a finite surface, the triangle lies on the inside. */
function cellIndex(at: number, cell: number, upper?: number): number {
    const index = Math.floor(at / cell);
    return at === upper && index * cell >= upper ? index - 1 : index;
}

function triangleHeight([a, b, c, d, fx, fz]: CellSample): number {
    return fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
}

function triangleNormal([a, b, c, d, fx, fz]: CellSample, cell: number): [number, number, number] {
    const first = fx + fz <= 1;
    const sx = (first ? b - a : d - c) / cell, sz = (first ? c - a : d - b) / cell;
    const len = Math.hypot(sx, 1, sz);
    return [-sx / len, 1 / len, -sz / len];
}

export class TerrainSurface {
    constructor(readonly source: TerrainSource, readonly cell: number,
        private readonly hasHeightSample?: (x: number, z: number) => boolean) {}

    /** The height of lattice node (i, k), or null where the source has not answered. Off an area it is its nearest edge's, as the pages have it. */
    node(i: number, k: number): number | null {
        let x = i * this.cell, z = k * this.cell;
        const b = this.source.bounds;
        if (b) {
            x = Math.min(Math.max(x, b[0]), b[2]);
            z = Math.min(Math.max(z, b[1]), b[3]);
        }
        return this.source.height(x, z);
    }

    /** Whether (x, z) is on the ground: inside an area, anywhere for ground without end. */
    covers(x: number, z: number): boolean {
        const b = this.source.bounds;
        return !b || (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3]);
    }

    /** Whether a surface triangle can exist here, even if its heights are still loading. */
    hasGroundCell(x: number, z: number): boolean {
        if (!this.covers(x, z)) return false;
        const bounds = this.source.bounds, cell = this.cell;
        return !this.cellHasHole(cellIndex(x, cell, bounds?.[2]), cellIndex(z, cell, bounds?.[3]));
    }

    private nodeIsMissing(i: number, k: number): boolean {
        return this.hasHeightSample?.(i * this.cell, k * this.cell) === false;
    }

    private cellHasHole(i: number, k: number): boolean {
        return !!this.hasHeightSample && (this.nodeIsMissing(i, k) || this.nodeIsMissing(i + 1, k) ||
            this.nodeIsMissing(i, k + 1) || this.nodeIsMissing(i + 1, k + 1));
    }

    /** The height at (x, z) on its cell's triangle, or null off the ground or where a corner is not known yet. */
    height(x: number, z: number): number | null {
        const c = this.corners(x, z);
        return c && triangleHeight(c);
    }

    /** The normal of the triangle under (x, z), or null where its height is not known. */
    normal(x: number, z: number): [number, number, number] | null {
        const c = this.corners(x, z);
        return c && triangleNormal(c, this.cell);
    }

    /** Read both properties of the same triangle from one set of heights. */
    sample(x: number, z: number): { height: number; normal: [number, number, number] } | null {
        const c = this.corners(x, z);
        return c && { height: triangleHeight(c), normal: triangleNormal(c, this.cell) };
    }

    /** Tile (tx, tz)'s triangles inside the ground, or null off it or while a node is unknown. */
    tile(tx: number, tz: number): SurfaceTile | null {
        const n = TILE_CELLS, side = n + 1;
        const x0 = tx * n * this.cell, z0 = tz * n * this.cell, span = n * this.cell;
        const bounds = this.source.bounds;
        if (bounds && (x0 >= bounds[2] || x0 + span <= bounds[0] || z0 >= bounds[3] || z0 + span <= bounds[1])) return null;
        const positions = new Float32Array(side * side * 3);
        let missing: Uint8Array | undefined;
        for (let k = 0; k <= n; k++) for (let i = 0; i <= n; i++) {
            const ix = tx * n + i, iz = tz * n + k, index = k * side + i;
            const h = this.node(ix, iz);
            if (h === null) {
                if (!this.nodeIsMissing(ix, iz)) return null;
                missing ??= new Uint8Array(side * side);
                missing[index] = 1;
                continue;
            }
            positions[index * 3] = i * this.cell;
            positions[index * 3 + 1] = h;
            positions[index * 3 + 2] = k * this.cell;
        }
        let indices = copyCollisionPatchIndices();
        if (missing) {
            // Queries need all four heights of a cell, so omit both triangles at a hole.
            let kept = 0;
            for (let i = 0; i < indices.length; i += 6) {
                if (missing[indices[i]!] || missing[indices[i + 1]!] || missing[indices[i + 2]!] || missing[indices[i + 5]!]) continue;
                indices.copyWithin(kept, i, i + 6);
                kept += 6;
            }
            if (!kept) return null;
            indices = indices.subarray(0, kept);
        }
        const tile = { x0, z0, positions, indices };
        return bounds && (x0 < bounds[0] || x0 + span > bounds[2] || z0 < bounds[1] || z0 + span > bounds[3])
            ? clipSurfaceTile(tile, bounds) : tile;
    }

    /**
     * Where the ray from (ox, oy, oz) along (dx, dy, dz) first meets the ground, within `maxDistance` (along the direction, normalised):
     * the distance, the point and the triangle's normal; null where it meets none (or crosses ground not known yet). Exact against the
     * triangles: it walks the lattice cell by cell under the ray and meets each cell's two.
     */
    raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDistance: number):
        { distance: number; point: [number, number, number]; normal: [number, number, number] } | null {
        const len = Math.hypot(dx, dy, dz);
        if (len <= 0) return null;
        dx /= len; dy /= len; dz /= len;
        // A cursor may be kilometres outside an area. Walk only the part of the ray
        // that can meet its terrain, even when the camera starts far beyond the terrain bounds.
        let entry = 0, exit = maxDistance;
        const clip = (origin: number, direction: number, lo: number, hi: number): boolean => {
            if (direction === 0) return origin >= lo && origin <= hi;
            const a = (lo - origin) / direction, b = (hi - origin) / direction;
            entry = Math.max(entry, Math.min(a, b));
            exit = Math.min(exit, Math.max(a, b));
            return entry <= exit;
        };
        const bounds = this.source.bounds;
        if (!clip(oy, dy, this.source.minHeight, this.source.maxHeight)) return null;
        if (bounds && (!clip(ox, dx, bounds[0], bounds[2]) || !clip(oz, dz, bounds[1], bounds[3]))) return null;
        const c = this.cell;
        // Over the cells the ray's shadow on the ground crosses, in order (Amanatides and Woo).
        const x = ox + entry * dx, z = oz + entry * dz;
        // Roundoff at the slab entry can put the starting cell just outside it.
        let i = cellIndex(bounds ? Math.min(Math.max(x, bounds[0]), bounds[2]) : x, c, bounds?.[2]);
        let k = cellIndex(bounds ? Math.min(Math.max(z, bounds[1]), bounds[3]) : z, c, bounds?.[3]);
        const si = dx > 0 ? 1 : -1, sk = dz > 0 ? 1 : -1;
        const crossing = (index: number, step: number, origin: number, direction: number): number =>
            direction === 0 ? Infinity : ((index + (step > 0 ? 1 : 0)) * c - origin) / direction;
        if (!(entry <= exit)) return null;
        let ti = crossing(i, si, ox, dx), tk = crossing(k, sk, oz, dz);
        // An entry exactly on a grid edge can belong to the cell the ray is leaving.
        if (entry < exit) {
            if (ti === entry) {
                i += si;
                ti = crossing(i, si, ox, dx);
            }
            if (tk === entry) {
                k += sk;
                tk = crossing(k, sk, oz, dz);
            }
        }
        let a = this.node(i, k), b = this.node(i + 1, k), cc = this.node(i, k + 1), d = this.node(i + 1, k + 1);
        // The two triangles share these four vertices at every step of the walk.
        const p00 = [0, 0, 0], p10 = [0, 0, 0], p01 = [0, 0, 0], p11 = [0, 0, 0];
        const triangles = [[p00, p01, p10], [p10, p01, p11]] as const;
        const originYMagnitude = Math.abs(oy);
        let entryY = oy + dy * entry;
        for (let steps = 1; ; steps++) {
            if ((a === null || b === null || cc === null || d === null) && !this.cellHasHole(i, k)) return null;
            const next = Math.min(ti, tk);
            // A ray ending in this cell can go straight to the triangle test.
            const crossesEdge = next < exit;
            const nextY = crossesEdge && dy !== 0 ? oy + dy * next : entryY;
            if (a !== null && b !== null && cc !== null && d !== null &&
                (!crossesEdge || rayOverlapsCellHeight(entryY, nextY, originYMagnitude, a, b, cc, d))) {
                const x0 = i * c, z0 = k * c;
                // The cell's two triangles, cut from its (1, 0) corner to its (0, 1) corner, as the patch is.
                p00[0] = p01[0] = x0;
                p10[0] = p11[0] = x0 + c;
                p00[2] = p10[2] = z0;
                p01[2] = p11[2] = z0 + c;
                p00[1] = a; p10[1] = b; p01[1] = cc; p11[1] = d;
                let closest: { distance: number; point: [number, number, number]; normal: [number, number, number] } | null = null;
                for (const [p0, p1, p2] of triangles) {
                    const hit = rayTriangle(ox, oy, oz, dx, dy, dz, p0, p1, p2);
                    if (hit && hit.t <= maxDistance && (!closest || hit.t < closest.distance)) {
                        const x = ox + dx * hit.t, z = oz + dz * hit.t;
                        if (this.covers(x, z)) closest = { distance: hit.t, point: [x, oy + dy * hit.t, z], normal: hit.n };
                    }
                }
                if (closest) return closest;
            }
            if (steps === 1_000_000 || !Number.isFinite(next) || next > exit) return null;
            entryY = nextY;
            // Compute crossing times from their grid edges so additions cannot drift apart at a corner.
            if (ti === tk) {
                const shared = sk > 0 ? (si > 0 ? d : cc) : (si > 0 ? b : a);
                i += si;
                k += sk;
                ti = crossing(i, si, ox, dx);
                tk = crossing(k, sk, oz, dz);
                a = si > 0 && sk > 0 ? shared : this.node(i, k);
                b = si < 0 && sk > 0 ? shared : this.node(i + 1, k);
                cc = si > 0 && sk < 0 ? shared : this.node(i, k + 1);
                d = si < 0 && sk < 0 ? shared : this.node(i + 1, k + 1);
                continue;
            }
            // Adjacent cells share the two heights on the edge the ray just crossed.
            if (ti < tk) {
                i += si;
                ti = crossing(i, si, ox, dx);
                if (si > 0) {
                    a = b; cc = d;
                    b = this.node(i + 1, k); d = this.node(i + 1, k + 1);
                } else {
                    b = a; d = cc;
                    a = this.node(i, k); cc = this.node(i, k + 1);
                }
            } else {
                k += sk;
                tk = crossing(k, sk, oz, dz);
                if (sk > 0) {
                    a = cc; b = d;
                    cc = this.node(i, k + 1); d = this.node(i + 1, k + 1);
                } else {
                    cc = a; d = b;
                    a = this.node(i, k); b = this.node(i + 1, k);
                }
            }
        }
    }

    /** The four corners of the cell under (x, z) and where in it the point is, or null. */
    private corners(x: number, z: number): CellSample | null {
        if (!this.covers(x, z)) return null;
        const bounds = this.source.bounds;
        const u = x / this.cell, v = z / this.cell;
        const i = cellIndex(x, this.cell, bounds?.[2]), k = cellIndex(z, this.cell, bounds?.[3]);
        const a = this.node(i, k), b = this.node(i + 1, k), c = this.node(i, k + 1), d = this.node(i + 1, k + 1);
        if (a === null || b === null || c === null || d === null) return null;
        return [a, b, c, d, u - i, v - k];
    }
}

/** Where a ray (unit direction) meets a triangle from either side, and the triangle's upward normal; null where it misses. */
function rayTriangle(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number,
                     p0: readonly number[], p1: readonly number[], p2: readonly number[]): { t: number; n: [number, number, number] } | null {
    const e1x = p1[0]! - p0[0]!, e1y = p1[1]! - p0[1]!, e1z = p1[2]! - p0[2]!;
    const e2x = p2[0]! - p0[0]!, e2y = p2[1]! - p0[1]!, e2z = p2[2]! - p0[2]!;
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const x = dx * nx, y = dy * ny, z = dz * nz;
    const det = -(x + y + z);
    // Detect cancellation in the dot product without an absolute cutoff that
    // depends on the triangle area or rejects a shallow ray over flat ground.
    const roundoff = 4 * Number.EPSILON * (Math.abs(x) + Math.abs(y) + Math.abs(z));
    if (!(Math.abs(det) > roundoff)) return null;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const sx = ox - p0[0]!, sy = oy - p0[1]!, sz = oz - p0[2]!;
    const u = (sx * px + sy * py + sz * pz) / det;
    if (!(u >= -TRIANGLE_EDGE_TOLERANCE && u <= 1 + TRIANGLE_EDGE_TOLERANCE)) return null;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) / det;
    if (!(v >= -TRIANGLE_EDGE_TOLERANCE && u + v <= 1 + TRIANGLE_EDGE_TOLERANCE)) return null;
    const t = (e2x * qx + e2y * qy + e2z * qz) / det;
    if (t < 0 || !Number.isFinite(t)) return null;
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const l = Math.hypot(nx, ny, nz) || 1;
    return { t, n: [nx / l, ny / l, nz / l] };
}
