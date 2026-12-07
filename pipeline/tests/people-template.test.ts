// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A person from the MakeHuman template: the data is read as it is written, the macro mix is MakeHuman's, and a face is found again from points marked on pictures of it. */
import { describe, expect, it } from 'vitest';
import { MakeHumanData, findMakeHumanData, parseBaseObj, parseModifiers, parseRig, parseTarget } from '../src/people/makehumanData';
import { ageSlider, detailTargets, macroTargets, personJoints, personMesh, personSkin, shapePositions } from '../src/people/personShape';
import { FACE_LANDMARKS, MEDIAPIPE_FACE_LANDMARKS, PROFILE_LANDMARKS, fitFace, landmarksFromFaceMesh, solveFace, type FaceSlider } from '../src/people/faceFit';

describe('MakeHuman data', () => {
    it('reads the base mesh in metres, with each face in its group', () => {
        const mesh = parseBaseObj(['# a comment', 'v 0 0 0', 'v 10 0 0', 'v 10 20 0', 'v 0 20 0', 'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'g body', 'f 1/1 2/2 3/3 4/4', 'g joint-ground', 'f 1 2 3'].join('\n'));
        expect([...mesh.positions.slice(3, 9)]).toEqual([1, 0, 0, 1, 2, 0]);
        expect(mesh.faces.map((f) => [f.group, f.v, f.uv])).toEqual([['body', [0, 1, 2, 3], [0, 1, 2, 3]], ['joint-ground', [0, 1, 2], []]]);
        expect(mesh.groups.get('joint-ground')).toEqual([0, 1, 2]);
    });

    it('refuses a face that names a vertex the file does not have', () => {
        expect(() => parseBaseObj('v 0 0 0\ng body\nf 1 2 3')).toThrow(/names a vertex/);
    });

    it('reads a target as offsets in metres, past its comments', () => {
        const target = parseTarget('# This asset was released as CC0\n106 0 -.008 0\n119 0 -.022 .014\n');
        expect([...target.indices]).toEqual([106, 119]);
        expect(target.deltas[1]).toBeCloseTo(-0.0008, 7);
        expect(target.deltas[5]).toBeCloseTo(0.0014, 7);
    });

    it('names a slider for its pair, so three that share a start stay three', () => {
        const pair = (negative: string, positive: string, name: string): unknown => ({ name, targets: [negative, positive], opposites: { 'negative-unsided': negative, 'positive-unsided': positive, 'negative-left': '', 'positive-left': '', 'negative-right': '', 'positive-right': '' } });
        const sliders = parseModifiers({
            nose: { categories: [pair('nose-trans-in', 'nose-trans-out', 'nose-trans-in-out'), pair('nose-trans-down', 'nose-trans-up', 'nose-trans-down-up')] as never },
            eyes: { categories: [{ name: 'eye-scale-decr-incr', targets: [], opposites: { 'negative-left': 'l-eye-scale-decr', 'positive-left': 'l-eye-scale-incr', 'negative-right': 'r-eye-scale-decr', 'positive-right': 'r-eye-scale-incr', 'negative-unsided': '', 'positive-unsided': '' } }] },
            head: { categories: [{ name: 'head-shapes', targets: ['head-oval'] }] },
        });
        expect(sliders.map((s) => s.name)).toEqual(['nose/nose-trans-in-out', 'nose/nose-trans-down-up', 'eyes/l-eye-scale-decr-incr', 'eyes/r-eye-scale-decr-incr', 'head/head-oval']);
        expect(sliders[2]).toMatchObject({ side: 'left', negative: 'eyes/l-eye-scale-decr', positive: 'eyes/l-eye-scale-incr' });
        expect(sliders[4]!.negative).toBeUndefined();
        // A name with no side moves both, and a slider with one end has nothing below 0.
        expect(detailTargets(sliders, { 'eyes/eye-scale-decr-incr': -0.5 })).toEqual([['eyes/l-eye-scale-decr', 0.5], ['eyes/r-eye-scale-decr', 0.5]]);
        expect(() => detailTargets(sliders, { 'head/head-oval': -0.2 })).toThrow(/nothing below 0/);
        expect(() => detailTargets(sliders, { 'nose/nose-trans': 0.2 })).toThrow(/no slider is named/);
    });

    it('orders a rig parents first', () => {
        const end = { strategy: 'CUBE', cube_name: 'joint-a' };
        const bones = parseRig({ hand: { parent: 'arm', head: end, tail: end }, arm: { parent: 'Root', head: end, tail: end }, Root: { parent: '', head: end, tail: { strategy: 'MEAN', vertex_indices: [1, 2] } } });
        expect(bones.map((b) => b.name)).toEqual(['Root', 'arm', 'hand']);
        expect(bones[0]!.tail).toEqual({ vertices: [1, 2] });
    });
});

describe('the macro mix', () => {
    const sum = (targets: [string, number][], prefix: string): number => targets.filter(([n]) => n.startsWith(prefix)).reduce((s, [, w]) => s + w, 0);

    it('is one whole person however the sliders stand', () => {
        for (const shape of [{}, { gender: 0.3, age: 9, muscle: 0.8, weight: 0.1 }, { gender: 1, age: 70, origin: { asian: 2, african: 1 } }]) {
            const targets = macroTargets(shape);
            expect(sum(targets, 'macrodetails/universal-')).toBeCloseTo(1, 6);
            expect(sum(targets, 'macrodetails/african-') + sum(targets, 'macrodetails/asian-') + sum(targets, 'macrodetails/caucasian-')).toBeCloseTo(1, 6);
        }
    });

    it('is one target at a corner, and no height or proportion in the middle', () => {
        expect(macroTargets({ gender: 0, age: 25, origin: { asian: 1 } }).filter(([n]) => !n.startsWith('breast/'))).toEqual([['macrodetails/asian-female-young', 1], ['macrodetails/universal-female-young-averagemuscle-averageweight', 1]]);
        expect(macroTargets({ gender: 1, age: 25, height: 1, origin: { asian: 1 } }).map(([n]) => n)).toContain('macrodetails/height/male-young-averagemuscle-averageweight-maxheight');
    });

    it('reads an age in years', () => {
        expect(ageSlider(1)).toBe(0);
        expect(ageSlider(25)).toBe(0.5);
        expect(ageSlider(90)).toBe(1);
        expect(() => ageSlider(120)).toThrow(/1\.\.90/);
    });
});

/** Points seen by a camera far away: x right, y down. */
function shoot(points: ArrayLike<number>, names: readonly string[], yawDegrees: number, scale: number): Record<string, [number, number]> {
    const yaw = yawDegrees * Math.PI / 180;
    const out: Record<string, [number, number]> = {};
    names.forEach((name, i) => {
        const x = points[i * 3]!, y = points[i * 3 + 1]!, z = points[i * 3 + 2]!;
        out[name] = [300 + scale * (Math.cos(yaw) * x + Math.sin(yaw) * z), 200 - scale * y];
    });
    return out;
}

describe('fitting a face', () => {
    // A made-up face: a ring of points and a nose, a slider that widens it and one that pushes the nose out.
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'nose'];
    const rest = Float64Array.from([-0.05, 0.02, 0, 0.05, 0.02, 0, -0.03, -0.04, 0.01, 0.03, -0.04, 0.01, 0, 0.06, 0.005, 0, -0.07, 0.01, 0.02, 0, 0.015, 0, 0, 0.03]);
    const wide = Float64Array.from(rest, (v, i) => (i % 3 === 0 ? v * 0.2 : 0));
    const narrow = Float64Array.from(wide, (v) => -v * 0.5);
    const out = new Float64Array(rest.length); out[names.length * 3 - 1] = 0.02;
    const sliders: FaceSlider[] = [{ positive: wide, negative: narrow }, { positive: out, negative: null }];
    const shaped = (width: number, nose: number): Float64Array => Float64Array.from(rest, (v, i) => v + (width > 0 ? wide[i]! * width : narrow[i]! * -width) + out[i]! * nose);

    it('finds the width from the front, and cannot see the nose', () => {
        const fit = solveFace(names, rest, sliders, [{ landmarks: shoot(shaped(-0.6, 0.8), names, 0, 2000), yaw: 0 }], { regularize: 1e-7 });
        expect(fit.values[0]).toBeCloseTo(-0.6, 2);
        expect(Math.abs(fit.values[1]!)).toBeLessThan(0.05);
        expect(fit.cameras[0]!.scale).toBeCloseTo(2000, -1);
    });

    it('finds the nose once there is a picture from the side', () => {
        const face = shaped(0.5, 0.8);
        const fit = solveFace(names, rest, sliders, [{ landmarks: shoot(face, names, 0, 2000), yaw: 0 }, { landmarks: shoot(face, names, 80, 1500) }], { regularize: 1e-7 });
        expect(fit.values[0]).toBeCloseTo(0.5, 2);
        expect(fit.values[1]).toBeCloseTo(0.8, 1);
        // The second camera was not told where it stood.
        expect(fit.cameras[1]!.yaw).toBeCloseTo(80, 0);
        expect(fit.cameras[1]!.error).toBeLessThan(0.01);
    });

    it('says which point it does not know, and that a picture marks too few', () => {
        expect(() => solveFace(names, rest, sliders, [{ landmarks: { ...shoot(rest, names, 0, 1000), ear: [1, 2] } }])).toThrow(/"ear", which is not a point/);
        expect(() => solveFace(names, rest, sliders, [{ landmarks: { a: [1, 2], b: [3, 4] } }])).toThrow(/at least 6/);
    });

    it('names every point for a detector, and keeps the near side of a profile', () => {
        expect(Object.keys(MEDIAPIPE_FACE_LANDMARKS).sort()).toEqual(Object.keys(FACE_LANDMARKS).sort());
        const mesh = Array.from({ length: 478 }, (_, i) => ({ x: i / 512, y: 0.5 }));
        expect(landmarksFromFaceMesh(mesh, 512, 100).noseTip).toEqual([4, 50]);
        const right = Object.keys(landmarksFromFaceMesh(mesh, 512, 100, 'right'));
        expect(right.some((n) => n.endsWith('L'))).toBe(false);
        expect(right).toEqual(expect.arrayContaining([...PROFILE_LANDMARKS, 'eyeOuterR']));
    });
});

// The data itself is not in the repository: these run where MakeHuman or MPFB is installed.
const folder = findMakeHumanData();
describe.skipIf(!folder)('the hm08 template', () => {
    const data = folder ? new MakeHumanData(folder) : null!;

    it('is a person of a person\'s height, standing on the ground, with bones and weights that reach all of the skin', () => {
        const base = data.base();
        const positions = shapePositions(data, { gender: 0, age: 25, origin: { caucasian: 1 } });
        const mesh = personMesh(base, positions);
        let low = Infinity, high = -Infinity;
        for (let i = 1; i < mesh.positions.length; i += 3) { low = Math.min(low, mesh.positions[i]!); high = Math.max(high, mesh.positions[i]!); }
        expect(Math.abs(low)).toBeLessThan(0.01);
        expect(high).toBeGreaterThan(1.5);
        expect(high).toBeLessThan(1.8);
        expect(mesh.parts.map((p) => p.name)).toEqual(['skin', 'eye', 'teeth', 'tongue', 'lashes']);
        const rig = data.rig();
        const joints = personJoints(base, positions, rig.bones);
        const head = joints.find((j) => j.name === 'head')!;
        expect(head.tail[1]).toBeGreaterThan(head.head[1]);
        expect(head.head[1]).toBeGreaterThan(high * 0.8);
        const skin = personSkin(base.positions.length / 3, rig.bones, rig.weights);
        for (const v of base.groups.get('body')!) expect(skin.weights[v * 4]! + skin.weights[v * 4 + 1]! + skin.weights[v * 4 + 2]! + skin.weights[v * 4 + 3]!).toBeCloseTo(1, 4);
    });

    it('has each landmark where its name says, and each side\'s across from the other', () => {
        const p = data.base().positions;
        const at = (name: string): number[] => [...p.slice(FACE_LANDMARKS[name]! * 3, FACE_LANDMARKS[name]! * 3 + 3)];
        for (const name of PROFILE_LANDMARKS) expect(Math.abs(at(name)[0]!)).toBeLessThan(1e-4);
        for (const name of Object.keys(FACE_LANDMARKS).filter((n) => n.endsWith('L'))) {
            const left = at(name), right = at(`${name.slice(0, -1)}R`);
            expect(left[0]).toBeGreaterThan(0);
            expect(right[0]).toBeCloseTo(-left[0]!, 3);
            expect(right[1]).toBeCloseTo(left[1]!, 3);
        }
        const order = ['forehead', 'glabella', 'nasion', 'noseTip', 'subnasale', 'upperLipTop', 'lipsMid', 'lowerLipBottom', 'chinFront', 'chinBottom'].map((n) => at(n)[1]!);
        expect([...order].sort((a, b) => b - a)).toEqual(order);
        expect(at('noseTip')[2]).toBeGreaterThan(at('nasion')[2]!);
    });

    it('finds a face again from its points, and its depth only with the side', () => {
        const who = { gender: 0.2, age: 28, origin: { asian: 1 } };
        const truth = { 'nose/nose-scale-depth-decr-incr': 0.8, 'chin/chin-prominent-decr-incr': 0.7, 'mouth/mouth-scale-horiz-decr-incr': 0.8, 'chin/chin-width-decr-incr': -0.7, 'eyes/eye-trans-in-out': 0.5 };
        const rest = shapePositions(data, who);
        const face = shapePositions(data, { ...who, details: truth });
        const names = Object.keys(FACE_LANDMARKS);
        const points = (from: Float32Array): number[] => names.flatMap((n) => [...from.slice(FACE_LANDMARKS[n]! * 3, FACE_LANDMARKS[n]! * 3 + 3)]);
        const near = [...PROFILE_LANDMARKS, ...names.filter((n) => n.endsWith('R'))];
        const front = { landmarks: shoot(points(face), names, 0, 2600), yaw: 0 };
        const side = { landmarks: Object.fromEntries(Object.entries(shoot(points(face), names, 88, 2600)).filter(([n]) => near.includes(n))), yaw: 90 };
        // How far the nose stands out from between the eyes, against the face it should be.
        const noseError = (details: Record<string, number>): number => {
            const got = shapePositions(data, { ...who, details });
            const stand = (p: Float32Array): number => p[FACE_LANDMARKS.noseTip! * 3 + 2]! - p[FACE_LANDMARKS.nasion! * 3 + 2]!;
            return Math.abs(stand(got) - stand(face));
        };
        const alone = fitFace(data, rest, [front]);
        const both = fitFace(data, rest, [front, side]);
        expect(alone.cameras[0]!.error).toBeLessThan(0.02);
        expect(both.cameras[1]!.error).toBeLessThan(0.02);
        expect(noseError({})).toBeGreaterThan(0.0015);
        // Within a millimetre: a face kept even gives up the sliders that would carry the nose sideways, which had been taking up some of this.
        expect(noseError(both.details)).toBeLessThan(0.001);
        expect(noseError(both.details)).toBeLessThan(noseError(alone.details) * 0.5);
        // Both sides of the face come out the same, under a name that sets both.
        expect(Object.keys(both.details).some((n) => /\/[lr]-/.test(n))).toBe(false);
        expect(() => shapePositions(data, { ...who, details: both.details })).not.toThrow();
    });
});
