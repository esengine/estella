// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** Clothes cut as flat panels: they fall onto what is there and stay outside it, seams close, a tie gathers, and a seam that cannot close is said. */
import { describe, expect, it } from 'vitest';
import { bakeModel, buildPolyMesh, validateModelSource, type ModelStep } from '../src/modeling';
import { triangulatePoints } from '../src/modeling/cloth';
import { findMakeHumanData } from '../src/people/makehumanData';
import { PERSON_TAGS } from '../src/modeling/person';
import type { PolyMesh } from '../src/modeling/polyMesh';

const build = (steps: unknown[]): PolyMesh => buildPolyMesh(validateModelSource({ version: 1, steps: steps as ModelStep[] })).mesh;
const of = (mesh: PolyMesh, tag: string): number[][] => [...new Set(mesh.faces.filter((f) => f.tag === tag).flatMap((f) => f.v))].map((v) => [...mesh.positions[v]!]);
const square = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
const ball = { op: 'sphere', radius: 0.3, rings: 24, sides: 32, at: [0, 0.3, 0], tag: 'ball' };
const post = { op: 'cylinder', radius: 0.15, height: 1.6, sides: 32, at: [0, 0.8, 0], tag: 'post' };
const sheet = [[-0.35, 0], [0.35, 0], [0.35, 1], [-0.35, 1]];
const both = (from: number, to: number): unknown => ({ a: { panel: 'front', from, to }, b: { panel: 'back', from, to } });
const tube = (extra: Record<string, unknown> = {}, half = 0.3): unknown => ({
    op: 'cloth', cell: 0.04, steps: 300,
    panels: [{ name: 'front', points: sheet, at: [0, 0.4, half] }, { name: 'back', points: sheet, at: [0, 0.4, -half], back: true }],
    seams: [both(1, 2), both(3, 0)], ...extra,
});

describe('triangulating points', () => {
    it('covers a square of points with triangles that turn one way and share no area', () => {
        const points: number[] = [];
        for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) points.push(x + (y % 2) * 0.31, y * 0.9 + x * 0.013);
        const flat = Float64Array.from(points);
        const triangles = triangulatePoints(flat);
        let area = 0;
        for (let t = 0; t < triangles.length; t += 3) {
            const [a, b, c] = [triangles[t]! * 2, triangles[t + 1]! * 2, triangles[t + 2]! * 2];
            const twice = (flat[b]! - flat[a]!) * (flat[c + 1]! - flat[a + 1]!) - (flat[b + 1]! - flat[a + 1]!) * (flat[c]! - flat[a]!);
            expect(twice).toBeGreaterThan(0);
            area += twice / 2;
        }
        // The hull of the points: a parallelogram four across and 3.6 up, less the four slivers its slanted ends leave.
        expect(area).toBeGreaterThan(13);
        expect(area).toBeLessThan(4.4 * 3.7);
        expect(new Set(triangles).size).toBe(25);
    });
});

