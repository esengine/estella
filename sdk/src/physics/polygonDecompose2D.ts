// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    polygonDecompose2D.ts
 * @brief   Splits a collider ring into the convex, at-most-eight-vertex pieces Box2D accepts.
 *
 * Ear clipping, then merging neighbours while they stay convex and within the cap. The merge works on
 * vertex indices so pieces share edges exactly; float comparison at seams leaves gaps.
 */
import type { Vec2 } from '../types';
import { computePolygonHull, MAX_POLYGON_VERTICES, MIN_POLYGON_VERTICES } from './polygonHull2D';

/** Matches the hull's own welding distance. */
const WELD = 0.02;

/** Box2D's linear slop; {@link WELD} is the 4x radius its hull welds within. */
const SLOP = WELD / 4;

const cross = (ax: number, ay: number, bx: number, by: number): number => ax * by - ay * bx;

/** Positive is a left turn, so convex in CCW. */
function turn(a: Vec2, b: Vec2, c: Vec2): number {
    return cross(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y);
}

/** Area is judged against perimeter, so a thin sliver fails while a small triangle passes. */
function hasArea(ring: readonly Vec2[]): boolean {
    let perimeter = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        perimeter += Math.hypot(b.x - a.x, b.y - a.y);
    }
    return Math.abs(signedArea2(ring)) > 2 * SLOP * perimeter;
}

/** Positive counter-clockwise. */
function signedArea2(ring: readonly Vec2[]): number {
    let sum = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        sum += cross(a.x, a.y, b.x, b.y);
    }
    return sum;
}

/** Collinear joints pass: Box2D merges them itself. */
function isConvex(ring: readonly Vec2[]): boolean {
    for (let i = 0; i < ring.length; i++) {
        const a = ring[(i + ring.length - 1) % ring.length];
        const b = ring[i];
        const c = ring[(i + 1) % ring.length];
        if (turn(a, b, c) < 0) return false;
    }
    return true;
}

/** Only a crossing interior to both counts; touching does not, since a ring may fold back onto its own corner. */
function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
    const d1 = cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y);
    const d2 = cross(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y);
    const d3 = cross(d.x - c.x, d.y - c.y, a.x - c.x, a.y - c.y);
    const d4 = cross(d.x - c.x, d.y - c.y, b.x - c.x, b.y - c.y);
    return d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0
        && (d1 > 0) !== (d2 > 0) && (d3 > 0) !== (d4 > 0);
}

/** Checked explicitly: a self-crossing ring often still yields ears, and a silently wrong triangulation. */
function selfIntersects(ring: readonly Vec2[]): boolean {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            if (segmentsCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return true;
        }
    }
    return false;
}

/** Inclusive of the boundary; the triangle is counter-clockwise. */
function inTriangle(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
    return cross(b.x - a.x, b.y - a.y, p.x - a.x, p.y - a.y) >= 0
        && cross(c.x - b.x, c.y - b.y, p.x - b.x, p.y - b.y) >= 0
        && cross(a.x - c.x, a.y - c.y, p.x - c.x, p.y - c.y) >= 0;
}

/** Welds consecutive duplicates and winds counter-clockwise. */
function normalize(vertices: readonly Vec2[]): Vec2[] {
    const out: Vec2[] = [];
    for (const v of vertices) {
        const last = out[out.length - 1];
        if (last && Math.hypot(v.x - last.x, v.y - last.y) < WELD) continue;
        out.push({ x: v.x, y: v.y });
    }
    const first = out[0];
    const last = out[out.length - 1];
    if (out.length > 1 && first && last && Math.hypot(first.x - last.x, first.y - last.y) < WELD) out.pop();
    if (out.length >= MIN_POLYGON_VERTICES && signedArea2(out) < 0) out.reverse();
    return out;
}

/** Index triples, or null when no ear exists, which means the ring is not simple. */
function earClip(pts: readonly Vec2[]): number[][] | null {
    const live = pts.map((_, i) => i);
    const out: number[][] = [];
    const turnAt = (i: number): number => turn(
        pts[live[(i + live.length - 1) % live.length]], pts[live[i]], pts[live[(i + 1) % live.length]]);

    while (live.length > 3) {
        let clipped = -1;
        for (let i = 0; i < live.length; i++) {
            const a = live[(i + live.length - 1) % live.length];
            const b = live[i];
            const c = live[(i + 1) % live.length];
            if (turn(pts[a], pts[b], pts[c]) <= 0) continue;
            let blocked = false;
            for (let j = 0; j < live.length && !blocked; j++) {
                const k = live[j];
                if (k === a || k === b || k === c) continue;
                // Only a reflex vertex can block an ear, and touching blocks it too: a cut that
                // grazes the boundary leaves a remainder with no ear.
                if (turnAt(j) > 0) continue;
                if (inTriangle(pts[k], pts[a], pts[b], pts[c])) blocked = true;
            }
            if (blocked) continue;
            out.push([a, b, c]);
            clipped = i;
            break;
        }
        if (clipped < 0) return null;
        live.splice(clipped, 1);
    }
    out.push([live[0], live[1], live[2]]);
    return out;
}

