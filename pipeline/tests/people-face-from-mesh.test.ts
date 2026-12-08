// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A face from detected meshes alone: the sliders, then the skin, with no point marked by hand. */
import { describe, expect, it } from 'vitest';
import { MakeHumanData, findMakeHumanData } from '../src/people/makehumanData';
import { shapePositions } from '../src/people/personShape';
import { FACE_LANDMARKS } from '../src/people/faceFit';
import { FACE_MESH_MAP } from '../src/people/faceMeshMap';
import { faceFromMesh, namedFromMesh, profileFromMesh } from '../src/people/faceFromMesh';
import { personFaceVertices, personHeadVertices } from '../src/modeling/person';

// The template is MakeHuman's, which is not in the repository: these run where MakeHuman or MPFB is installed.
const folder = findMakeHumanData();
describe.skipIf(!folder)('a face from detected meshes', () => {
    const data = folder ? new MakeHumanData(folder) : null!;
    const who = { gender: 0, age: 25, origin: { asian: 1 } };
    /** A detector's mesh as a camera far away sees it, turned by @p yaw degrees: each point where the map says it is on the skin. */
    const shootMesh = (from: Float32Array, yaw: number): [number, number][] => {
        const a = yaw * Math.PI / 180;
        return FACE_MESH_MAP.map((place) => {
            let x = 0, y = 0, z = 0;
            for (let k = 0; k < 3; k++) { const v = place[k]! * 3, w = place[3 + k]!; x += from[v]! * w; y += from[v + 1]! * w; z += from[v + 2]! * w; }
            return [400 + 3000 * (Math.cos(a) * x + Math.sin(a) * z), 5000 - 3000 * y];
        });
    };

    it('names the points of a mesh that are one place on a face, and not those that slide along an edge', () => {
        const mesh = shootMesh(shapePositions(data, who), 0);
        const named = namedFromMesh(mesh);
        expect(Object.keys(named)).toContain('noseTip');
        expect(Object.keys(named)).toContain('mouthCornerL');
        expect(Object.keys(named).some((n) => /^(jaw|cheek|brow)/.test(n))).toBe(false);
        for (const name of Object.keys(named)) expect(FACE_LANDMARKS[name]).toBeDefined();
        expect(() => namedFromMesh(mesh.slice(0, 100))).toThrow(/468 points or more, and this has 100/);
    });

    it('brings a face to two pictures of another, by sliders and then by the skin', () => {
        // A face with a longer chin, a wider mouth and a shorter nose, which sliders make.
        const wanted = shapePositions(data, { ...who, details: { 'chin/chin-height-decr-incr': 0.7, 'mouth/mouth-scale-horiz-decr-incr': 0.6, 'nose/nose-scale-vert-decr-incr': -0.6 } });
        const pictures = [{ mesh: shootMesh(wanted, 0), yaw: 0 }, { mesh: shootMesh(wanted, 40), yaw: 40 }];
        const options = { region: personHeadVertices(data), outline: personFaceVertices(data) };
        const out = faceFromMesh(data, who, pictures, options);
        // The sliders alone come near, and the skin nearer.
        const start = faceFromMesh(data, who, pictures, { ...options, rounds: 1, regularize: 1e3 });
        for (let i = 0; i < 2; i++) {
            expect(start.sliders[i]).toBeGreaterThan(0.5);
            expect(out.sliders[i]).toBeLessThan(start.sliders[i]! * 0.6);
            expect(out.refined[i]).toBeLessThan(start.sliders[i]! * 0.3);
        }
        expect(Object.keys(out.details).length).toBeGreaterThan(3);
        for (const value of Object.values(out.details)) expect(Math.abs(value)).toBeLessThanOrEqual(1);
        expect(Math.abs(out.cameras[1]!.yaw - 40)).toBeLessThan(6);
        // The whole mesh is where the pictures have it, seen from in front. How large the face is and how near the camera
        // stands cannot be told apart, so the two are laid over each other at the size that fits best first.
        const shaped = shapePositions(data, { ...who, details: out.details, offsets: out.offsets });
        const middle = (m: readonly (readonly [number, number])[]): [number, number] => [m.reduce((s, q) => s + q[0], 0) / m.length, m.reduce((s, q) => s + q[1], 0) / m.length];
        const apart = (from: Float32Array): number => {
            const [got, meant] = [shootMesh(from, 0), pictures[0]!.mesh];
            const [a, b] = [middle(got), middle(meant)];
            let dot = 0, own = 0;
            got.forEach((q, i) => { dot += (q[0] - a[0]) * (meant[i]![0] - b[0]) + (q[1] - a[1]) * (meant[i]![1] - b[1]); own += (q[0] - a[0]) ** 2 + (q[1] - a[1]) ** 2; });
            const size = dot / own;
            return Math.sqrt(got.reduce((s, q, i) => s + (((q[0] - a[0]) * size - meant[i]![0] + b[0]) ** 2 + ((q[1] - a[1]) * size - meant[i]![1] + b[1]) ** 2) / 9e6, 0) / got.length);
        };
        expect(apart(shaped)).toBeLessThan(apart(shapePositions(data, who)) * 0.25);
    }, 120000);

    it('takes a profile for the line down the middle of the face, at the turn it was given', () => {
        const wanted = shapePositions(data, { ...who, details: { 'nose/nose-scale-depth-decr-incr': 0.8, 'chin/chin-prominent-decr-incr': 0.6 } });
        const profile = shootMesh(wanted, -90);
        const named = profileFromMesh(profile);
        expect(Object.keys(named).sort()).toEqual(['chinBottom', 'chinFront', 'forehead', 'glabella', 'lipsMid', 'lowerLipBottom', 'nasion', 'noseTip', 'subnasale', 'upperLipTop']);
        const options = { region: personHeadVertices(data), outline: personFaceVertices(data) };
        const out = faceFromMesh(data, who, [{ mesh: shootMesh(wanted, 0), yaw: 0 }, { mesh: profile, yaw: -90, weight: 0.5 }], options);
        // Points all in one plane cannot say how far the head is turned: the turn stays the one given.
        expect(out.cameras[1]!.yaw).toBeCloseTo(-90, 6);
        // And the profile is what tells how far forward the nose stands, which the front view cannot.
        const alone = faceFromMesh(data, who, [{ mesh: shootMesh(wanted, 0), yaw: 0 }], options);
        const tip = FACE_LANDMARKS.noseTip! * 3 + 2;
        const depth = (found: typeof out): number => shapePositions(data, { ...who, details: found.details, offsets: found.offsets })[tip]!;
        expect(Math.abs(depth(out) - wanted[tip]!)).toBeLessThan(Math.abs(depth(alone) - wanted[tip]!) * 0.6);
    }, 240000);

    it('says what it cannot work with', () => {
        const options = { region: personHeadVertices(data) };
        expect(() => faceFromMesh(data, who, [], options)).toThrow(/at least one picture/);
        expect(() => faceFromMesh(data, who, [{ mesh: [[0, 0]] }], options)).toThrow(/468 points or more/);
        expect(() => faceFromMesh(data, who, [{ mesh: shootMesh(shapePositions(data, who), 0) }], { ...options, rounds: 0 })).toThrow(/rounds 0 must be 1 or more/);
    });
});
