// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sphere.ts
 * @brief   Ground on a sphere: which squares of a cube's faces to draw, and where a square's point stands on the planet.
 *
 * @details A planet is a cube whose six faces are each a quadtree, with every point pushed out onto the sphere: a node is a square of a face
 *          (`level`, `ix`, `iz`), drawn with the same patch as flat ground, and its points are cut by distance exactly as the flat quadtree's
 *          are (quadtree.ts), only the distance is to the node's bounding sphere and the top of the tree is six faces round the planet's centre.
 *
 *          A face is (u, v) in -1 to 1. The point on the cube is `normal + tan(u * PI / 4) * a + tan(v * PI / 4) * b`, normalised: the tangent
 *          spreads the squares evenly by angle, so a node's size on the ground varies by a third from the middle of a face to its corner and not
 *          by two; it is closed in both directions (`direction` and `faceOf`), which is what lets a point be named by the face it is on.
 *
 *          Nothing here touches a renderer or a terrain: positions are in the planet's own space, its centre the origin and its radius `radius`.
 */

import type { Vec3 } from '../types';
import { v3 } from '../math/vec3';
import { fitPageRange } from './pageFit';

// The provider receives float32 directions, so keep the finest page samples
// from becoming much smaller than their angular precision.
export const MAX_PLANET_TREE_LEVELS = 19;

/** The six faces of the cube: the outward normal, and the directions u and v grow along. Each is a right-handed frame (a x b = normal). */
export const FACES: readonly { normal: readonly [number, number, number]; a: readonly [number, number, number]; b: readonly [number, number, number] }[] = [
    { normal: [1, 0, 0], a: [0, 0, -1], b: [0, 1, 0] },
    { normal: [-1, 0, 0], a: [0, 0, 1], b: [0, 1, 0] },
    { normal: [0, 1, 0], a: [1, 0, 0], b: [0, 0, -1] },
    { normal: [0, -1, 0], a: [1, 0, 0], b: [0, 0, 1] },
    { normal: [0, 0, 1], a: [1, 0, 0], b: [0, 1, 0] },
    { normal: [0, 0, -1], a: [-1, 0, 0], b: [0, 1, 0] },
];

/** One square of a face: its level (0 the finest), its place in that level's grid on the face, and the face. */
export interface SphereNode {
    face: number;
    level: number;
    ix: number;
    iz: number;
}

/** What the tree is cut by. */
export interface SphereTreeParams {
    /** The planet's radius, in metres. */
    radius: number;
    /** The ground's least and most height above the radius: the vertical extent every node's bound is measured with. */
    minHeight: number;
    maxHeight: number;
    /** The side of a level-0 node, in metres along the ground. */
    leafSize: number;
    /** The distance within which level 0 is drawn; each level's is twice the one below's. */
    range0: number;
}

const QUARTER_PI = Math.PI / 4;

/** The unit direction from the planet's centre to the point (u, v) of a face. */
export function direction(face: number, u: number, v: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
    return projectedDirection(FACES[face]!, Math.tan(u * QUARTER_PI), Math.tan(v * QUARTER_PI), out);
}

function projectedDirection(f: (typeof FACES)[number], tu: number, tv: number, out: [number, number, number]): [number, number, number] {
    const x = f.normal[0] + tu * f.a[0] + tv * f.b[0];
    const y = f.normal[1] + tu * f.a[1] + tv * f.b[1];
    const z = f.normal[2] + tu * f.a[2] + tv * f.b[2];
    const len = Math.hypot(x, y, z);
    out[0] = x / len; out[1] = y / len; out[2] = z / len;
    return out;
}

/** The face a direction falls on and where on it: the inverse of `direction`. */
export function faceOf(dx: number, dy: number, dz: number): { face: number; u: number; v: number } {
    const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
    let face: number;
    if (ax >= ay && ax >= az) face = dx >= 0 ? 0 : 1;
    else if (ay >= az) face = dy >= 0 ? 2 : 3;
    else face = dz >= 0 ? 4 : 5;
    const f = FACES[face]!;
    const n = dx * f.normal[0] + dy * f.normal[1] + dz * f.normal[2];
    const a = dx * f.a[0] + dy * f.a[1] + dz * f.a[2];
    const b = dx * f.b[0] + dy * f.b[1] + dz * f.b[2];
    return { face, u: Math.atan(a / n) / QUARTER_PI, v: Math.atan(b / n) / QUARTER_PI };
}

