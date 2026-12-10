// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { packWaterMesh, oceanReach } from './waterMesh';
import type { Vec3 } from '../types';
import type { MeshData } from '../asset/meshFormat';
import type { WaterField, WaterZoneData } from './zone';

export interface TileLayout {
    tile: number;
    divisions: number;
    halfX: number;
    halfZ: number;
    lodScale: number;
    collapse: number;
}
export interface WaterTile {
    x: number;
    z: number;
    level: number;
    /** Its parent has to stay split to represent the shore or the zone's bounds. */
    morphLocked?: true;
}
type Coverage = 'wet' | 'dry' | 'mixed';
type Eye = readonly [number, number, number];

/** Resolve a WaterZone into a base tile size and independent half-extents in the XZ plane. */
export function waterTileLayout(zone: WaterZoneData): TileLayout {
    const divisions = 2 ** Math.max(1, Math.min(6, Math.round(zone.tessellationFactor ?? 3)));
    const tile = zone.tileSize > 0 ? zone.tileSize : Math.max(zone.cellSize, 1e-4) * divisions;
    const legacy = Math.max(1, Math.ceil(oceanReach(zone.cells, zone.rings, zone.cellSize) / tile));
    const count = (v: number) => Math.max(1, Math.min(256, Math.round(v > 0 ? v : legacy)));
    return {
        tile,
        divisions,
        halfX: count(zone.extentInTiles?.x),
        halfZ: count(zone.extentInTiles?.y),
        lodScale: Math.max(0.5, Math.min(zone.lodScale ?? 1, 4)),
        collapse: zone.forceCollapseDensityLevel ?? -1,
    };
}

/** Summed wet texels. A rectangle query includes its bilinear neighbours and the whole swash band. */
export function waterCoverage(field: WaterField, swash: number) {
    const { minX, minZ, sizeX, sizeZ, nx, nz } = field.grid;
    const stride = nx + 1;
    const bits = new Uint32Array(stride * (nz + 1));
    for (let j = 0; j < nz; j++) {
        let row = 0;
        for (let i = 0; i < nx; i++) {
            if (field.shore[j * nx + i]! >= -swash) row++;
            bits[(j + 1) * stride + i + 1] = bits[j * stride + i + 1]! + row;
        }
    }
    return (x: number, z: number, span: number): Coverage => {
        const outside = field.ocean ? 'wet' : 'dry';
        if (nx < 2 || nz < 2 || x > minX + sizeX || z > minZ + sizeZ || x + span < minX || z + span < minZ) return outside;
        const i0 = Math.max(0, Math.floor(((x - minX) / sizeX) * (nx - 1))),
            i1 = Math.min(nx - 1, Math.ceil(((x + span - minX) / sizeX) * (nx - 1))) + 1;
        const j0 = Math.max(0, Math.floor(((z - minZ) / sizeZ) * (nz - 1))),
            j1 = Math.min(nz - 1, Math.ceil(((z + span - minZ) / sizeZ) * (nz - 1))) + 1;
        const sum = bits[j1 * stride + i1]! - bits[j1 * stride + i0]! - bits[j0 * stride + i1]! + bits[j0 * stride + i0]!;
        const inside = sum === 0 ? 'dry' : sum === (j1 - j0) * (i1 - i0) ? 'wet' : 'mixed';
        const crossing = x < minX || z < minZ || x + span > minX + sizeX || z + span > minZ + sizeZ;
        return crossing && inside !== outside ? 'mixed' : inside;
    };
}

/** Inward-facing world-space clip planes of the resolved camera, including orthographic views. */
export function waterViewPlanes(matrix: Float32Array, origin?: Vec3): number[][] {
    const planes: number[][] = [];
    for (let axis = 0; axis < 3; axis++)
        for (const sign of [-1, 1]) {
            const plane = [0, 4, 8, 12].map((i) => matrix[i + 3]! + sign * matrix[i + axis]!);
            if (origin) plane[3] = plane[3]! - (plane[0]! * origin.x + plane[1]! * origin.y + plane[2]! * origin.z);
            planes.push(plane);
        }
    return planes;
}

/**
 * The tiles of the water to draw: split finer near the eye, left out where they are dry or outside `planes`.
 *
 * `widen` (the sine of an angle) lets a tile in that misses a plane by no more than that angle seen from the eye: the selection a mesh is
 * built from, so that turning the view does not leave its edge before the next build. The tiles a widened selection holds are the same
 * tiles, split the same way, as the plain one's and more: culling only prunes, and how a tile splits depends on the eye alone.
 */
