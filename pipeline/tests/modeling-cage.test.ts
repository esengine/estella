// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { bakeModel, renderModelSheet, validateModelSource, type ModelStep } from '../src/modeling';
import { MAX_FACES } from '../src/modeling/modelOps';

const surface = {
    op: 'cage', tag: 'cheek', smooth: true,
    vertices: [[-1, -1, 0], [0, -1, 0], [1, -1, 0], [-1, 1, 0], [0, 1, 0], [1, 1, 0]],
    loops: [[0, 1, 4, 3], [1, 2, 5, 4]],
    colors: [[1, 0, 0], [0, 0, 1, 0.75]],
};
const source = (...steps: ModelStep[]) => ({ version: 1, steps });

describe('indexed control cage', () => {
    it('blends paint across shared vertices only when requested, in preview and bake', () => {
        const blended = bakeModel(source({ ...surface, smoothColor: true }));
        expect(blended.report.vertices).toBeLessThan(bakeModel(source(surface)).report.vertices);
        const { rgba, width } = renderModelSheet(blended, ['front'], 128);
        const center = (64 * width + 64) * 4;
        expect(rgba[center]).toBeGreaterThan(80);
        expect(rgba[center + 2]).toBeGreaterThan(80);
    });

    it('retains the shared edge at a color boundary and draws the supplied winding', () => {
        const model = bakeModel(source(surface));
        expect(model.poly.positions).toHaveLength(6);
        expect(model.report.openEdges).toBe(6);
        expect(model.report.flippedEdges).toBe(0);
        expect(model.poly.faces.map((f) => f.color)).toEqual([[1, 0, 0, 1], [0, 0, 1, 0.75]]);
        expect(model.poly.faces.every((f) => f.smooth && f.tag === 'cheek')).toBe(true);
        const { rgba, width } = renderModelSheet(model, ['front'], 128);
        const pixel = (x: number, channel: number) => rgba[(64 * width + x) * 4 + channel]!;
        expect(pixel(44, 0)).toBeGreaterThan(180);
        expect(pixel(44, 2)).toBe(0);
        expect(pixel(84, 0)).toBe(0);
        expect(pixel(84, 2)).toBeGreaterThan(180);
    });

    it('appends local indices after earlier geometry, then subdivides just the selected cage', () => {
        const model = bakeModel(source(
            { op: 'box', size: 1, tag: 'base' },
            {
                op: 'cage', tag: 'crest', at: [4, 0, 0], color: [0, 1, 0],
                vertices: [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0], [0, 0, 1]],
                loops: [[3, 2, 1, 0], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]],
            },
            { op: 'subdivide', faces: 'crest', levels: 1 },
        ));
        expect(model.report).toMatchObject({ shells: 2, openEdges: 0, flippedEdges: 0, insideOutShells: 0 });
        expect(model.poly.faces.filter((f) => f.tag === 'base')).toHaveLength(6);
        const crest = model.poly.faces.filter((f) => f.tag === 'crest');
        expect(crest).toHaveLength(16);
        for (const f of crest) {
            expect(f.color).toEqual([0, 1, 0, 1]);
            expect(f.v.every((i) => model.poly.positions[i]![0] >= 3)).toBe(true);
        }
    });

    it('keeps a concave outline as one face until baking', () => {
        const model = bakeModel(source({
            op: 'cage', vertices: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [1, 1, 0], [0, 2, 0]],
            loops: [[0, 1, 2, 3, 4]],
        }));
        expect(model.poly.faces).toHaveLength(1);
        expect(model.triangles).toHaveLength(3);
    });

    it.each([
        { loops: [] }, { loops: [[0, 1]] }, { loops: [[0, 1, 2, 0]] },
        { loops: [[0, 1.5, 2]] }, { loops: [[0, -1, 2]] }, { loops: [Array.from({ length: 33 }, (_, i) => i)] },
        { colors: [[1, 0]] }, { colors: [[0, 0, 1, 1.2]] }, { colors: [[0, NaN, 1]] },
        { colors: [[0, 0, 1], null] }, { vertices: [[1, 2, Infinity]] }, { tag: 42 }, { smooth: 1 },
    ])('rejects malformed input during source validation, case %#', (fields) => {
        expect(() => validateModelSource(source({ ...surface, ...fields }))).toThrow(/cage/);
    });

    it('rejects oversized input before walking the loops', () => {
        expect(() => validateModelSource(source({ ...surface, loops: Array(MAX_FACES + 1) }))).toThrow(/loops/);
    });

    it('identifies the bad face instead of borrowing a vertex or color from a neighbour', () => {
        expect(() => bakeModel(source({ op: 'box', size: 2 }, { ...surface, loops: [[0, 1, 3], [3, 4, 6]] })))
            .toThrow(/loops\[1\].*vertex 6/);
        expect(() => bakeModel(source({ ...surface, colors: [[1, 1, 1]] }))).toThrow(/one color per face/);
        expect(() => bakeModel(source({ ...surface, loops: [[0, 1, 2], [1, 2, 5]] }))).toThrow(/loops\[0\].*area/);
    });
});