/** Where a direction falls on a given face's plane, in the face's units (beyond -1 to 1 past its edge); null for a direction that does not face it. */
export function facePlace(face: number, dx: number, dy: number, dz: number): { u: number; v: number } | null {
    const f = FACES[face]!;
    const n = dx * f.normal[0] + dy * f.normal[1] + dz * f.normal[2];
    if (n <= 1e-6) return null;
    const a = dx * f.a[0] + dy * f.a[1] + dz * f.a[2];
    const b = dx * f.b[0] + dy * f.b[1] + dz * f.b[2];
    return { u: Math.atan(a / n) / QUARTER_PI, v: Math.atan(b / n) / QUARTER_PI };
}

/** The side of a node of `level` on its face, in the face's -1 to 1 units. */
export const nodeSpan = (levels: number, level: number): number => 2 / 2 ** (levels - 1 - level);

/** How many levels a planet needs so that the finest node is about `leafSize` metres a side (to the nearest power of two): the top level's node is a whole face. */
export function levelsFor(radius: number, leafSize: number): number {
    // A face's middle spans a quarter turn of the great circle, radius * PI / 2 along its side.
    return Math.max(1, Math.round(Math.log2(Math.max(radius * Math.PI / 2 / Math.max(leafSize, 1e-6), 1))) + 1);
}

/** The corner of a node, in its face's units: u0, v0 and the span. */
export function nodeRect(levels: number, node: SphereNode): { u0: number; v0: number; span: number } {
    const span = nodeSpan(levels, node.level);
    return { u0: -1 + node.ix * span, v0: -1 + node.iz * span, span };
}

/** The node's (cells + 1)² samples, with optional extra samples outside each edge, in row-major xyz order. */
export function nodeDirections(levels: number, node: SphereNode, cells: number, border = 0): Float32Array {
    const side = cells + 1 + 2 * border;
    const dirs = new Float32Array(side * side * 3);
    writeNodeDirections(levels, node, cells, border, dirs);
    return dirs;
}

/** Project the sample grid into a caller-owned float32 or float64 buffer. */
export function writeNodeDirections(levels: number, node: SphereNode, cells: number, border: number, dirs: Float32Array | Float64Array): void {
    const { u0, v0, span } = nodeRect(levels, node);
    const step = span / cells, side = cells + 1 + 2 * border;
    const u = new Float64Array(side), v = new Float64Array(side);
    for (let i = 0; i < side; i++) {
        const offset = (i - border) * step;
        u[i] = Math.tan((u0 + offset) * QUARTER_PI);
        v[i] = Math.tan((v0 + offset) * QUARTER_PI);
    }
    const face = FACES[node.face]!;
    const d: [number, number, number] = [0, 0, 0];
    for (let j = 0, k = 0; j < side; j++) {
        const tv = v[j]!;
        for (let i = 0; i < side; i++, k += 3) {
            projectedDirection(face, u[i]!, tv, d);
            dirs[k] = d[0]; dirs[k + 1] = d[1]; dirs[k + 2] = d[2];
        }
    }
}

/** Bounds of the whole projected patch at both ends of its height range. */
export function nodeHeightBox(radius: number, min: number, max: number, levels: number, node: SphereNode): {
    lo: [number, number, number]; hi: [number, number, number];
} {
    // Each component reaches an extremum where a face coordinate is an endpoint or zero.
    // A child stays in one quadrant, so only a whole face needs edge midpoints and its centre.
    const cells = node.level === levels - 1 ? 2 : 1;
    const side = cells + 1;
    const dirs = new Float64Array(side * side * 3);
    writeNodeDirections(levels, node, cells, 0, dirs);
    const lowRadius = radius + min, highRadius = radius + max;
    const lo: [number, number, number] = [Infinity, Infinity, Infinity];
    const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < dirs.length; k += 3) {
        for (let axis = 0; axis < 3; axis++) {
            const d = dirs[k + axis]!;
            const a = d * lowRadius, b = d * highRadius;
            lo[axis] = Math.min(lo[axis]!, a, b);
            hi[axis] = Math.max(hi[axis]!, a, b);
        }
    }
    return { lo, hi };
}

