// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    quadtree.ts
 * @brief   CDLOD quadtree around the eye: one patch per node, finer near, geomorphed so levels meet without cracks.
 */

import { orthographicGroundPoint } from '../camera/orthographic';
import type { Vec3 } from '../types';

import { fitPageFloor, fitPageRange } from './pageFit';

/** Patch tint stores (level + 1) / this value, including the coarsest level. */
export const TERRAIN_LEVEL_ENCODING = 64;
export const TERRAIN_EDGE_ENCODING = 512;
export const TERRAIN_CORNER_ENCODING = 512;

/** Double the root span until it covers the requested reach. */
export function terrainLevelCount(base: number, reach: number): number {
    let levels = 1;
    for (let span = base; span < reach && levels < TERRAIN_LEVEL_ENCODING; span *= 2) levels++;
    return levels;
}

/** One square of ground to draw: its level (0 the finest), its place in that level's grid, and its extent in the terrain's space. */
export interface TerrainNode {
    level: number;
    ix: number;
    iz: number;
    x0: number;
    z0: number;
    size: number;
}

export type TerrainLodEye = readonly [number, number, number];

/** What the tree is cut by. */
export interface QuadtreeParams {
    /** The side of a level-0 node, in world units. */
    leafSize: number;
    /** How many levels there are: the top one's nodes are `leafSize * 2^(levels - 1)` across. */
    levels: number;
    /** The distance within which level 0 is drawn; each level's is twice the one below's. */
    range0: number;
    /** Keep the ordinary split range outside a zoomed camera's ground footprint. */
    zoom?: { bounds: TerrainZoomBounds; baseRange: number };
    /** The finite source area, [minX, minZ, maxX, maxZ]. */
    bounds: readonly [number, number, number, number] | null;
    /** Streaming radius for an infinite source. Defaults to the top level's detail range. */
    reach?: number;
    /** Other views that share the same ground cut. */
    otherEyes?: readonly TerrainLodEye[];
    /** The least and most height the ground has: the vertical extent every node's box is measured with. */
    minHeight: number;
    maxHeight: number;
}

/** The range of level `level`: where its nodes end and the next level's begin. */
export function levelRange(p: Pick<QuadtreeParams, 'range0'>, level: number): number {
    return p.range0 * 2 ** level;
}

/**
 * The nodes to draw for an eye at (ex, ey, ez), coarse to fine. Every place in the area (or within the top range of the eye, for an
 * infinite ground) is covered by exactly one node.
 */
export function selectNodes(p: QuadtreeParams, ex: number, ey: number, ez: number): TerrainNode[] {
    return selectWithinBudget(p, ex, ey, ez, Infinity);
}

export type TerrainBounds = NonNullable<QuadtreeParams['bounds']>;
/** The X/Z rectangle, optionally followed by the bounds along X+Z and X-Z. */
export type TerrainZoomBounds = TerrainBounds | readonly [...TerrainBounds, ...TerrainBounds];
type TerrainSelection = QuadtreeParams & { regions?: readonly TerrainBounds[] };

/** A candidate over budget only needs one extra node to prove it cannot fit. */
function selectWithinBudget(p: QuadtreeParams, ex: number, ey: number, ez: number, budget: number, finest = 0, motion?: TerrainMotion): TerrainNode[] {
    const out: TerrainNode[] = [];
    const top = p.levels - 1;
    const topSize = p.leafSize * 2 ** top;
    const reach = p.reach ?? levelRange(p, top);
    const region = (x: number, z: number): TerrainBounds => [x - reach, z - reach, x + reach, z + reach];
    const regions = p.bounds ? [p.bounds] : [region(ex, ez), ...(p.otherEyes?.map(other => region(other[0], other[2])) ?? [])];
    // Enumerate each view's roots, not a bounding box over the gaps between views.
    const visited = regions.length > 1 ? new Set<string>() : undefined;
    const selection: TerrainSelection = !p.bounds && p.reach !== undefined
        ? (visited ? { ...p, regions } : { ...p, bounds: regions[0]! })
        : p;
    for (const [minX, minZ, maxX, maxZ] of regions) {
        const i0 = Math.floor(minX / topSize), i1 = Math.ceil(maxX / topSize) - 1;
        const k0 = Math.floor(minZ / topSize), k1 = Math.ceil(maxZ / topSize) - 1;
        for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
            if (visited) {
                const key = nodeKey(top, i, k);
                if (visited.has(key)) continue;
                visited.add(key);
            }
            if (visit(selection, top, i, k, ex, ey, ez, out, budget, finest, motion)) return out;
        }
    }
    return balanceTerrainCut(selection, out, budget);
}

