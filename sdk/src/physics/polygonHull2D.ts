// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    polygonHull2D.ts
 * @brief   The polygon Box2D actually builds from a set of points.
 *
 * A faithful port of `b2ComputeHull` (third_party/box2d/src/hull.c): its whole job is to agree with the solver's
 * welding and collinear slop. Inputs are metres; the slop is in metres.
 */
import type { Vec2 } from '../types';

/** `B2_MAX_POLYGON_VERTICES`: caps one convex piece; longer rings are divided. */
export const MAX_POLYGON_VERTICES = 8;

export const MIN_POLYGON_VERTICES = 3;

/** `B2_LINEAR_SLOP`, metres. */
const LINEAR_SLOP = 0.005;

const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const distSq = (a: Vec2, b: Vec2): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

function normalize(v: Vec2): Vec2 {
    const len = Math.hypot(v.x, v.y);
    return len > 0 ? { x: v.x / len, y: v.y / len } : { x: 0, y: 0 };
}

/** Quickhull: the hull of `ps` strictly right of the edge p1→p2. */
function recurseHull(p1: Vec2, p2: Vec2, ps: readonly Vec2[]): Vec2[] {
    if (ps.length === 0) return [];
    const e = normalize(sub(p2, p1));

    const right: Vec2[] = [];
    let best = 0;
    let bestDistance = cross(sub(ps[0], p1), e);
    if (bestDistance > 0) right.push(ps[0]);
    for (let i = 1; i < ps.length; i++) {
        const d = cross(sub(ps[i], p1), e);
        if (d > bestDistance) {
            best = i;
            bestDistance = d;
        }
        if (d > 0) right.push(ps[i]);
    }
    if (bestDistance < 2 * LINEAR_SLOP) return [];

    const apex = ps[best];
    return [...recurseHull(p1, apex, right), apex, ...recurseHull(apex, p2, right)];
}

/**
 * Counter-clockwise, metres. Only the first eight points count, as in Box2D. Empty when Box2D builds no shape
 * (fewer than three points survive welding, or all are collinear).
 */
export function computePolygonHull(vertices: readonly Vec2[]): Vec2[] {
    if (vertices.length < MIN_POLYGON_VERTICES) return [];
    const points = vertices.slice(0, MAX_POLYGON_VERTICES);

    // Welding as the solver does: the first point wins.
    const tolSq = 16 * LINEAR_SLOP * LINEAR_SLOP;
    let lower = { x: Infinity, y: Infinity };
    let upper = { x: -Infinity, y: -Infinity };
    const ps: Vec2[] = [];
    for (const v of points) {
        lower = { x: Math.min(lower.x, v.x), y: Math.min(lower.y, v.y) };
        upper = { x: Math.max(upper.x, v.x), y: Math.max(upper.y, v.y) };
        if (!ps.some((q) => distSq(v, q) < tolSq)) ps.push(v);
    }
    if (ps.length < MIN_POLYGON_VERTICES) return [];

    // Seeds: furthest from the AABB centre, then furthest from that. Swap-remove matches the solver's order.
    const centre = { x: (lower.x + upper.x) / 2, y: (lower.y + upper.y) / 2 };
    let f = 0;
    for (let i = 1; i < ps.length; i++) if (distSq(centre, ps[i]) > distSq(centre, ps[f])) f = i;
    const p1 = ps[f];
    ps[f] = ps[ps.length - 1];
    ps.pop();

    f = 0;
    for (let i = 1; i < ps.length; i++) if (distSq(p1, ps[i]) > distSq(p1, ps[f])) f = i;
    const p2 = ps[f];
    ps[f] = ps[ps.length - 1];
    ps.pop();

    const e = normalize(sub(p2, p1));
    const right: Vec2[] = [];
    const left: Vec2[] = [];
    for (const v of ps) {
        const d = cross(sub(v, p1), e);
        if (d >= 2 * LINEAR_SLOP) right.push(v);
        else if (d <= -2 * LINEAR_SLOP) left.push(v);
    }

    const above = recurseHull(p1, p2, right);
    const below = recurseHull(p2, p1, left);
    if (above.length === 0 && below.length === 0) return [];

    const hull = [p1, ...above, p2, ...below];
    return mergeCollinear(hull);
}

function mergeCollinear(hull: Vec2[]): Vec2[] {
    for (let searching = true; searching && hull.length > 2;) {
        searching = false;
        for (let i = 0; i < hull.length; i++) {
            const s1 = hull[i];
            const s2 = hull[(i + 1) % hull.length];
            const s3 = hull[(i + 2) % hull.length];
            if (cross(sub(s2, s1), normalize(sub(s3, s1))) <= 2 * LINEAR_SLOP) {
                hull.splice((i + 1) % hull.length, 1);
                searching = true;
                break;
            }
        }
    }
    return hull;
}