/** The point of a node on the planet at (s, t) in 0 to 1 across it, at `height` above the radius, in the planet's space. */
export function nodePoint(p: SphereTreeParams, levels: number, node: SphereNode, s: number, t: number, height: number,
                          out: [number, number, number] = [0, 0, 0]): [number, number, number] {
    const { u0, v0, span } = nodeRect(levels, node);
    return shellPoint(node.face, u0 + s * span, v0 + t * span, p.radius + height, out);
}

function shellPoint(face: number, u: number, v: number, r: number, out: [number, number, number]): [number, number, number] {
    direction(face, u, v, out);
    out[0] *= r; out[1] *= r; out[2] *= r;
    return out;
}

/**
 * A sphere that holds every point of the node whatever the ground's height is: centred on the node's middle at the middle of the height range,
 * as far across as the node's corners and the full height range between them.
 */
export function nodeBound(p: SphereTreeParams, levels: number, node: SphereNode): { x: number; y: number; z: number; r: number } {
    const mid = (p.minHeight + p.maxHeight) / 2, half = (p.maxHeight - p.minHeight) / 2;
    const c = nodePoint(p, levels, node, 0.5, 0.5, mid);
    let r = 0;
    const corner: [number, number, number] = [0, 0, 0];
    for (const [s, t] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        for (const h of [p.minHeight, p.maxHeight]) {
            nodePoint(p, levels, node, s, t, h, corner);
            r = Math.max(r, Math.hypot(corner[0] - c[0], corner[1] - c[1], corner[2] - c[2]));
        }
    }
    return { x: c[0], y: c[1], z: c[2], r: Math.max(r, half) };
}

function sphereEye(p: SphereTreeParams, ex: number, ey: number, ez: number) {
    const rho = Math.hypot(ex, ey, ez);
    const point: [number, number, number] = [0, 0, 0];
    const centre: [number, number, number] = [0, 0, 0];
    return { ex, ey, ez, rho, radius: sphereLodRadius(p, rho), point, centre };
}

/** The shell used for both node selection and vertex morphing. */
export function sphereLodRadius(p: SphereTreeParams, eyeRadius: number): number {
    return p.radius + Math.min(Math.max(eyeRadius - p.radius, p.minHeight), p.maxHeight);
}

/** The LOD eye above the visible front of the planet along the orthographic centre ray. */
export function orthographicSphereEye(eye: Vec3, forward: Vec3, radius: number, distance: number, clipHalfDepth?: number): Vec3 {
    const ray = v3.normalize(forward);
    const axialEye = v3.dot(eye, ray);
    const projected = v3.sub(eye, v3.scale(ray, axialEye));
    const offset = v3.len(projected);
    // A centre ray outside the disc uses the nearest point on the limb.
    const front = -Math.sqrt(Math.max(radius - offset, 0) * (radius + offset));
    // The front intersection can lie beyond the clip planes while neighbouring rays still see the limb.
    const axial = clipHalfDepth !== undefined && clipHalfDepth > 0
        ? Math.min(Math.max(front, axialEye - clipHalfDepth), axialEye + clipHalfDepth) : front;
    const point = v3.add(projected, v3.scale(ray, axial));
    const pointRadius = Math.hypot(offset, axial);
    return pointRadius > 0 ? v3.scale(point, (radius + distance) / pointRadius) : v3.scale(ray, -(radius + distance));
}

/** The first sea-sphere hit along a perspective centre ray, or its closest approach at the limb. */
export function perspectiveSphereTarget(eye: Vec3, forward: Vec3, radius: number): Vec3 {
    const ray = v3.normalize(forward);
    const along = -v3.dot(eye, ray);
    if (along <= 0 || v3.len(eye) <= radius) return eye;
    const closest = v3.add(eye, v3.scale(ray, along));
    const offset = v3.len(closest);
    const halfChord = Math.sqrt(Math.max(radius - offset, 0) * (radius + offset));
    return v3.sub(closest, v3.scale(ray, halfChord));
}

