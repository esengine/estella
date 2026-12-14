// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { bakeModel, validateModelSource } from '../src/modeling';

const grid = [
    [[-1, 2, 0], [0, 2, 0.2], [1, 2, 0]],
    [[-1, 1, 0], [0, 1, 0.5], [1, 1, 0]],
    [[-1, 0, 0], [0, -0.2, 1], [1, 0, 0]],
];
const make = (p = {}) => ({ version: 1, steps: [{ id: 'cape', op: 'fabric', grid, divisions: [4, 3], tag: 'veil', ...p }] });

describe('draped fabric from drawn sections', () => {
    it('blends the panel gradient without bleeding into the hem, lining or rim', () => {
        const panel = { endColor: [0, 0, 1], thickness: 0.01, hem: 0.04, trim: [1, 0, 0] };
        const painted = (options: object) => bakeModel(make({ ...panel, ...options })).poly.faces
            .filter(face => face.smoothColor);
        expect(painted({})).toHaveLength(0);
        expect(painted({ smoothColor: true })).toHaveLength(96);
        const outer = painted({ smoothColor: true, lining: [0, 1, 0] });
        expect(outer).toHaveLength(48);
        expect(outer.every(face => face.color?.[2] === 1)).toBe(true);
    });

    it('interpolates every control point and keeps UV landmarks at different resolutions', () => {
        for (const divisions of [[1, 1], [4, 3]]) {
            const { poly, report } = bakeModel(make({ divisions }));
            expect(poly.faces).toHaveLength(4 * divisions[0]! * divisions[1]!);
            expect(report.flippedEdges).toBe(0);
            for (const row of grid) for (const p of row) expect(poly.positions).toContainEqual(p);
            expect(poly.faces[0]).toMatchObject({ tag: 'veil', smooth: true });
            const f = poly.faces.find(q => q.cornerUvs?.some(([u, v]) => u === 0.5 && v === 0.5))!;
            const corner = f.cornerUvs!.findIndex(([u, v]) => u === 0.5 && v === 0.5);
            expect(poly.positions[f.v[corner]!]).toEqual([0, 1, 0.5]);
        }
    });

    it('closes a two-sided panel with a different lining and a measured hem', () => {
        const { report, poly } = bakeModel(make({
            grid: [[[-1, 1, 0], [1, 1, 0]], [[-1, 0, 0], [1, 0, 0]]],
            thickness: 0.02, hem: 0.03, trim: [1, 0, 0], lining: [0, 0, 1], at: [0, 2, 0],
        }));
        expect(report).toMatchObject({ openEdges: 0, insideOutShells: 0, flippedEdges: 0, degenerateFaces: 0, nonManifoldEdges: 0 });
        expect(report.bounds.min).toEqual([-1, 2, -0.02]);
        expect(poly.positions.some(p => Math.abs(p[1] - 2.03) < 1e-7)).toBe(true);
        expect(poly.faces.some(f => f.color?.[2] === 1 && f.color[0] === 0)).toBe(true);
        expect(poly.faces.filter(f => f.smooth && f.color?.[0] === 1 && f.color[1] === 0)).toHaveLength(4);
    });

    it('shares the seam of a skirt, but separates the two UV banks', () => {
        const ring = (y: number) => [[0, y, 1], [1, y, 0], [0, y, -1], [-1, y, 0]];
        const { report, poly } = bakeModel(make({ grid: [ring(2), ring(0)], closed: true, thickness: 0.03 }));
        expect(report).toMatchObject({ openEdges: 0, insideOutShells: 0, flippedEdges: 0, degenerateFaces: 0 });
        const top = poly.positions.findIndex(p => p[0] === 0 && p[1] === 2 && p[2] === 1);
        const u = poly.faces.filter(f => f.v.includes(top) && f.smooth).map(f => f.cornerUvs![f.v.indexOf(top)]![0]);
        expect(u.sort()).toEqual([0, 1]);
    });

    it.each([
        { grid: [] }, { grid: [grid[0], []] }, { grid: [grid[0], [[1, 0, 1]]] },
        { divisions: [1, 0] }, { divisions: [2.5, 3] }, { divisions: [1024, 1024] },
        { thickness: -1 }, { hem: -1 }, { trim: [1, 2, 3] }, { lining: [0, 1, 1] },
        { grid: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]], closed: true },
    ])('refuses a malformed panel at the named step %#', (p) => {
        expect(() => validateModelSource(make(p))).toThrow(/cape/);
    });
    it('keeps the colour ramp on both sides and reserves the last strip for embroidery', () => {
        const { poly } = bakeModel(make({
            divisions: [1, 1], color: [0, 0.25, 0.8], endColor: [0, 1, 0.7], hem: 0.02, trim: [1, 1, 0], thickness: 0.01,
        }));
        expect(poly.faces[0]!.color).toEqual([0, 0.25, 0.8, 1]);
        expect(poly.faces[2]!.color).toEqual([0, 1, 0.7, 1]);
        expect(poly.faces[4]!.color).toEqual([1, 1, 0, 1]);
        expect(poly.faces[8]!.color).toEqual(poly.faces[2]!.color);
        expect(() => validateModelSource(make({ endColor: [1, 0, -1] }))).toThrow(/cape/);
    });
    it('rejects a collapsed segment', () => {
        expect(() => bakeModel(make({ grid: [grid[0], grid[0]] }))).toThrow(/cape/);
    });
});