export function selectWaterTiles(
    layout: TileLayout,
    originX: number,
    originZ: number,
    eye: Eye,
    low: number,
    high: number,
    coverage: (x: number, z: number, span: number) => Coverage,
    planes: readonly number[][] = [],
    widen = 0,
): WaterTile[] {
    const { tile, halfX, halfZ, lodScale, collapse } = layout;
    const lengths = planes.map(([a, b, c]) => Math.hypot(a!, b!, c!));
    /** Whether any corner of the box lies inside the plane, or outside it by less than `widen` of its distance from the eye. */
    const reaches = (k: number, x: number, z: number, span: number): boolean => {
        const [a, b, c, d] = planes[k]!;
        const slack = widen * lengths[k]!;
        for (const cx of [x, x + span]) for (const cy of [low, high]) for (const cz of [z, z + span]) {
            const value = a! * cx + b! * cy + c! * cz + d!;
            if (value >= 0 || value + slack * Math.hypot(cx - eye[0], cy - eye[1], cz - eye[2]) >= 0) return true;
        }
        return false;
    };
    const width = halfX * 2,
        height = halfZ * 2;
    const selected: WaterTile[] = [];
    function visit(i: number, j: number, level: number, morphLocked: boolean): void {
        if (i >= width || j >= height) return;
        const side = 2 ** level,
            x = originX + i * tile,
            z = originZ + j * tile,
            span = side * tile;
        for (let k = 0; k < planes.length; k++) {
            const [a, b, c, d] = planes[k]!;
            if (a! * (a! < 0 ? x : x + span) + b! * (b! < 0 ? low : high) + c! * (c! < 0 ? z : z + span) + d! >= 0) continue;
            if (!(widen > 0 && reaches(k, x, z, span))) return;
        }
        const water = coverage(x, z, span);
        if (water === 'dry') return;
        const distance = Math.hypot(
            Math.max(x - eye[0], 0, eye[0] - x - span),
            Math.max(low - eye[1], 0, eye[1] - high),
            Math.max(z - eye[2], 0, eye[2] - z - span),
        );
        const mustSplit = i + side > width || j + side > height
            || (water === 'mixed' && (collapse < 0 || level < collapse));
        if (level > 0 && (mustSplit || distance < span * lodScale)) {
            const half = side / 2;
            visit(i, j, level - 1, mustSplit);
            visit(i + half, j, level - 1, mustSplit);
            visit(i, j + half, level - 1, mustSplit);
            visit(i + half, j + half, level - 1, mustSplit);
        } else selected.push({ x: i, z: j, level, ...(morphLocked ? { morphLocked: true } : {}) });
    }
    visit(0, 0, Math.ceil(Math.log2(Math.max(width, height))), true);
    return selected;
}

/** A rectangle of the water's xz plane, [minX, minZ, maxX, maxZ] in world units. */
export type WaterRect = readonly [number, number, number, number];

/**
 * Whether a selected tile is drawn by the distant program: all of it at least `near` from the eye (measured as {@link selectWaterTiles}
 * measures, the box between `low` and `high`), and none of it under a rectangle whose contents only the near program draws (a ripple
 * window). A `near` of 0 or less keeps every tile near.
 */
export function waterTileIsDistant(
    layout: TileLayout, tile: WaterTile, originX: number, originZ: number, eye: Eye, low: number, high: number, near: number,
    nearOnly: readonly WaterRect[],
): boolean {
    if (!(near > 0)) return false;
    const span = 2 ** tile.level * layout.tile,
        x = originX + tile.x * layout.tile,
        z = originZ + tile.z * layout.tile;
    for (const [x0, z0, x1, z1] of nearOnly) if (x < x1 && x + span > x0 && z < z1 && z + span > z0) return false;
    const distance = Math.hypot(
        Math.max(x - eye[0], 0, eye[0] - x - span),
        Math.max(low - eye[1], 0, eye[1] - high),
        Math.max(z - eye[2], 0, eye[2] - z - span),
    );
    return distance >= near;
}

interface WaterTileMesh extends MeshData {
    /** Exclusive end of each tile's index range, in selection order. */
    tileEnds: number[];
}

/** Indexed, alternating triangle diagonals. On a mixed-density boundary the fine indices
 * use the coarser edge's actual vertices. Both faces share the same wave and morph data. */
