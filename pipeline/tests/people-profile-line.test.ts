// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A profile read off the picture itself: the edge of the face against a plain background, and the places an edge can tell. */
import { describe, expect, it } from 'vitest';
import { headProfile, profileLine, profilePlaces } from '../src/people/profileLine';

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

    it('leaves out a fringe of hair standing before the brow, when told the skin’s colour', () => {
        // A dark block of hair further forward than the nose, over the rows above the eyes.
        const rgba = draw(-1);
        for (let y = 85; y < 125; y++) for (let x = W / 2 - 120; x < W / 2; x++) rgba.set([40, 30, 25, 255], (y * W + x) * 4);
        const blind = profileLine(rgba, W, H, [0, 0, W, H], -1);
        expect(blind.landmarks.noseTip![1]).toBeLessThan(130);
        const told = profileLine(rgba, W, H, [0, 0, W, H], -1, [200, 160, 140]);
        expect(Math.abs(told.landmarks.noseTip![1] - 190)).toBeLessThanOrEqual(3);
        for (const [, y] of told.line) expect(y < 85 || y >= 125).toBe(true);
    });

    it('reads a head’s own profile as it reads a picture’s, so a place found on one is the place on the other', () => {
        // One triangle standing in the middle plane: its front edge runs from the top back to a point a tenth of a metre forward at the bottom.
        const positions = Float32Array.from([0, 1, 0, 0, 0, 0.1, 0, 0, 0]);
        const own = headProfile(positions, [0, 1, 2], 0.01);
        expect(own.top).toBe(1);
        expect(own.forward.length).toBe(101);
        // Half way down it is half as far forward, in rows.
        expect(own.forward[50]).toBeCloseTo(5, 6);
        expect(own.forward[100]).toBeCloseTo(10, 6);
        // And the places of an edge are found by the same rule whichever it came from.
        const forward = new Float64Array(400).fill(NaN);
        for (let r = 40; r <= 380; r++) forward[r] = forwardAt(r);
        const places = profilePlaces(forward)!;
        const read = profileLine(draw(-1), W, H, [0, 0, W, H], -1);
        expect(Math.abs(places.tip - read.landmarks.noseTip![1])).toBeLessThanOrEqual(2);
        expect(Math.abs(places.chin - read.landmarks.chinBottom![1])).toBeLessThanOrEqual(3);
        expect(profilePlaces(new Float64Array(50).fill(NaN))).toBeNull();
    });

    it('says when there is no head against a plain background to read', () => {
        const plain = new Uint8Array(W * H * 4).fill(200);
        expect(() => profileLine(plain, W, H, [0, 0, W, H], -1)).toThrow(/no edge of a head/);
        expect(() => profileLine(plain, W, H, [10, 10, 20, 20], -1)).toThrow(/too small/);
    });
});
