// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** Hair dressed lock by lock: roots on the scalp given, each lock going the way it is told, and never through the head. */
import { describe, expect, it } from 'vitest';
import { parseBaseObj } from '../src/people/makehumanData';
import { headEllipsoid, styleHair, type HairStyle } from '../src/people/hairStyle';

// The top half of a ball 0.09 across... a scalp: rings of quads from its rim to a small cap.
const R = 0.09, RINGS = 8, AROUND = 16;
const lines: string[] = [];
for (let r = 0; r <= RINGS; r++) for (let a = 0; a < AROUND; a++) {
    const up = (r / RINGS) * (Math.PI / 2) * 0.95, turn = (a / AROUND) * Math.PI * 2;
    lines.push(`v ${(R * Math.cos(up) * Math.cos(turn) * 10).toFixed(5)} ${((1.6 + R * Math.sin(up)) * 10).toFixed(5)} ${(R * Math.cos(up) * Math.sin(turn) * 10).toFixed(5)}`);
}
lines.push('g body');
for (let r = 0; r < RINGS; r++) for (let a = 0; a < AROUND; a++) {
    const at = (rr: number, aa: number): number => rr * AROUND + (aa % AROUND) + 1;
    lines.push(`f ${at(r, a)} ${at(r + 1, a)} ${at(r + 1, a + 1)} ${at(r, a + 1)}`);
}
const base = parseBaseObj(lines.join('\n'));
const scalp = base.faces.map((_, i) => i);
const style = (locks: HairStyle['locks'], extra: Partial<HairStyle> = {}): ReturnType<typeof styleHair> => styleHair(base, base.positions, scalp, { locks, seed: 3, ...extra });
const point = (set: { positions: Float32Array }, i: number): number[] => [...set.positions.slice(i * 3, i * 3 + 3)];
const fromCentre = (p: number[]): number => Math.hypot(p[0]!, p[1]! - 1.6, p[2]!);

