// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { tightOutline, polygonArea, enclosingPolygon, convexHull } from '../src/assets/tightOutline';

/** An RGBA picture (rows top first) where `drawn(x, y)` says which texels have alpha; y counted from the top. */
function picture(width: number, height: number, drawn: (x: number, y: number) => boolean): Uint8Array {
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (drawn(x, y)) rgba[(y * width + x) * 4 + 3] = 255;
    return rgba;
}

const points = (flat: number[], w: number, h: number) => {
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i < flat.length; i += 2) out.push({ x: flat[i]! * w, y: flat[i + 1]! * h });
    return out;
};

/** Inside an anticlockwise convex polygon, edges included. */
const inside = (poly: { x: number; y: number }[], p: { x: number; y: number }) => poly.every((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= -1e-6;
});

/** Every corner of every drawn texel, in the outline's y-up frame. */
function everyDrawnCorner(width: number, height: number, drawn: (x: number, y: number) => boolean) {
    const out: { x: number; y: number }[] = [];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (!drawn(x, y)) continue;
        const bottom = height - y - 1;
        out.push({ x, y: bottom }, { x: x + 1, y: bottom }, { x, y: bottom + 1 }, { x: x + 1, y: bottom + 1 });
    }
    return out;
}

const disc = (x: number, y: number) => (x - 63.5) ** 2 + (y - 63.5) ** 2 < 40 ** 2;
const leaf = (x: number, y: number) => Math.abs(x - 64) + Math.abs(y - 90) * 1.6 < 50 && y > 30;

describe('a tight outline', () => {
    it('holds every texel with any alpha, its margin included, in at most eight corners', () => {
        for (const drawn of [disc, leaf]) {
            const flat = tightOutline(picture(128, 128, drawn), 128, 128, { margin: 2 })!;
            expect(flat).not.toBeNull();
            const poly = points(flat, 128, 128);
            expect(poly.length).toBeLessThanOrEqual(8);
            for (const c of everyDrawnCorner(128, 128, drawn)) expect(inside(poly, c)).toBe(true);
            // The margin: a texel width out from the drawn ones is inside too.
            for (const c of everyDrawnCorner(128, 128, drawn)) expect(inside(poly, { x: c.x + (c.x > 64 ? 1 : -1), y: c.y })).toBe(true);
        }
    });

    it('leaves out the clear corners: a disc a fifth, a leaf low in its picture more than half', () => {
        const discArea = polygonArea(points(tightOutline(picture(128, 128, disc), 128, 128)!, 128, 128));
        expect(discArea / (128 * 128)).toBeLessThan(0.8);
        const leafArea = polygonArea(points(tightOutline(picture(128, 128, leaf), 128, 128)!, 128, 128));
        expect(leafArea / (128 * 128)).toBeLessThan(0.5);
    });

    it('is not made where it would leave out too little, or where nothing is drawn', () => {
        expect(tightOutline(picture(64, 64, () => true), 64, 64)).toBeNull();
        expect(tightOutline(picture(64, 64, (x) => x > 1), 64, 64)).toBeNull();
        expect(tightOutline(picture(64, 64, () => false), 64, 64)).toBeNull();
    });

    it('stays inside the picture, in 0..1, with v from the bottom', () => {
        const top = (x: number, y: number) => y < 20 && x > 20 && x < 44;
        const flat = tightOutline(picture(64, 64, top), 64, 64)!;
        for (const v of flat) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
        // Drawn at the top of the picture, so its outline sits in the upper part of 0..1.
        for (let i = 1; i < flat.length; i += 2) expect(flat[i]!).toBeGreaterThan(0.6);
    });
});

describe('the enclosing polygon', () => {
    it('only grows: it holds the hull it was made from', () => {
        const hull = convexHull(Array.from({ length: 40 }, (_, i) => ({ x: Math.cos(i / 40 * Math.PI * 2) * 10, y: Math.sin(i / 40 * Math.PI * 2) * 10 })));
        const poly = enclosingPolygon(hull, 6);
        expect(poly).toHaveLength(6);
        for (const p of hull) expect(inside(poly, p)).toBe(true);
        expect(polygonArea(poly)).toBeGreaterThanOrEqual(polygonArea(hull));
    });
});