/** Bound the extra zoom detail by the perspective frustum inside the terrain height slab. */
export function terrainZoomBounds(eye: TerrainLodEye, forward: Vec3, fov: number, aspect: number, far: number,
                                  minHeight: number, maxHeight: number, right?: Vec3): TerrainZoomBounds {
    const half = Math.tan(fov * Math.PI / 360);
    if (right) return clippedZoomBounds(eye, forward, right, half * aspect, half, far, minHeight, maxHeight);
    // Without roll information any corner can be on the circumscribed circle.
    const spread = half * Math.hypot(1, aspect);
    const vertical = spread * Math.sqrt(Math.max(0, 1 - forward.y ** 2));
    let end = far;
    if (forward.y < -vertical) end = Math.min(end, (eye[1] - minHeight) / (-forward.y - vertical));
    if (forward.y > vertical) end = Math.min(end, (maxHeight - eye[1]) / (forward.y - vertical));
    end = Math.max(0, end);
    const x = eye[0] + end * forward.x, z = eye[2] + end * forward.z;
    const pad = end * spread;
    return [Math.min(eye[0], x - pad), Math.min(eye[2], z - pad),
        Math.max(eye[0], x + pad), Math.max(eye[2], z + pad)];
}

// The extrema are vertices of the clipped pyramid: the eye, the four far
// corners and intersections of its eight edges with the two height planes.
// Keep the apex instead of clipping at near so the result stays conservative.
function clippedZoomBounds(eye: TerrainLodEye, f: Vec3, r: Vec3, width: number, height: number,
                           far: number, low: number, high: number): TerrainZoomBounds {
    const ux = r.y * f.z - r.z * f.y, uy = r.z * f.x - r.x * f.z, uz = r.x * f.y - r.y * f.x;
    const bottom = low - eye[1], top = high - eye[1];
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    // A narrow diagonal view can spend most of its page budget in the
    // invisible corners of the rectangle. Bound the same vertices on two
    // more axes, still relative to the eye for distant worlds.
    let minSum = Infinity, minDiff = Infinity, maxSum = -Infinity, maxDiff = -Infinity;
    const include = (x: number, z: number) => {
        minSum = Math.min(minSum, x + z);
        minDiff = Math.min(minDiff, x - z);
        maxSum = Math.max(maxSum, x + z);
        maxDiff = Math.max(maxDiff, x - z);
        minX = Math.min(minX, x);
        minZ = Math.min(minZ, z);
        maxX = Math.max(maxX, x);
        maxZ = Math.max(maxZ, z);
    };
    if (bottom <= 0 && top >= 0) include(0, 0);
    const edge = (x: number, y: number, z: number, dx: number, dy: number, dz: number) => {
        if (dy === 0) return;
        const a = (bottom - y) / dy, b = (top - y) / dy;
        if (a >= 0 && a <= far) include(x + dx * a, z + dz * a);
        if (b >= 0 && b <= far) include(x + dx * b, z + dz * b);
    };
    for (let i = 0; i < 4; i++) {
        const w = i & 1 ? width : -width, h = i & 2 ? height : -height;
        const dx = f.x + w * r.x + h * ux, dy = f.y + w * r.y + h * uy, dz = f.z + w * r.z + h * uz;
        edge(0, 0, 0, dx, dy, dz);
        const x = far * dx, y = far * dy, z = far * dz;
        if (y >= bottom && y <= top) include(x, z);
        // A thin slab can cut the far face without containing any far corner.
        if (w < 0) edge(x, y, z, 2 * width * r.x, 2 * width * r.y, 2 * width * r.z);
        if (h < 0) edge(x, y, z, 2 * height * ux, 2 * height * uy, 2 * height * uz);
    }
    const sum = eye[0] + eye[2], diff = eye[0] - eye[2];
    return [eye[0] + minX, eye[2] + minZ, eye[0] + maxX, eye[2] + maxZ,
        sum + minSum, diff + minDiff, sum + maxSum, diff + maxDiff];
}

