// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A part that swings along a line of its own: where its chain runs, how a vertex is shared along it, and what stays held. */
import { describe, expect, it } from 'vitest';
import { bakeModel, validateModelSource, type BakedModel, type ModelStep } from '../src/modeling';

// A head, and a ponytail running out from the back of it and down: a box stretched along the line, cut so it can bend.
const head: ModelStep = { op: 'box', size: [0.3, 0.3, 0.3], at: [0, 1.6, 0], tag: 'head' };
const tail: ModelStep = { op: 'box', size: [0.06, 0.06, 0.6], at: [0, 1.6, -0.45], tag: 'pony' };
const steps: ModelStep[] = [head, tail, { op: 'slice', faces: 'pony', axis: 'z', at: [-0.3, -0.4, -0.5, -0.6, -0.7] }];
const path: [number, number, number][] = [[0, 1.6, -0.15], [0, 1.6, -0.45], [0, 1.6, -0.75]];
const joints = [{ name: 'root', at: [0, 0, 0] }, { name: 'head', at: [0, 1.5, 0], parent: 'root' }];
const tied = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): BakedModel => bakeModel({
    version: 1, steps, rig: { joints, tails: [{ faces: 'pony', parent: 'head', path, ...over }], ...extra },
});

describe('rig.tails', () => {
    it('adds a joint at each point of the path, the first under its parent and each under the one before', () => {
        const m = tied();
        const js = m.rig!.joints;
        expect(js).toHaveLength(2 + 3);
        expect(js.slice(2).map((j) => j.name)).toEqual(['tail0.0', 'tail0.1', 'tail0.2']);
        expect(js[2]!.parent).toBe(1);
        expect(js[3]!.parent).toBe(2);
        expect(js[4]!.parent).toBe(3);
        expect(js[4]!.at).toEqual([0, 1.6, -0.75]);
    });

    it('swings from its first joint, as a spring with the stiffness and drag asked for', () => {
        const m = tied({ stiffness: 0.2, drag: 0.4 });
        expect(m.rig!.springs).toEqual([{ root: 2, stiffness: 0.2, drag: 0.4, colliders: [] }]);
    });

    it('shares each vertex between the two joints either side of the nearest place on the line, by how far along it is', () => {
        const m = tied();
        const { joints: bound, weights } = m.rig!.skin;
        let seen = 0;
        m.poly.positions.forEach((p, v) => {
            if (p[2] > -0.16) return;
            const z = -p[2];
            const t = Math.min(1, (z - 0.15) / 0.3);
            const segment = z <= 0.45 ? 0 : 1;
            const along = segment === 0 ? t : Math.min(1, (z - 0.45) / 0.3);
            const w = new Map<number, number>();
            for (let k = 0; k < 4; k++) if (weights[v * 4 + k]! > 1e-6) w.set(bound[v * 4 + k]!, weights[v * 4 + k]!);
            expect(w.get(2 + segment + 1) ?? 0).toBeCloseTo(along, 4);
            expect([...w.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
            seen++;
        });
        expect(seen).toBeGreaterThan(8);
    });

    it('leaves the head to the skin it had, and a vertex further from the line than radius', () => {
        const m = tied({ radius: 0.02 });
        const { joints: bound, weights } = m.rig!.skin;
        m.poly.positions.forEach((_, v) => {
            for (let k = 0; k < 4; k++) if (weights[v * 4 + k]! > 1e-6) expect(bound[v * 4 + k]).toBeLessThan(2);
        });
    });

    it('stays out of the colliders it names', () => {
        const m = tied({ colliders: ['neck'] }, { colliders: [{ name: 'neck', joint: 'head', radius: 0.1 }] });
        expect(m.rig!.springs![0]!.colliders).toEqual(['neck']);
    });

    it('says what is wrong with a tail before baking', () => {
        const check = (t: Record<string, unknown>) => () => validateModelSource({ version: 1, steps, rig: { joints, tails: [{ faces: 'pony', parent: 'head', path, ...t }] } });
        expect(check({})).not.toThrow();
        expect(check({ path: [[0, 1, 0]] })).toThrow(/path must be 2\.\.16 points/);
        expect(check({ parent: 'tail' })).toThrow(/names no joint "tail"/);
        expect(check({ stiffness: 2 })).toThrow(/stiffness must be 0\.\.1/);
        expect(check({ colliders: ['neck'] })).toThrow(/no collider "neck"/);
        expect(check({ length: 3 })).toThrow(/unknown field "length"/);
        expect(() => bakeModel({ version: 1, steps, rig: { joints, tails: [{ faces: 'nothing', parent: 'head', path }] } })).toThrow(/matched no face/);
    });
});