describe('cloth', () => {
    it('falls over a ball, lies on it and hangs off it, and never goes inside', () => {
        const mesh = build([ball, { op: 'cloth', cell: 0.04, steps: 300, panels: [{ name: 'sheet', points: square, at: [0, 0.68, 0], right: [1, 0, 0], up: [0, 0, -1] }] }]);
        const points = of(mesh, 'cloth');
        for (const [x, y, z] of points) expect(Math.hypot(x!, y! - 0.3, z!)).toBeGreaterThan(0.3);
        const top = Math.max(...points.map((q) => q[1]!)), low = Math.min(...points.map((q) => q[1]!));
        expect(top).toBeGreaterThan(0.6);
        expect(top).toBeLessThan(0.62);
        // Its corners hung down past the ball's middle, and it kept its size: it is cloth, not rubber.
        expect(low).toBeLessThan(0.25);
        const corner = points.reduce((far, q) => (Math.hypot(q[0]!, q[2]!) > Math.hypot(far[0]!, far[2]!) ? q : far));
        expect(Math.hypot(corner[0]!, corner[1]! - top, corner[2]!)).toBeGreaterThan(0.5);
        expect(mesh.faces.some((f) => f.tag === 'clothInside')).toBe(true);
    });

    it('sews two panels into a tube round a post, and a tie holds it up where it would slide off', () => {
        const tied = build([post, tube({ ties: [{ at: [0, 1.3, 0], width: 0.1, tight: 0.45 }] })]);
        const loose = build([post, tube()]);
        const span = (mesh: PolyMesh): number[] => { const ys = of(mesh, 'cloth').map((q) => q[1]!); return [Math.min(...ys), Math.max(...ys)]; };
        expect(tied.notes?.join(' ') ?? '').not.toMatch(/did not close/);
        // Tied, its top stays near where it was stood; let go, the whole tube is on the ground.
        expect(span(tied)[1]).toBeGreaterThan(1.2);
        expect(span(loose)[1]).toBeLessThan(1.1);
        // Round the post: cloth on every side of it, and all of it outside.
        const points = of(tied, 'cloth');
        for (const [x, , z] of points) expect(Math.hypot(x!, z!)).toBeGreaterThan(0.15);
        for (const side of [[1, 0], [-1, 0], [0, 1], [0, -1]]) expect(points.some((q) => q[0]! * side[0]! + q[2]! * side[1]! > 0.14)).toBe(true);
    });

    it('says where the cloth had to stretch, and which seam could not close, when the panels are too small', () => {
        const narrow = [[-0.12, 0], [0.12, 0], [0.12, 1], [-0.12, 1]];
        const small = (half: number): string => bakeModel({ version: 1, steps: [post, { op: 'cloth', cell: 0.04, steps: 200, panels: [{ name: 'front', points: narrow, at: [0, 0.4, half] }, { name: 'back', points: narrow, at: [0, 0.4, -half], back: true }], seams: [both(1, 2), both(3, 0)] }] }).report.warnings.join('\n');
        // Two panels a quarter of the way round each cannot go round: sewn all the same, they are stretched.
        expect(small(0.3)).toMatch(/panel "(front|back)" is stretched to \d\.\d times its length near \[/);
        expect(bakeModel({ version: 1, steps: [post, tube()] }).report.warnings.join('\n')).not.toMatch(/stretched|did not close/);
    });

    it('refuses what cannot be made', () => {
        expect(() => build([post, tube({ seams: [{ a: { panel: 'front', from: 1, to: 2 }, b: { panel: 'side', from: 1, to: 2 } }] })])).toThrow(/names panel "side"/);
        expect(() => build([post, tube({ seams: [both(1, 2), both(1, 2)] })])).toThrow(/two seams take the edge/);
        expect(() => build([post, tube({ ties: [{ at: [0, 5, 0] }] })])).toThrow(/holds no cloth/);
        expect(() => build([post, tube({ cell: 0.001 })])).toThrow(/cell 0.001 must be/);
        expect(() => build([post, tube({ over: 'nothing' })])).toThrow(/matched no face/);
        expect(() => validateModelSource({ steps: [{ op: 'cloth', panels: [{ name: 'a', points: [[0, 0]] }] }] })).toThrow(/panels/);
    });
});

// The body is MakeHuman's, which is not in the repository: this runs where MakeHuman or MPFB is installed.
describe.skipIf(!findMakeHumanData())('the person step', () => {
    it('adds a body with a humanoid\'s tags and bones, the height it is asked for', () => {
        const who = { gender: 0, age: 24, african: 0, asian: 1, caucasian: 0 };
        const mesh = build([{ op: 'person', ...who }]);
        const tags = new Set(mesh.faces.map((f) => f.tag));
        for (const tag of ['torso', 'arm', 'hand', 'leg', 'foot', 'neck', 'face', 'scalp', 'ear', 'eye', 'iris', 'pupil']) expect(tags.has(tag)).toBe(true);
        for (const tag of tags) expect(PERSON_TAGS).toContain(tag);
        const height = (m: PolyMesh): number => Math.max(...m.positions.map((q) => q[1]));
        expect(height(mesh)).toBeGreaterThan(1.4);
        expect(height(build([{ op: 'person', ...who, height: 1 }]))).toBeGreaterThan(height(mesh) + 0.1);
        // The scalp is above the face, the hands are the far ends of the arms.
        const mean = (tag: string, k: number): number => { const q = of(mesh, tag); return q.reduce((s, v) => s + v[k]!, 0) / q.length; };
        expect(mean('scalp', 1)).toBeGreaterThan(mean('face', 1));
        expect(Math.max(...of(mesh, 'hand').map((q) => Math.abs(q[0]!)))).toBeGreaterThan(Math.max(...of(mesh, 'torso').map((q) => Math.abs(q[0]!))));
        const source = validateModelSource({ version: 1, rig: { person: who }, steps: [{ op: 'person', ...who } as ModelStep] });
        const joints = (source.rig as unknown as { joints: { name: string; at: number[]; mirror?: string }[]; worn: string[] }).joints;
        expect(joints.map((j) => j.name)).toEqual(expect.arrayContaining(['hips', 'spine', 'chest', 'neck', 'head', 'upperArm', 'forearm', 'hand', 'thigh', 'shin', 'foot', 'index1', 'little4']));
        const at = (name: string): number[] => joints.find((j) => j.name === name)!.at;
        expect(at('head')[1]).toBeGreaterThan(at('neck')[1]!);
        expect(at('shin')[1]).toBeLessThan(at('thigh')[1]!);
        expect(at('upperArm')[0]).toBeGreaterThan(0.1);
        expect(() => build([{ op: 'person', details: { 'nose/no-such-slider': 0.5 } }])).toThrow(/no slider is named/);
    }, 60000);
});