/**
 * Only parents can split. Every tested edge is on the level-one grid or a
 * coarser subset of it. A turn within those cells keeps every overlap test
 * identical, including the trials made while fitting the page budget.
 */
export function sameTerrainZoomCells(a: TerrainZoomBounds | undefined, b: TerrainZoomBounds | undefined, leafSize: number): boolean {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (!sameGridCell(a[i]!, b[i]!, 2 * leafSize)) return false;
    }
    return true;
}

function sameGridCell(a: number, b: number, step: number): boolean {
    if (a === b) return true;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const cell = Math.floor(lo / step);
    // Recheck at boundaries. With fractional cells, x0 + size and the next
    // cell's origin may round differently, even on the coarser grids.
    const margin = 4 * Number.EPSILON * Math.max(Math.abs(lo), Math.abs(hi), step);
    return lo > cell * step + margin && hi < (cell + 1) * step - margin;
}

interface SplitCheck {
    x: number;
    z: number;
    size: number;
    range: number;
    split: boolean;
}

export interface TerrainMotion {
    readonly origin: TerrainLodEye;
    radius: number;
    checks?: SplitCheck[];
}

/** Compare with the eye that ran selection, never the previous frame's eye. */
export function retainsTerrainCut(p: QuadtreeParams, motion: TerrainMotion, eye: TerrainLodEye): boolean {
    const [x, y, z] = motion.origin;
    if (!(Math.hypot(eye[0] - x, eye[1] - y, eye[2] - z) < motion.radius)) return false;
    if (motion.checks) {
        for (const check of motion.checks) {
            const distance = boxDistance(check.x, check.z, check.size, p.minHeight, p.maxHeight, eye[0], eye[1], eye[2]);
            if ((distance <= check.range) !== check.split) return false;
        }
    }
    if (p.bounds) return true;
    // Streaming clips even the leaves, so its edges use the finest grid.
    const r = p.reach;
    return r !== undefined && sameGridCell(x - r, eye[0] - r, p.leafSize) && sameGridCell(x + r, eye[0] + r, p.leafSize)
        && sameGridCell(z - r, eye[2] - r, p.leafSize) && sameGridCell(z + r, eye[2] + r, p.leafSize);
}

function overlapsTerrainBounds(bounds: TerrainZoomBounds, x0: number, z0: number, size: number): boolean {
    return x0 < bounds[2] && z0 < bounds[3] && x0 + size > bounds[0] && z0 + size > bounds[1];
}

function overlapsZoom(bounds: TerrainZoomBounds, x: number, z: number, size: number): boolean {
    if (!overlapsTerrainBounds(bounds, x, z, size)) return false;
    if (bounds.length === 4) return true;
    const sum = x + z, diff = x - z;
    return sum <= bounds[6] && sum + 2 * size >= bounds[4]
        && diff - size <= bounds[7] && diff + size >= bounds[5];
}

function withinTerrainBounds(p: TerrainSelection, x0: number, z0: number, size: number): boolean {
    if (p.regions) return p.regions.some(bounds => overlapsTerrainBounds(bounds, x0, z0, size));
    return !p.bounds || overlapsTerrainBounds(p.bounds, x0, z0, size);
}

