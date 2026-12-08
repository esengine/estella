// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A profile read off the picture itself: the edge of the face against a plain background, and the places an edge can tell. */
import { describe, expect, it } from 'vitest';
import { profileLine } from '../src/people/profileLine';

const W = 300, H = 400;
/** How far forward a drawn face's edge is at each row, in pixels from the middle of the picture: brow, nose, lips, chin, then back to a neck. */
function forwardAt(y: number): number {
    const bump = (at: number, wide: number, high: number): number => high * Math.exp(-(((y - at) / wide) ** 2));
    if (y < 40 || y > 380) return -1e9;
    const base = 60 - Math.max(0, y - 300) * 1.6;
    return base + bump(100, 30, 8) + bump(190, 22, 34) + bump(238, 7, 7) + bump(256, 8, 6) + bump(292, 14, 6) - bump(140, 16, 6);
}
/** The face drawn looking left or right on a plain grey, as four bytes a pixel. */
function draw(facing: -1 | 1): Uint8Array {
    const rgba = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const out = (x - W / 2) * facing;
            rgba.set(out <= forwardAt(y) ? [200, 160, 140, 255] : [205, 205, 210, 255], (y * W + x) * 4);
        }
    }
    return rgba;
}

describe('a profile read off a picture', () => {
    it('finds the tip of the nose, the dips above and under it, and where the chin ends', () => {
        const got = profileLine(draw(-1), W, H, [0, 0, W, H], -1);
        expect(Math.abs(got.landmarks.noseTip![1] - 190)).toBeLessThanOrEqual(3);
        // The tip is the furthest toward the left the face gets.
        expect(Math.abs(got.landmarks.noseTip![0] - (W / 2 - forwardAt(got.landmarks.noseTip![1])))).toBeLessThanOrEqual(2);
        expect(got.landmarks.nasion![1]).toBeGreaterThan(130);
        expect(got.landmarks.nasion![1]).toBeLessThan(155);
        expect(got.landmarks.subnasale![1]).toBeGreaterThan(205);
        expect(got.landmarks.subnasale![1]).toBeLessThan(232);
        expect(got.landmarks.chinBottom![1]).toBeGreaterThan(300);
        expect(got.landmarks.chinBottom![1]).toBeLessThan(335);
        // Which rise of the edge is a lip is not said: the lips are in the line.
        expect(got.landmarks.lipsMid).toBeUndefined();
        // The line runs from the dip between the eyes to the end of the chin, a point a row, on the edge.
        expect(got.line[0]![1]).toBe(got.landmarks.nasion![1]);
        expect(got.line[got.line.length - 1]![1]).toBe(got.landmarks.chinBottom![1]);
        for (const [x, y] of got.line) expect(Math.abs(x - (W / 2 - forwardAt(y)))).toBeLessThanOrEqual(2.5);
    });

    it('reads a face looking the other way as the same face', () => {
        const left = profileLine(draw(-1), W, H, [0, 0, W, H], -1), right = profileLine(draw(1), W, H, [0, 0, W, H], 1);
        for (const name of ['noseTip', 'nasion', 'subnasale', 'chinBottom']) {
            expect(right.landmarks[name]![1]).toBe(left.landmarks[name]![1]);
            expect(Math.abs((right.landmarks[name]![0] - W / 2) + (left.landmarks[name]![0] - W / 2))).toBeLessThanOrEqual(1.5);
        }
    });

    it('says when there is no head against a plain background to read', () => {
        const plain = new Uint8Array(W * H * 4).fill(200);
        expect(() => profileLine(plain, W, H, [0, 0, W, H], -1)).toThrow(/no edge of a head/);
        expect(() => profileLine(plain, W, H, [10, 10, 20, 20], -1)).toThrow(/too small/);
    });
});