type SphereEye = ReturnType<typeof sphereEye>;

function projectEye({ ex, ey, ez, rho }: SphereEye, f: typeof FACES[number]) {
    const normal = ex * f.normal[0] + ey * f.normal[1] + ez * f.normal[2];
    if (!(normal > 1e-6 * rho)) return null;
    const a = ex * f.a[0] + ey * f.a[1] + ez * f.a[2];
    const b = ex * f.b[0] + ey * f.b[1] + ez * f.b[2];
    return { normal, a, b, u: Math.atan(a / normal) / QUARTER_PI, v: Math.atan(b / normal) / QUARTER_PI };
}

/** The closest point on an edge with one fixed tangent coordinate. */
function edgeDistance(radius: number, normal: number, fixedEye: number, acrossEye: number, fixed: number, lo: number, hi: number): number {
    const base = 1 + fixed * fixed;
    const aligned = normal + fixedEye * fixed;
    const distance = (across: number): number => {
        const scale = radius / Math.sqrt(base + across * across);
        return Math.hypot(normal - scale, fixedEye - fixed * scale, acrossEye - across * scale);
    };
    // The edge is an arc of a great circle. Project onto its plane and clamp along the arc.
    if (aligned > 0) return distance(Math.min(Math.max(acrossEye * base / aligned, lo), hi));
    return Math.min(distance(lo), distance(hi));
}

/**
 * How far the eye is from a node, measured on the shell of ground at the eye's own height (held to the ground's range): a node under the eye is at no
 * distance however high or low the ground there turns out to be, as a flat node's box is for an eye between its least and most height. A bound that
 * held the whole height range would be a few hundred metres across even for the finest node and split everything near it a level too far.
 */
export function nodeDistance(p: SphereTreeParams, levels: number, node: SphereNode, ex: number, ey: number, ez: number): number {
    const eye = sphereEye(p, ex, ey, ez);
    return distanceOnShell(eye, projectEye(eye, FACES[node.face]!), levels, node);
}

function distanceOnShell(eye: SphereEye, projected: ReturnType<typeof projectEye>, levels: number, node: SphereNode): number {
    const { ex, ey, ez, radius, point, centre } = eye;
    const { u0, v0, span } = nodeRect(levels, node);
    if (projected) {
        const u1 = u0 + span, v1 = v0 + span;
        const { u, v, normal, a, b } = projected;
        if (u >= u0 && u <= u1 && v >= v0 && v <= v1) return Math.abs(eye.rho - radius);
        // Each edge lies in a plane through the planet's centre. A closest point on the perimeter must be
        // on an edge whose plane separates the eye from the patch, including a corner on that edge.
        let distance = Infinity;
        if (u < u0 || u > u1) {
            const fixed = Math.tan((u < u0 ? u0 : u1) * QUARTER_PI);
            distance = edgeDistance(radius, normal, a, b, fixed, Math.tan(v0 * QUARTER_PI), Math.tan(v1 * QUARTER_PI));
        }
        if (v < v0 || v > v1) {
            const fixed = Math.tan((v < v0 ? v0 : v1) * QUARTER_PI);
            distance = Math.min(distance, edgeDistance(radius, normal, b, a, fixed, Math.tan(u0 * QUARTER_PI), Math.tan(u1 * QUARTER_PI)));
        }
        return distance;
    }
    // Behind the face: the middle of the node and its reach, which is far enough off that the looseness does not matter.
    shellPoint(node.face, u0 + 0.5 * span, v0 + 0.5 * span, radius, centre);
    let r = 0;
    for (let t = 0; t <= 1; t++) for (let s = 0; s <= 1; s++) {
        shellPoint(node.face, u0 + s * span, v0 + t * span, radius, point);
        r = Math.max(r, Math.hypot(point[0] - centre[0], point[1] - centre[1], point[2] - centre[2]));
    }
    return Math.max(Math.hypot(ex - centre[0], ey - centre[1], ez - centre[2]) - r, 0);
}

/** The range of level `level`: where its nodes end and the next level's begin. */
export const sphereRange = (p: Pick<SphereTreeParams, 'range0'>, level: number): number => p.range0 * 2 ** level;