function visit(p: TerrainSelection, level: number, ix: number, iz: number, ex: number, ey: number, ez: number,
    out: TerrainNode[], budget: number, finest: number, motion?: TerrainMotion): boolean {
    const size = p.leafSize * 2 ** level;
    const x0 = ix * size, z0 = iz * size;
    if (!withinTerrainBounds(p, x0, z0, size)) return false;
    const split = p.zoom && !overlapsZoom(p.zoom.bounds, x0, z0, size) ? p.zoom.baseRange : p.range0;
    const range = level > finest ? split * 2 ** (level - 1) : 0;
    const distance = level > finest ? boxDistance(x0, z0, size, p.minHeight, p.maxHeight, ex, ey, ez) : 0;
    if (motion && level > finest) {
        // Distance to a fixed box changes by at most the travel distance.
        const gap = Math.abs(distance - range) - 8 * Number.EPSILON * Math.max(distance, range);
        // Moving along a split boundary need not cross it. Recheck a bounded
        // number of close calls exactly, including those from rejected fits.
        // Every other decision still limits travel via the conservative radius.
        if (gap < p.leafSize / 8 && (motion.checks?.length ?? 0) < 16) {
            (motion.checks ??= []).push({ x: x0, z: z0, size, range, split: distance <= range });
        } else {
            motion.radius = Math.min(motion.radius, gap);
        }
    }
    if (level <= finest || (distance > range
        && !p.otherEyes?.some(eye => boxDistance(x0, z0, size, p.minHeight, p.maxHeight, ...eye) <= range))) {
        out.push({ level, ix, iz, x0, z0, size });
        return out.length > budget;
    }
    for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) {
        if (visit(p, level - 1, ix * 2 + dx, iz * 2 + dz, ex, ey, ez, out, budget, finest, motion)) return true;
    }
    return false;
}

/** How far the eye is from a node's box (its square, from the least to the most height). */
export function boxDistance(x0: number, z0: number, size: number, y0: number, y1: number, ex: number, ey: number, ez: number): number {
    const dx = Math.max(x0 - ex, 0, ex - (x0 + size));
    const dz = Math.max(z0 - ez, 0, ez - (z0 + size));
    return Math.hypot(dx, heightRangeDistance(y0, y1, ey), dz);
}

/** The vertical part of the patch selection and morph distance. */
export function heightRangeDistance(min: number, max: number, height: number): number {
    return Math.max(min - height, 0, height - max);
}

/** Place the orthographic LOD eye over the ground beneath its center ray. */
export function orthographicGroundEye(
    eye: readonly [number, number, number], forward: Vec3, minHeight: number, maxHeight: number, distance: number,
    bounds: QuadtreeParams['bounds'], clipHalfDepth?: number,
): [number, number, number] {
    // A near-horizontal ray needs a nearby reference. Endless ground follows
    // the camera instead of pulling its streaming cut back to the terrain origin.
    const center = {
        x: bounds ? (bounds[0] + bounds[2]) * 0.5 : eye[0],
        y: (minHeight + maxHeight) * 0.5,
        z: bounds ? (bounds[1] + bounds[3]) * 0.5 : eye[2],
    };
    const point = orthographicGroundPoint({ x: eye[0], y: eye[1], z: eye[2] }, forward, center, clipHalfDepth);
    return [point.x, maxHeight + distance, point.z];
}

/** The node one level up that holds this one. */
export function parentOf(n: TerrainNode, leafSize: number): TerrainNode {
    const level = n.level + 1, size = leafSize * 2 ** level;
    const ix = Math.floor(n.ix / 2), iz = Math.floor(n.iz / 2);
    return { level, ix, iz, x0: ix * size, z0: iz * size, size };
}

/** A node's key, for the pages and the pool. */
export function nodeKey(level: number, ix: number, iz: number): string {
    return `${level}:${ix}:${iz}`;
}

export const PATCH_SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;

function coarseTerrainNeighbour(node: TerrainNode, dx: number, dz: number, highest: number,
                                drawn: ReadonlyMap<string, TerrainNode>): TerrainNode | undefined {
    // A coarse neighbour can touch this edge only if it lies on that level's grid line.
    const boundary = dx ? node.ix + Number(dx > 0) : node.iz + Number(dz > 0);
    const x = node.ix + dx, z = node.iz + dz;
    for (let level = node.level + 2, stride = 4; level <= highest && boundary % stride === 0; level++, stride *= 2) {
        const other = drawn.get(nodeKey(level, Math.floor(x / stride), Math.floor(z / stride)));
        if (other) return other;
    }
    return undefined;
}