export function buildWaterTiles(layout: TileLayout, tiles: readonly WaterTile[], wire: boolean, apron: boolean): WaterTileMesh {
    const n = layout.divisions,
        unit = layout.tile / n,
        width = 2 * layout.halfX * n,
        height = 2 * layout.halfZ * n;
    const positions: number[] = [],
        colours: number[] = [],
        indices: number[] = [],
        tileEnds: number[] = [];
    const shared = new Map<number, number>();
    const byLevel = Array.from({ length: 10 }, () => new Map<number, WaterTile>());
    for (const t of tiles) byLevel[t.level]!.set(t.z * 1024 + t.x, t);
    function neighbour(x: number, z: number): number {
        if (x < 0 || z < 0 || x >= 2 * layout.halfX || z >= 2 * layout.halfZ) return 0;
        for (let level = 0; level < byLevel.length; level++) {
            const step = 2 ** level;
            if (byLevel[level]!.has(Math.floor(z / step) * step * 1024 + Math.floor(x / step) * step)) return level;
        }
        return 0;
    }
    const face = (a: number, b: number, c: number) => {
        if (a !== b && b !== c && a !== c) indices.push(a, b, c);
    };
    for (const { x, z, level, morphLocked } of tiles) {
        const step = 2 ** level;
        const sides = [
            neighbour(x - 0.5, z + step / 2),
            neighbour(x + step + 0.5, z + step / 2),
            neighbour(x + step / 2, z - 0.5),
            neighbour(x + step / 2, z + step + 0.5),
        ];
        const local = new Int32Array((n + 1) * (n + 1));
        for (let j = 0; j <= n; j++)
            for (let i = 0; i <= n; i++) {
                let gx = x * n + i * step,
                    gz = z * n + j * step;
                let edge = level;
                if (i === 0 || i === n) {
                    edge = Math.max(edge, sides[i === 0 ? 0 : 1]!);
                    gz = Math.floor(gz / 2 ** edge) * 2 ** edge;
                }
                if (j === 0 || j === n) {
                    const along = Math.max(level, sides[j === 0 ? 2 : 3]!);
                    gx = Math.floor(gx / 2 ** along) * 2 ** along;
                    edge = Math.max(edge, along);
                }
                const key = gz * (width + 1) + gx,
                    boundary = i === 0 || j === 0 || i === n || j === n;
                let id = boundary ? shared.get(key) : undefined;
                if (id === undefined) {
                    id = positions.length / 3;
                    if (boundary) shared.set(key, id);
                    positions.push(gx * unit, 0, gz * unit);
                    const outer = gx === 0 || gz === 0 || gx === width || gz === height;
                    // Green marks the apron, a fixed shoreline/bounds vertex, or a morphable vertex.
                    colours.push(edge / 15, apron && outer ? 0 : morphLocked ? 0.625 : 1, 0, 1);
                } else {
                    colours[id * 4] = Math.max(colours[id * 4]!, edge / 15);
                    // A shared vertex stays in place when either tile needs it to hold the boundary.
                    if (morphLocked) colours[id * 4 + 1] = Math.min(colours[id * 4 + 1]!, 0.625);
                }
                local[j * (n + 1) + i] = id;
            }
        for (let j = 0; j < n; j++)
            for (let i = 0; i < n; i++) {
                const k = j * (n + 1) + i,
                    a = local[k]!,
                    b = local[k + n + 1]!,
                    c = local[k + 1]!,
                    d = local[k + n + 2]!;
                if ((i + j) % 2 === 0) {
                    face(a, b, d);
                    face(a, d, c);
                } else {
                    face(a, b, c);
                    face(c, b, d);
                }
            }
        tileEnds.push(indices.length);
    }
    if (!wire) return { ...packWaterMesh(positions, colours, indices), tileEnds };
    const p: number[] = [],
        c: number[] = [],
        elements: number[] = [];
    for (const id of indices) {
        const corner = elements.length % 3;
        p.push(positions[id * 3]!, positions[id * 3 + 1]!, positions[id * 3 + 2]!);
        c.push(colours[id * 4]!, colours[id * 4 + 1]!, corner === 0 ? 1 : 0, corner === 1 ? 1 : 0);
        elements.push(elements.length);
    }
    return { ...packWaterMesh(p, c, elements), tileEnds };
}

/** Four strips extend the finite, rectangular water zone to the horizon. The inner rim
 * overlaps the tiled edge just under sea level so waves cannot open a slit to the sky. */
