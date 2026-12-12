// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { bakeModel, validateModelSource } from '../src/modeling';

const bodice = {
    op: 'turnaround', id: 'bodice', tag: 'silk', color: [0.8, 0.9, 1], sides: 12,
    origin: [100, 520, 380], unitsPerPixel: 0.005,
    rows: [[100, 70, 130, 360, 400], [125, 65, 135, 362, 416], [175, 95, 135, 376, 406]],
};
const source = (fields = {}) => ({ version: 1, steps: [{ ...bodice, ...fields }] });

describe('a model measured from a turnaround', () => {
    it('keeps each width and depth at its own height, even when the centre shifts in both views', () => {
        const m = bakeModel(source());
        // Baking compacts shared vertices in face traversal order.
        expect(m.poly.positions).toHaveLength(bodice.rows.length * bodice.sides);
        for (const [y, left, right, back, front] of bodice.rows) {
            const ring = m.poly.positions.filter(p => Math.abs(p[1] - (520 - y!) * 0.005) < 1e-8);
            expect(ring).toHaveLength(bodice.sides);
            expect(Math.min(...ring.map(p => p[0]))).toBeCloseTo((left! - 100) * 0.005);
            expect(Math.max(...ring.map(p => p[0]))).toBeCloseTo((right! - 100) * 0.005);
            expect(Math.min(...ring.map(p => p[2]))).toBeCloseTo((back! - 380) * 0.005);
            expect(Math.max(...ring.map(p => p[2]))).toBeCloseTo((front! - 380) * 0.005);
        }
        expect(m.report).toMatchObject({ openEdges: 0, flippedEdges: 0, insideOutShells: 0, degenerateFaces: 0 });
        expect(m.poly.faces[0]).toMatchObject({ tag: 'silk', color: [0.8, 0.9, 1, 1] });
    });

    it('makes an uncapped sleeve and respects the placement of a second piece', () => {
        const m = bakeModel({ version: 1, steps: [bodice, { ...bodice, id: 'sleeve', at: [1, 0, 0], cap: false }] });
        expect(m.report.openEdges).toBe(24);
        expect(m.report.bounds.max[0]).toBeCloseTo(1.175);
    });

    it.each([
        { unitsPerPixel: 0 }, { unitsPerPixel: -1 }, { sides: 6 }, { sides: 100000 },
        { rows: [[1, 2, 3, 4, 5]] }, { rows: [[1, 2, 3, 4, 5], [2, 2, 2, 4, 5]] },
        { rows: [[1, 2, 3, 4, 5], [0, 2, 3, 4, 5]] }, { rows: [[1, 2, 3, 4, 5], [2, 2, 3, 6, 5]] },
        { rows: [[1, 2, 3, 4, 5], [2, 2, 3, NaN, 6]] },
    ])('rejects invalid calibration or crossed outlines in the named step', fields => {
        expect(() => validateModelSource(source(fields))).toThrow(/bodice/);
    });
});