/** Split coarse neighbours until every shared edge can use the two-to-one shader morph. */
function balanceTerrainCut(p: TerrainSelection, nodes: TerrainNode[], budget: number): TerrainNode[] {
    // A fine node's parent was within range. Its box is at most two fine widths from a touching
    // coarse neighbour's box, so this range already forces that neighbour to split.
    if (p.levels < 3 || (!p.zoom && p.range0 > 2 * p.leafSize)) return nodes;
    const leaves = new Map<string, TerrainNode>();
    for (const node of nodes) leaves.set(nodeKey(node.level, node.ix, node.iz), node);
    for (const fine of leaves.values()) {
        for (const [dx, dz] of PATCH_SIDES) {
            const x = fine.ix + dx, z = fine.iz + dz;
            let coarse = coarseTerrainNeighbour(fine, dx, dz, p.levels - 1, leaves);
            // Inserting children also queues their other edges in the map iteration.
            while (coarse) {
                leaves.delete(nodeKey(coarse.level, coarse.ix, coarse.iz));
                const childLevel: number = coarse.level - 1;
                const size = coarse.size / 2;
                for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
                    const ix = coarse.ix * 2 + i, iz = coarse.iz * 2 + j;
                    const x0 = ix * size, z0 = iz * size;
                    if (withinTerrainBounds(p, x0, z0, size)) leaves.set(nodeKey(childLevel, ix, iz), { level: childLevel, ix, iz, x0, z0, size });
                }
                if (leaves.size > budget) return [...leaves.values()];
                if (childLevel === fine.level + 1) break;
                const stride = 2 ** (childLevel - fine.level);
                coarse = leaves.get(nodeKey(childLevel, Math.floor(x / stride), Math.floor(z / stride)));
            }
        }
    }
    return [...leaves.values()];
}

/** Join the fine side to a coarse fallback when the necessary ancestors are resident. */
export function balanceResidentTerrainCut(drawn: Map<string, TerrainNode>, wanted: Map<string, TerrainNode>,
                                         leafSize: number, highest: number, resident: (key: string) => boolean): boolean {
    let changed: boolean;
    let stitchable: boolean;
    do {
        changed = false;
        stitchable = true;
        for (const fine of drawn.values()) {
            for (const [dx, dz] of PATCH_SIDES) {
                const coarse = coarseTerrainNeighbour(fine, dx, dz, highest, drawn);
                if (!coarse) continue;
                let parent = fine;
                while (parent.level < coarse.level - 1) parent = parentOf(parent, leafSize);
                const requested = parent;
                let key = nodeKey(parent.level, parent.ix, parent.iz);
                while (!resident(key) && parent.level < highest) {
                    parent = parentOf(parent, leafSize);
                    key = nodeKey(parent.level, parent.ix, parent.iz);
                }
                if (!resident(key)) {
                    wanted.set(nodeKey(requested.level, requested.ix, requested.iz), requested);
                    stitchable = false;
                    continue;
                }
                // A dyadic ancestor contains whole patches. Retire them together to avoid overlapping ground.
                const maxX = parent.x0 + parent.size, maxZ = parent.z0 + parent.size;
                for (const [childKey, child] of drawn) {
                    if (child.level < parent.level && child.x0 >= parent.x0 && child.z0 >= parent.z0
                        && child.x0 < maxX && child.z0 < maxZ) drawn.delete(childKey);
                }
                drawn.set(key, parent);
                changed = true;
                break;
            }
        }
    // A coarsened patch can touch finer ground that this iteration already visited.
    } while (changed);
    return stitchable;
}