/**
 * The nodes to draw for an eye at (ex, ey, ez) in the planet's space, coarse to fine. Every point of the planet is covered by exactly one node: a node
 * nearer the eye than the level below's range is split into its four children, and the six faces' top nodes are where it begins.
 */
export function selectSphereNodes(p: SphereTreeParams, ex: number, ey: number, ez: number, levels = levelsFor(p.radius, p.leafSize), finest = 0): SphereNode[] {
    const eye = sphereEye(p, ex, ey, ez);
    return selectSphereWithinBudget(p, eye, FACES.map(face => projectEye(eye, face)), levels, finest, Infinity);
}

function selectSphereWithinBudget(p: Pick<SphereTreeParams, 'range0'>, eye: SphereEye, projected: readonly ReturnType<typeof projectEye>[],
    levels: number, finest: number, limit: number): SphereNode[] {
    const out: SphereNode[] = [];
    const floor = Math.min(Math.max(finest, 0), levels - 1);
    for (let face = 0; face < FACES.length && out.length <= limit; face++) {
        visit(p, levels, floor, { face, level: levels - 1, ix: 0, iz: 0 }, eye, projected[face]!, out, limit);
    }
    return out;
}

function visit(p: Pick<SphereTreeParams, 'range0'>, levels: number, finest: number, node: SphereNode, eye: SphereEye,
    projected: ReturnType<typeof projectEye>, out: SphereNode[], limit: number): void {
    if (out.length > limit) return;
    if (node.level <= finest || distanceOnShell(eye, projected, levels, node) > sphereRange(p, node.level - 1)) {
        out.push(node);
        return;
    }
    for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) {
        visit(p, levels, finest, { face: node.face, level: node.level - 1, ix: node.ix * 2 + dx, iz: node.iz * 2 + dz }, eye, projected, out, limit);
    }
}

/** Fit a complete planet cut and reserve the pages needed to stream it. */
export function fitSphereRange(p: SphereTreeParams, eye: readonly [number, number, number], levels: number, finest: number, pages: number, held: number): {
    share: number; nodes: SphereNode[]; finest: number; streamAncestors: boolean;
} {
    // In a full quadtree forest with six roots and L leaves, there are (L - 6) / 3 ancestors.
    const leaves = Math.max(FACES.length, Math.floor((3 * pages + FACES.length) / 4));
    const view = sphereEye(p, ...eye);
    const projected = FACES.map(face => projectEye(view, face));
    const select = (share: number, floor: number, limit: number) =>
        selectSphereWithinBudget({ range0: p.range0 * share }, view, projected, levels, floor, limit);
    const fit = fitPageRange((share, limit) => select(share, finest, Math.min(limit, leaves)), leaves, held);
    if (fit.nodes.length <= leaves) return { ...fit, finest, streamAncestors: true };

    // Shortening the range may still split several patches around the same point.
    // Reserve the six roots for streaming and spend the rest on the target cut.
    // Intermediate ancestors can still be drawn if they are already resident.
    const pageCount = (nodes: readonly SphereNode[]): number =>
        nodes.length + FACES.length - nodes.filter(node => node.level === levels - 1).length;
    let tooFine = finest - 1;
    let finestFit = levels - 1;
    let nodes = select(fit.share, finestFit, pages);
    while (finestFit - tooFine > 1) {
        const floor = Math.floor((tooFine + finestFit) / 2);
        const candidate = select(fit.share, floor, pages);
        if (pageCount(candidate) > pages) {
            tooFine = floor;
        } else {
            finestFit = floor;
            nodes = candidate;
        }
    }
    return { share: fit.share, nodes, finest: finestFit, streamAncestors: false };
}

/** The node of `level` on `face` that holds (u, v). */
export function nodeAt(levels: number, face: number, level: number, u: number, v: number): SphereNode {
    const n = 2 ** (levels - 1 - level);
    const clamp = (x: number) => Math.min(Math.max(Math.floor((x + 1) / 2 * n), 0), n - 1);
    return { face, level, ix: clamp(u), iz: clamp(v) };
}

/** A key that names a node, for the pages and the children a terrain keeps by it. */
export const sphereNodeKey = (n: SphereNode): string => `${n.face}:${n.level}:${n.ix}:${n.iz}`;