interface Join {
    ring: number[];
    u: number;
    v: number;
}

/** Null when the pieces share no edge. */
function joined(a: readonly number[], b: readonly number[]): Join | null {
    for (let i = 0; i < a.length; i++) {
        const u = a[i];
        const v = a[(i + 1) % a.length];
        for (let j = 0; j < b.length; j++) {
            // A consistently wound partition walks a shared edge in opposite directions.
            if (b[j] !== v || b[(j + 1) % b.length] !== u) continue;
            const ring: number[] = [];
            for (let k = 0; k < a.length - 1; k++) ring.push(a[(i + 1 + k) % a.length]);
            for (let k = 0; k < b.length - 1; k++) ring.push(b[(j + 1 + k) % b.length]);
            return { ring, u, v };
        }
    }
    return null;
}

/**
 * Longest shared edge first. Convexity is tested on the whole candidate: at eight vertices
 * that is cheap and cannot mistake a winding.
 */
function mergePieces(pts: readonly Vec2[], pieces: number[][]): number[][] {
    const key = (u: number, v: number): number => u * pts.length + v;
    for (;;) {
        // Candidates come from edge adjacency; all pairs every round costs milliseconds on 100-point rings.
        const owner = new Map<number, number>();
        for (let i = 0; i < pieces.length; i++) {
            const ring = pieces[i];
            for (let k = 0; k < ring.length; k++) owner.set(key(ring[k], ring[(k + 1) % ring.length]), i);
        }

        let best = -1;
        let bestA = -1;
        let bestB = -1;
        let bestRing: number[] | null = null;
        for (let i = 0; i < pieces.length; i++) {
            const ring = pieces[i];
            for (let k = 0; k < ring.length; k++) {
                const j = owner.get(key(ring[(k + 1) % ring.length], ring[k]));
                // Each neighbouring pair once.
                if (j === undefined || j <= i) continue;
                if (ring.length + pieces[j].length - 2 > MAX_POLYGON_VERTICES) continue;
                const join = joined(ring, pieces[j]);
                if (!join || !isConvex(join.ring.map((n) => pts[n]))) continue;
                const u = pts[join.u];
                const v = pts[join.v];
                const value = (u.x - v.x) ** 2 + (u.y - v.y) ** 2;
                if (value <= best) continue;
                best = value;
                bestA = i;
                bestB = j;
                bestRing = join.ring;
            }
        }
        if (!bestRing) return pieces;
        pieces.splice(bestB, 1);
        pieces[bestA] = bestRing;
    }
}

/** Memoized and shared between callers: treat it as frozen. */
export interface PolygonDecomposition {
    /** Each counter-clockwise and within the solver's vertex cap. */
    readonly pieces: readonly Vec2[][];
    /** The ring crosses itself; `pieces` is its convex hull, as the solver falls back to. */
    degenerate: boolean;
}

/**
 * Keyed by the array: the gizmo asks every frame and partitioning costs milliseconds. An edit writes a
 * new array; mutating one in place returns a stale entry.
 */
const memo = new WeakMap<object, PolygonDecomposition>();

/** A ring already convex and within the cap comes back as one piece of the same points. */
export function decomposePolygon2D(vertices: readonly Vec2[]): PolygonDecomposition {
    const hit = memo.get(vertices);
    if (hit) return hit;
    const out = partition(vertices);
    memo.set(vertices, out);
    return out;
}

function partition(vertices: readonly Vec2[]): PolygonDecomposition {
    const ring = normalize(vertices);
    if (ring.length < MIN_POLYGON_VERTICES) return { pieces: [], degenerate: false };

    // Before the area gate: a symmetric bow tie has zero net area, and "crosses itself" is the actionable answer.
    if (selfIntersects(ring)) return { pieces: [computePolygonHull(ring)], degenerate: true };

    // On the whole ring, not the hull: b2ComputeHull keeps only the first eight points.
    if (!hasArea(ring)) return { pieces: [], degenerate: false };

    // Valid only after the crossing check: a star traced in one stroke has no right turn either.
    if (ring.length <= MAX_POLYGON_VERTICES && isConvex(ring)) {
        return { pieces: [ring], degenerate: false };
    }

    const triangles = earClip(ring);
    if (!triangles) return { pieces: [computePolygonHull(ring)], degenerate: true };

    // Hull each piece as Box2D will, so slivers it refuses are dropped here, visibly.
    const pieces = mergePieces(ring, triangles)
        .map((indices) => computePolygonHull(indices.map((k) => ring[k])))
        .filter((piece) => piece.length >= MIN_POLYGON_VERTICES);
    return { pieces, degenerate: false };
}