export function buildWaterApron(l: TileLayout, extent: number, drop: number, wire: boolean): MeshData | null {
    const x = l.tile * l.halfX,
        z = l.tile * l.halfZ;
    if (extent <= Math.max(x, z)) return null;
    const inner = [
            [-x, -z],
            [x, -z],
            [x, z],
            [-x, z],
        ],
        outer = [
            [-extent, -extent],
            [extent, -extent],
            [extent, extent],
            [-extent, extent],
        ];
    const p: number[] = [],
        c: number[] = [],
        i: number[] = [];
    for (let side = 0; side < 4; side++) {
        const next = (side + 1) % 4;
        for (const [ring, index] of [
            [inner, side],
            [inner, next],
            [outer, side],
            [inner, next],
            [outer, next],
            [outer, side],
        ] as const) {
            const q = ring[index]!,
                k = i.length;
            const overlap = ring === inner ? Math.min(l.tile * 0.02, x * 0.01, z * 0.01) : 0;
            p.push(x + q[0]! - Math.sign(q[0]!) * overlap, -drop, z + q[1]! - Math.sign(q[1]!) * overlap);
            c.push(1, 0, wire && k % 3 === 0 ? 1 : 0, wire ? Number(k % 3 === 1) : 1);
            i.push(k);
        }
    }
    return packWaterMesh(p, c, i);
}

/** Split only the indices of one conforming mesh. Each triangle belongs to exactly one
 * surface or junction material, and boundary vertices keep their identical morph data. */
export function waterMaterialMeshes(data: WaterTileMesh, distant: readonly boolean[], materialAt?: (x: number, z: number) => number): Map<number, MeshData> {
    // Each triangle's piece first, counted per piece, so each piece's indices are laid into an array of its size: a mesh rebuilt while
    // the view moves is split on the frame it is needed, and pushing a large water's triangles one by one cost that frame its budget.
    const triangles = data.indices.length / 3;
    const pieceOf = new Int32Array(triangles);
    const counts = new Map<number, number>();
    const bytes = new DataView(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength);
    const position = data.channels[0]!.offset;
    let begin = 0;
    for (const [tile, end] of data.tileEnds.entries()) {
        const tier = Number(distant[tile] ?? false);
        for (let i = begin; i < end; i += 3) {
            let source = 0;
            if (materialAt) {
                let x = 0, z = 0;
                for (let v = 0; v < 3; v++) {
                    const offset = data.indices[i + v]! * data.vertexStride + position;
                    x += bytes.getFloat32(offset, true);
                    z += bytes.getFloat32(offset + 8, true);
                }
                source = materialAt(x / 3, z / 3);
            }
            const id = source * 2 + tier;
            pieceOf[i / 3] = id;
            counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        begin = end;
    }
    const meshes = new Map<number, MeshData>();
    if (counts.size === 1) {
        meshes.set(counts.keys().next().value!, data);
        return meshes;
    }
    // Each piece's vertices are numbered in the order its triangles first name them, and copied in that order.
    const stride = data.vertexStride;
    const remap = new Int32Array(data.vertexCount);
    // Copied a word at a time where the vertices lie on words, as built water's do.
    const words = stride % 4 === 0 && data.vertices.byteOffset % 4 === 0 ? new Uint32Array(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength / 4) : null;
    for (const [id, count] of counts) {
        remap.fill(-1);
        const indices = new Uint32Array(count * 3);
        const used: number[] = [];
        let n = 0;
        for (let t = 0; t < triangles; t++) {
            if (pieceOf[t] !== id) continue;
            for (let v = 0; v < 3; v++) {
                const old = data.indices[t * 3 + v]!;
                let index = remap[old]!;
                if (index < 0) {
                    index = remap[old] = used.length;
                    used.push(old);
                }
                indices[n++] = index;
            }
        }
        const vertices = new Uint8Array(used.length * stride);
        if (words) {
            const to = new Uint32Array(vertices.buffer), step = stride / 4;
            for (let k = 0; k < used.length; k++) for (let w = 0, from = used[k]! * step, at = k * step; w < step; w++) to[at + w] = words[from + w]!;
        } else for (let k = 0; k < used.length; k++) vertices.set(data.vertices.subarray(used[k]! * stride, (used[k]! + 1) * stride), k * stride);
        meshes.set(id, { ...data, vertices, vertexCount: used.length, indices });
    }
    return meshes;
}
