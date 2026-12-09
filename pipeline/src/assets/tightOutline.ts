// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tightOutline.ts
 * @brief   The few-sided convex outline a sprite is drawn as instead of its whole rectangle, so the clear corners of its
 *          picture are not shaded: every texel with any alpha lies inside it, with a margin for filtering.
 */

/** What the outline is worked out with. */
export interface TightOutlineOptions {
    /** The most corners the outline may have. */
    readonly maxVertices?: number;
    /** Texels of clear margin kept round what is drawn, for filtering and smaller mips (a mip spreads alpha out by its texel). */
    readonly margin?: number;
    /** The least share of the rectangle the outline must leave out to be worth more corners than a quad's four. */
    readonly minSaving?: number;
}

type Point = { x: number; y: number };

const cross = (o: Point, a: Point, b: Point): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Andrew's monotone chain: the convex hull, anticlockwise in a y-up frame, no three in line. */
export function convexHull(points: readonly Point[]): Point[] {
    const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
    if (sorted.length < 3) return sorted;
    const lower: Point[] = [];
    for (const p of sorted) {
        while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
        lower.push(p);
    }
    const upper: Point[] = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
        const p = sorted[i]!;
        while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
        upper.push(p);
    }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
}

export function polygonArea(poly: readonly Point[]): number {
    let twice = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        twice += a.x * b.y - a.y * b.x;
    }
    return Math.abs(twice) / 2;
}

/** Where the lines through a→b and c→d meet, or null when they are parallel. */
function meet(a: Point, b: Point, c: Point, d: Point): Point | null {
    const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
    if (Math.abs(den) < 1e-9) return null;
    const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
    return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/**
 * A convex polygon (anticlockwise) with at most `max` corners that holds the given one: a corner at a time, the one
 * whose two neighbouring edges, carried on until they meet, add the least area. Only grows, so it holds what it held.
 */
export function enclosingPolygon(hull: readonly Point[], max: number): Point[] {
    const poly = [...hull];
    while (poly.length > max) {
        let best = -1;
        let bestPoint: Point | null = null;
        let bestGain = Infinity;
        const n = poly.length;
        for (let i = 0; i < n; i++) {
            // Removing edge i→i+1: the edges before and after it carried on to where they meet.
            const a = poly[(i - 1 + n) % n]!, b = poly[i]!, c = poly[(i + 1) % n]!, d = poly[(i + 2) % n]!;
            const p = meet(a, b, d, c);
            // They must meet beyond the removed edge, outside: on the far side of it from the polygon.
            if (!p || cross(b, c, p) > 1e-9) continue;
            const gain = Math.abs(cross(b, c, p)) / 2;
            if (gain < bestGain) { bestGain = gain; best = i; bestPoint = p; }
        }
        if (best < 0 || !bestPoint) break;
        // Corners i and i+1 become the one point where their outer edges meet.
        const next = (best + 1) % n;
        poly.splice(best, 1, bestPoint);
        poly.splice(next > best ? next : 0, 1);
    }
    return poly;
}

/** The part of a convex polygon inside [0, w] x [0, h] (Sutherland-Hodgman against the four sides). */
export function clipToRect(poly: readonly Point[], w: number, h: number): Point[] {
    const sides: [(p: Point) => number, (a: Point, b: Point) => Point][] = [
        [(p) => p.x, (a, b) => ({ x: 0, y: a.y + (b.y - a.y) * (0 - a.x) / (b.x - a.x) })],
        [(p) => w - p.x, (a, b) => ({ x: w, y: a.y + (b.y - a.y) * (w - a.x) / (b.x - a.x) })],
        [(p) => p.y, (a, b) => ({ x: a.x + (b.x - a.x) * (0 - a.y) / (b.y - a.y), y: 0 })],
        [(p) => h - p.y, (a, b) => ({ x: a.x + (b.x - a.x) * (h - a.y) / (b.y - a.y), y: h })],
    ];
    let out = [...poly];
    for (const [inside, cut] of sides) {
        const input = out;
        out = [];
        for (let i = 0; i < input.length; i++) {
            const cur = input[i]!, prev = input[(i - 1 + input.length) % input.length]!;
            const inCur = inside(cur) >= 0, inPrev = inside(prev) >= 0;
            if (inCur) {
                if (!inPrev) out.push(cut(prev, cur));
                out.push(cur);
            } else if (inPrev) {
                out.push(cut(prev, cur));
            }
        }
    }
    return out;
}

/**
 * The outline of an RGBA picture (rows top first) as flat [u, v, ...] in 0..1 of its width and height, v from the
 * bottom as a sprite's texture coordinates are, anticlockwise: or null when it would leave too little out to pay.
 */
export function tightOutline(rgba: Uint8Array, width: number, height: number, options: TightOutlineOptions = {}): number[] | null {
    const maxVertices = Math.max(3, options.maxVertices ?? 8);
    const margin = Math.max(1, options.margin ?? Math.max(2, Math.ceil(0.02 * Math.max(width, height))));
    const minSaving = options.minSaving ?? 0.1;
    if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return null;
    // Each drawn row's first and last texel, as the corners of the texels grown by the margin; y up from the bottom.
    const corners: Point[] = [];
    for (let row = 0; row < height; row++) {
        let first = -1, last = -1;
        for (let x = 0; x < width; x++) {
            if (rgba[(row * width + x) * 4 + 3]! === 0) continue;
            if (first < 0) first = x;
            last = x;
        }
        if (first < 0) continue;
        const bottom = height - row - 1 - margin;
        const top = height - row + margin;
        corners.push({ x: first - margin, y: bottom }, { x: first - margin, y: top });
        corners.push({ x: last + 1 + margin, y: bottom }, { x: last + 1 + margin, y: top });
    }
    if (corners.length === 0) return null;
    const hull = convexHull(corners);
    const outline = clipToRect(enclosingPolygon(hull, maxVertices), width, height);
    if (outline.length < 3 || polygonArea(outline) > (1 - minSaving) * width * height) return null;
    return outline.flatMap((p) => [p.x / width, p.y / height]);
}