/** Two bits per edge, in -X, +X, -Z, +Z order. A shared edge uses the coarser patch's grid. */
export function terrainMorphEdges(node: TerrainNode, drawn: ReadonlyMap<string, TerrainNode>): number {
    const { level, ix, iz } = node;
    let edges = 0;
    for (const [side, [dx, dz]] of PATCH_SIDES.entries()) {
        const x = ix + dx, z = iz + dz;
        if (drawn.has(nodeKey(level, x, z))) continue;
        if (drawn.has(nodeKey(level + 1, Math.floor(x / 2), Math.floor(z / 2)))) {
            edges |= 2 << (2 * side);
            continue;
        }
        if (level === 0) continue;
        const fx = 2 * x + Number(dx < 0), fz = 2 * z + Number(dz < 0);
        if (drawn.has(nodeKey(level - 1, fx, fz)) || drawn.has(nodeKey(level - 1, fx + Math.abs(dz), fz + Math.abs(dx)))) {
            edges |= 1 << (2 * side);
        }
    }
    return edges;
}

export function terrainCornerKey(node: TerrainNode, x: number, z: number): string {
    const stride = 2 ** node.level;
    return `${(node.ix + x) * stride}:${(node.iz + z) * stride}`;
}

interface TerrainDisplacementData { edges: number; corners: number }

/** Use the coarsest incident grid at a shared displacement sample, including diagonal neighbours. */
export function terrainDisplacementData(
    drawn: ReadonlyMap<string, TerrainNode>, morphEdges?: ReadonlyMap<string, number>,
): Map<string, TerrainDisplacementData> {
    const joins = new Map<string, { finest: number; coarsest: number }>();
    const data = new Map<string, TerrainDisplacementData>();
    const record = (node: TerrainNode, x: number, z: number): void => {
        const key = terrainCornerKey(node, x, z);
        const join = joins.get(key);
        if (join) {
            join.finest = Math.min(join.finest, node.level);
            join.coarsest = Math.max(join.coarsest, node.level);
        } else {
            joins.set(key, { finest: node.level, coarsest: node.level });
        }
    };
    for (const [key, node] of drawn) {
        const edges = morphEdges?.get(key) ?? terrainMorphEdges(node, drawn);
        data.set(key, { edges, corners: 0 });
        for (let corner = 0; corner < 4; corner++) record(node, corner & 1, corner >> 1);
        // Two fine edges can meet at the midpoint of an otherwise continuous coarse edge.
        for (const [side, [dx, dz]] of PATCH_SIDES.entries()) {
            if (((edges >> (side * 2)) & 3) === 1) record(node, (1 + dx) / 2, (1 + dz) / 2);
        }
    }
    for (const [key, node] of drawn) {
        const entry = data.get(key)!;
        for (let corner = 0; corner < 4; corner++) {
            const { finest, coarsest } = joins.get(terrainCornerKey(node, corner & 1, corner >> 1))!;
            if (finest === coarsest) continue;
            // An edge-balanced cut can differ by at most two levels across a diagonal.
            entry.corners |= Math.min(coarsest - node.level + 1, 3) << (corner * 2);
        }
    }
    return data;
}


/**
 * The share of its `range0` a tree (`tree(share)`) can keep and still draw the eye's ground in `most` nodes: a node is a page, and a tree
 * that wants more pages than the atlas holds is drawn in part by coarser pages, which do not meet their finer neighbours' edges (cracks).
 * `held` is the share the frame before settled on: given up a step at a time while the nodes are too many, taken back a step only with
 * room to spare, so an eye moving along the edge of the budget does not change the ground every frame.
 */
export function fitRange(tree: (share: number) => QuadtreeParams, ex: number, ey: number, ez: number, most: number, held = 1):
    { share: number; nodes: TerrainNode[]; motion: TerrainMotion } {
    // Include rejected trials: their node counts also determine the chosen share.
    const motion: TerrainMotion = { origin: [ex, ey, ez], radius: Infinity };
    const fit = fitPageRange((share, limit) => selectWithinBudget(tree(share), ex, ey, ez, limit, 0, motion), most, held);
    if (fit.nodes.length <= most) return { ...fit, motion };

    // Reducing range can still leave too many levels near the eye. Coarsen
    // those patches on the same lattice so existing atlas keys stay valid.
    const params = tree(fit.share);
    const top = params.levels - 1;
    const { nodes } = fitPageFloor(
        floor => selectWithinBudget(params, ex, ey, ez, floor === top ? Infinity : most, floor, motion),
        1, top, candidates => candidates.length <= most,
    );
    return { share: fit.share, nodes, motion };
}
