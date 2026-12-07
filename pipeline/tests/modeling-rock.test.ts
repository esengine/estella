// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The rock step: one step makes a whole stone, the same numbers the same stone, at four levels of detail and one size.
 */
import { describe, expect, it } from 'vitest';
import { bakeModel, ROCK_HABITS, ROCK_KINDS, validateModelSource } from '../src/modeling';

const make = (fields: Record<string, unknown> = {}) => bakeModel({ version: 1, steps: [{ op: 'rock', size: 200, seed: 4, ...fields }] });
const span = (m: ReturnType<typeof make>) => m.report.bounds.size;

describe('the rock step', () => {
    it('makes a closed stone of every kind, as long as asked and part under y 0', () => {
        for (const kind of ROCK_KINDS) {
            const m = make({ kind });
            expect(m.report.openEdges, kind).toBe(0);
            expect(Math.max(...span(m)), kind).toBeGreaterThan(196);
            expect(Math.max(...span(m)), kind).toBeLessThan(206);
            // What is under the ground is the share its kind sinks, of its own height.
            const { min, size } = m.report.bounds;
            expect(-min[1] / size[1], kind).toBeGreaterThan(ROCK_HABITS[kind].sink * 0.6);
            expect(-min[1] / size[1], kind).toBeLessThan(ROCK_HABITS[kind].sink * 1.5 + 0.02);
            expect(m.poly.faces.every((f) => f.tag === 'rock' && f.color), kind).toBe(true);
        }
    });

    it('is the same stone for the same numbers, and another for another seed', () => {
        expect(make().poly.positions).toEqual(make().poly.positions);
        expect(make({ seed: 5 }).poly.positions).not.toEqual(make().poly.positions);
    });

    it('takes its build from three sizes, each side as long as asked', () => {
        const [w, h, d] = span(make({ size: [300, 80, 150] }));
        expect(Math.abs(w - 300)).toBeLessThan(8);
        expect(Math.abs(h - 80)).toBeLessThan(5);
        expect(Math.abs(d - 150)).toBeLessThan(6);
    });

    it('coarsens to the same stone at the same size, four times over', () => {
        const all = [0, 1, 2, 3].map((detail) => make({ detail }));
        const counts = all.map((m) => m.report.triangles);
        expect(counts[0]).toBeLessThan(450);
        expect(counts[1]).toBeLessThan(1600);
        expect(counts[2]).toBeGreaterThan(3000);
        expect(counts[2]).toBeLessThan(11000);
        expect(counts[3]).toBeGreaterThan(40000);
        for (let i = 1; i < 4; i++) expect(counts[i]).toBeGreaterThan(counts[i - 1]! * 2);
        // A far rock that stood taller or lower than the near one would jump as it swapped.
        const near = all[2]!.report.bounds;
        for (const m of all) {
            for (let k = 0; k < 3; k++) {
                expect(Math.abs(m.report.bounds.min[k]! - near.min[k]!)).toBeLessThan(200 * 0.035);
                expect(Math.abs(m.report.bounds.max[k]! - near.max[k]!)).toBeLessThan(200 * 0.035);
            }
        }
    });

    it('breaks along flat faces: fresh from the quarry it has edges, and worn to a river stone it has none', () => {
        // An edge is where two neighbouring triangles turn sharply from each other.
        const sharp = (m: ReturnType<typeof make>): number => {
            const P = m.poly.positions, normal = (v: number[]) => {
                const [a, b, c] = [P[v[0]!]!, P[v[1]!]!, P[v[2]!]!];
                const n = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
                const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
                return [n[0]! / l, n[1]! / l, n[2]! / l];
            };
            const first = new Map<string, number[]>();
            let turned = 0;
            for (const f of m.poly.faces) {
                const n = normal(f.v);
                for (let i = 0; i < 3; i++) {
                    const [a, b] = [f.v[i]!, f.v[(i + 1) % 3]!], key = a < b ? `${a}:${b}` : `${b}:${a}`, other = first.get(key);
                    if (!other) first.set(key, n);
                    else if (n[0]! * other[0]! + n[1]! * other[1]! + n[2]! * other[2]! < Math.cos(Math.PI / 4)) turned++;
                }
            }
            return turned;
        };
        const plain = { chips: 0, rough: 0, lumps: 0, strata: 0, cuts: 12 };
        expect(sharp(make({ ...plain, wear: 0 }))).toBeGreaterThan(60);
        expect(sharp(make({ ...plain, wear: 1 }))).toBe(0);
    });

    it('grows moss on what faces the sky, tagged for a later step to name', () => {
        const m = make({ moss: 0.6 });
        const moss = m.poly.faces.filter((f) => f.tag === 'moss');
        expect(moss.length).toBeGreaterThan(100);
        expect(moss.length).toBeLessThan(m.poly.faces.length * 0.6);
        expect(moss.every((f) => f.color![1] > f.color![0] && f.color![1] > f.color![2])).toBe(true);
        expect(make().poly.faces.some((f) => f.tag === 'moss')).toBe(false);
    });

    it('is thinned and its chips kept in a normal map, as a game draws it', () => {
        const m = bakeModel({ version: 1, normalBake: { size: 128 }, steps: [{ op: 'rock', size: 2, detail: 3, seed: 2 }, { op: 'decimate', triangles: 1200 }] });
        expect(m.report.triangles).toBeLessThan(1300);
        expect(m.detail?.high.faces.length).toBeGreaterThan(40000);
    });

    it('says what is wrong with what it was given', () => {
        const bad = (fields: Record<string, unknown>) => () => make(fields);
        expect(bad({ kind: 'granite' })).toThrow(/boulder, slab, pebble, shard, column, crag/);
        expect(bad({ size: 0 })).toThrow(/above 0/);
        expect(bad({ wear: 2 })).toThrow(/wear 2 must be 0..1/);
        expect(bad({ detail: 4 })).toThrow(/detail is 3/);
        expect(bad({ cuts: 100 })).toThrow(/0..64/);
        expect(() => validateModelSource({ version: 1, steps: [{ op: 'rock' }] })).toThrow(/size/);
    });
});