describe('dressing hair', () => {
    it('finds the head the scalp is on', () => {
        const head = headEllipsoid(base.positions, [...new Set(base.faces.flatMap((f) => f.v))]);
        expect(head.radii[0]).toBeCloseTo(R, 3);
        expect(head.radii[2]).toBeCloseTo(R, 3);
        expect(head.center[1] + head.radii[1]).toBeCloseTo(1.6 + R * Math.sin((Math.PI / 2) * 0.95), 3);
    });

    it('makes a strand several hairs wide unless told its width, thinning to its tip', () => {
        const knot = [0, 1.6 + R, 0] as const;
        const plain = style([{ strands: 4, points: 6, to: knot }]).groups[0]!.strands;
        // Radii in metres: 0.6 mm wide at the root, 0.3 mm at the tip.
        expect(plain.radii[0]).toBeCloseTo(0.0003, 6);
        expect(plain.radii[5]).toBeCloseTo(0.00015, 6);
        const fine = style([{ strands: 4, points: 6, to: knot, width: { root: 0.1, tip: 0.04 } }]).groups[0]!.strands;
        expect(fine.radii[0]).toBeCloseTo(0.00005, 6);
        expect(fine.radii[5]).toBeCloseTo(0.00002, 6);
    });

    it('draws a lock to a point over the head, not through it', () => {
        const knot = [0, 1.6 + R, 0] as const;
        const { strands } = style([{ strands: 200, points: 12, to: knot, stray: 0 }]).groups[0]!;
        expect(strands.counts.length).toBe(200);
        expect([...strands.counts].every((n) => n === 12)).toBe(true);
        let inside = 0;
        for (let s = 0; s < 200; s++) {
            expect(fromCentre(point(strands, s * 12 + 11))).toBeGreaterThan(R * 0.9);
            const tip = point(strands, s * 12 + 11);
            expect(Math.hypot(tip[0]! - knot[0], tip[1]! - knot[1], tip[2]! - knot[2])).toBeLessThan(0.02);
            for (let i = 0; i < 12; i++) if (fromCentre(point(strands, s * 12 + i)) < R * 0.97) inside++;
        }
        expect(inside).toBe(0);
    });

    it('takes only the roots in a lock\'s part of the scalp, and gathers them along its line', () => {
        const guide = [[0.09, 1.6, 0], [0.11, 1.5, 0], [0.11, 1.3, 0]] as const;
        const made = style([{ strands: 120, points: 10, guides: [guide], gather: 1, stray: 0, within: { min: [0.03, null, null] } }]);
        const { strands } = made.groups[0]!;
        for (let s = 0; s < 120; s++) {
            expect(point(strands, s * 10)[0]).toBeGreaterThan(0.03 - 1e-6);
            const tip = point(strands, s * 10 + 9);
            expect(Math.hypot(tip[0]! - 0.11, tip[1]! - 1.3, tip[2]!)).toBeLessThan(1e-3);
        }
        // Not gathered, a strand keeps the offset it started with.
        const loose = style([{ strands: 120, points: 10, guides: [guide], gather: 0, stray: 0, within: { min: [0.03, null, null] } }]).groups[0]!.strands;
        let spread = 0;
        for (let s = 0; s < 120; s++) spread = Math.max(spread, Math.abs(point(loose, s * 10 + 9)[2]!));
        expect(spread).toBeGreaterThan(0.03);
    });

    it('winds a knot round its ring, and keeps hair off what it is told to', () => {
        const coil = { center: [0, 1.75, 0] as const, radius: 0.03, thickness: 0.01 };
        const knot = style([{ strands: 80, points: 12, coil, stray: 0 }]).groups[0]!.strands;
        for (let i = 0; i < 80 * 12; i++) {
            const p = point(knot, i);
            const ring = Math.hypot(p[0]!, p[2]!);
            expect(ring).toBeGreaterThan(0.019);
            expect(ring).toBeLessThan(0.041);
            expect(Math.abs(p[1]! - 1.75)).toBeLessThan(0.0101);
        }
        const shoulder = { center: [0.11, 1.4, 0] as const, radii: [0.05, 0.05, 0.05] as const };
        const fall = style([{ strands: 60, points: 16, guides: [[[0.09, 1.6, 0], [0.11, 1.5, 0], [0.11, 1.3, 0]]], gather: 1, stray: 0 }], { collide: [shoulder] }).groups[0]!.strands;
        for (let i = 0; i < 60 * 16; i++) { const p = point(fall, i); expect(Math.hypot(p[0]! - 0.11, p[1]! - 1.4, p[2]!)).toBeGreaterThan(0.0499); }
    });

    it('stands a knot\'s ring across the axis it is given', () => {
        const coil = { center: [0, 1.75, 0] as const, radius: 0.03, thickness: 0.01, axis: [2, 0, 0] as const };
        const knot = style([{ strands: 80, points: 12, coil, stray: 0 }]).groups[0]!.strands;
        for (let i = 0; i < 80 * 12; i++) {
            const p = point(knot, i);
            const ring = Math.hypot(p[1]! - 1.75, p[2]!);
            expect(ring).toBeGreaterThan(0.019);
            expect(ring).toBeLessThan(0.041);
            expect(Math.abs(p[0]!)).toBeLessThan(0.0101);
        }
    });

    it('is the same hair for the same seed, and says what a lock lacks', () => {
        const lock = { strands: 30, to: [0, 1.7, 0] as const };
        expect([...style([lock]).groups[0]!.strands.positions]).toEqual([...style([lock]).groups[0]!.strands.positions]);
        expect(() => style([{ strands: 10 }])).toThrow(/a lock goes one way/);
        expect(() => style([{ strands: 10, to: [0, 1.7, 0], coil: { center: [0, 0, 0], radius: 1, thickness: 1 } }])).toThrow(/a lock goes one way/);
        expect(() => style([{ strands: 10, to: [0, 1.7, 0], within: { min: [5, null, null] } }])).toThrow(/none of the scalp is inside/);
        expect(() => style([{ strands: 0, to: [0, 1.7, 0] }])).toThrow(/strands 0 must be/);
        expect(() => styleHair(base, base.positions, [], { locks: [lock] })).toThrow(/needs a scalp/);
    });
});
