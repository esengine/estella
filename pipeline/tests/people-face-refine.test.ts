// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A face moved past its sliders: the template's own vertices go to where pictures mark them, smoothly and evenly, and a person's shape carries the result. */
import { describe, expect, it } from 'vitest';
import { MakeHumanData, findMakeHumanData } from '../src/people/makehumanData';
import { shapePositions } from '../src/people/personShape';
import { FACE_LANDMARKS } from '../src/people/faceFit';
import { refineFace } from '../src/people/faceRefine';
import { personFaceVertices, personHeadVertices } from '../src/modeling/person';

// The template is MakeHuman's, which is not in the repository: these run where MakeHuman or MPFB is installed.
const folder = findMakeHumanData();
describe.skipIf(!folder)('refining a face', () => {
    const data = folder ? new MakeHumanData(folder) : null!;
    const who = { gender: 0, age: 25, origin: { asian: 1 } };
    const names = Object.keys(FACE_LANDMARKS);
    /** The named points as a camera far away sees them, turned by @p yaw degrees. */
    const shoot = (from: Float32Array, yaw: number, keep: (name: string) => boolean = () => true): Record<string, [number, number]> => {
        const a = yaw * Math.PI / 180;
        const out: Record<string, [number, number]> = {};
        for (const name of names.filter(keep)) {
            const v = FACE_LANDMARKS[name]! * 3;
            out[name] = [400 + 3000 * (Math.cos(a) * from[v]! + Math.sin(a) * from[v + 2]!), 5000 - 3000 * from[v + 1]!];
        }
        return out;
    };

    it('carries a person\'s own offsets, after the sliders', () => {
        const plain = shapePositions(data, who);
        const tip = FACE_LANDMARKS.noseTip!;
        const moved = shapePositions(data, { ...who, offsets: { indices: [tip], deltas: [0, 0.001, 0.002] } });
        expect(moved[tip * 3 + 1]! - plain[tip * 3 + 1]!).toBeCloseTo(0.001, 6);
        expect(moved[tip * 3 + 2]! - plain[tip * 3 + 2]!).toBeCloseTo(0.002, 6);
        expect(moved[(tip + 1) * 3 + 2]).toBe(plain[(tip + 1) * 3 + 2]);
        expect(() => shapePositions(data, { ...who, offsets: { indices: [tip], deltas: [0, 0] } })).toThrow(/1 vertices need 3 numbers/);
        expect(() => shapePositions(data, { ...who, offsets: { indices: [9e6], deltas: [0, 0, 0] } })).toThrow(/no vertex/);
    });

    it('moves the face to where three pictures mark it, the same on both sides, and leaves the back of the head alone', () => {
        const rest = shapePositions(data, who);
        // A face no slider set here makes: a wider, lower chin and cheeks pushed forward.
        const face = shapePositions(data, { ...who, strokes: [
            { brush: 'move', at: [0, rest[FACE_LANDMARKS.chinFront! * 3 + 1]!, rest[FACE_LANDMARKS.chinFront! * 3 + 2]!], radius: 0.03, by: [0, -0.004, 0.003] },
            { brush: 'move', at: [rest[FACE_LANDMARKS.mouthCornerL! * 3]!, rest[FACE_LANDMARKS.mouthCornerL! * 3 + 1]!, rest[FACE_LANDMARKS.mouthCornerL! * 3 + 2]!], radius: 0.02, by: [0.003, 0, 0] },
        ] });
        const near = (n: string): boolean => !n.endsWith('L');
        const views = [{ landmarks: shoot(face, 0), yaw: 0 }, { landmarks: shoot(face, 35, near), yaw: 35 }, { landmarks: shoot(face, 90, near), yaw: 90 }];
        const out = refineFace(data, rest, views, { region: personHeadVertices(data), outline: personFaceVertices(data) });
        for (let i = 0; i < 3; i++) {
            expect(out.before[i]).toBeGreaterThan(0.5);
            expect(out.after[i]).toBeLessThan(out.before[i]! * 0.4);
        }
        const delta = new Map(out.offsets.indices.map((v, i) => [v, out.offsets.deltas.slice(i * 3, i * 3 + 3)]));
        // The chin came down and forward about as far as it was pulled.
        const chin = delta.get(FACE_LANDMARKS.chinFront!)!;
        expect(chin[1]).toBeLessThan(-0.002);
        expect(chin[2]).toBeGreaterThan(0.001);
        // The two corners of the mouth moved apart by the same amount.
        const [left, right] = [delta.get(FACE_LANDMARKS.mouthCornerL!)!, delta.get(FACE_LANDMARKS.mouthCornerR!)!];
        expect(left[0]).toBeGreaterThan(0.001);
        expect(right[0]).toBeCloseTo(-left[0]!, 6);
        expect(right[1]).toBeCloseTo(left[1]!, 6);
        // Nothing is pulled into a spike: no vertex moves much further than the marks did.
        let most = 0;
        for (const d of delta.values()) most = Math.max(most, Math.hypot(d[0]!, d[1]!, d[2]!));
        expect(most).toBeLessThan(0.009);
        // The back of the head has no mark near it.
        let back = 0;
        for (const [v, d] of delta) if (rest[v * 3 + 2]! < -0.03) back = Math.max(back, Math.hypot(d[0]!, d[1]!, d[2]!));
        expect(back).toBeLessThan(0.0015);
        // An eye is carried whole.
        const eye = data.base().groups.get('helper-l-eye')!;
        const first = delta.get(eye[0]!);
        if (first) for (const v of eye) expect(delta.get(v)).toEqual(first);
    }, 60000);

    it('says what it cannot work with', () => {
        const rest = shapePositions(data, who);
        expect(() => refineFace(data, rest, [], { region: [1] })).toThrow(/at least one picture/);
        expect(() => refineFace(data, rest, [{ landmarks: shoot(rest, 0) }], { region: [] })).toThrow(/names no vertex/);
        expect(() => refineFace(data, rest, [{ landmarks: shoot(rest, 0) }], { region: [1], stiffness: 0 })).toThrow(/stiffness 0 must be positive/);
    });
});
