// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A person's skin taken from the pictures their face was fitted to: what each camera saw, where it saw it. */
import { describe, expect, it } from 'vitest';
import { MakeHumanData, findMakeHumanData } from '../src/people/makehumanData';
import { shapePositions } from '../src/people/personShape';
import { FACE_LANDMARKS, type FaceCamera } from '../src/people/faceFit';
import { FACE_MESH_MAP } from '../src/people/faceMeshMap';
import { projectSkin, type SkinPicture } from '../src/people/faceProject';
import { personHeadVertices } from '../src/modeling/person';

// The template is MakeHuman's, which is not in the repository: these run where MakeHuman or MPFB is installed.
const folder = findMakeHumanData();
describe.skipIf(!folder)('skin from pictures', () => {
    const data = folder ? new MakeHumanData(folder) : null!;
    const base = folder ? data.base() : null!;
    const rest = folder ? shapePositions(data, { gender: 0, age: 25 }) : null!;
    const SIZE = 512, W = 400, H = 500;
    const grey = (value: number): { size: number; rgba: Uint8Array } => ({ size: SIZE, rgba: new Uint8Array(SIZE * SIZE * 4).fill(value) });
    /** A camera square on the face or turned, the nose's bridge at the middle of the picture, a metre 1500 pixels. */
    const camera = (yaw: number): FaceCamera => {
        const a = yaw * Math.PI / 180, v = FACE_LANDMARKS.nasion! * 3;
        return { scale: 1500, yaw, pitch: 0, roll: 0, error: 0, offset: [W / 2 - 1500 * (Math.cos(a) * rest[v]! + Math.sin(a) * rest[v + 2]!), H / 2 + 1500 * rest[v + 1]!] };
    };
    /** A picture whose left half is one colour and right half another. */
    const halves = (yaw: number, left: number[], right: number[], more: Partial<SkinPicture> = {}): SkinPicture => {
        const rgba = new Uint8Array(W * H * 4);
        for (let i = 0; i < W * H; i++) rgba.set([...(i % W < W / 2 ? left : right), 255], i * 4);
        return { rgba, width: W, height: H, camera: camera(yaw), ...more };
    };
    /** The texel in the middle of a face of the skin that has the named point for a corner. */
    const texelOf = (name: string): number => {
        const face = base.faces.find((f) => f.group === 'body' && f.uv.length === f.v.length && f.v.includes(FACE_LANDMARKS[name]!))!;
        let u = 0, v = 0;
        for (const c of face.uv) { u += base.uvs[c * 2]! / face.uv.length; v += base.uvs[c * 2 + 1]! / face.uv.length; }
        return Math.floor((1 - v) * SIZE) * SIZE + Math.floor(u * SIZE);
    };
    const colour = (made: { rgba: Uint8Array }, texel: number): number[] => [...made.rgba.slice(texel * 4, texel * 4 + 3)];
    const region = folder ? personHeadVertices(data) : [];
    // The back of the head: the skin vertex furthest behind.
    const behind = (): number => {
        let best = -1;
        for (const face of base.faces) if (face.group === 'body' && face.uv.length === face.v.length && face.v.every((v) => region.includes(v))) for (const v of face.v) if (best < 0 || rest[v * 3 + 2]! < rest[best * 3 + 2]!) best = v;
        const face = base.faces.find((f) => f.group === 'body' && f.uv.length === f.v.length && f.v.includes(best))!;
        let u = 0, v = 0;
        for (const c of face.uv) { u += base.uvs[c * 2]! / face.uv.length; v += base.uvs[c * 2 + 1]! / face.uv.length; }
        return Math.floor((1 - v) * SIZE) * SIZE + Math.floor(u * SIZE);
    };

    it('paints each side of the brow with what the picture has over it, and leaves what no picture saw', () => {
        const made = projectSkin(base, rest, grey(100), [halves(0, [200, 40, 40], [40, 40, 200])], { region, mirror: 0, flatten: 0, matchTone: false });
        // The person's own left is at the picture's right.
        expect(colour(made, texelOf('browMidL'))).toEqual([40, 40, 200]);
        expect(colour(made, texelOf('browMidR'))).toEqual([200, 40, 40]);
        expect(made.coverage[texelOf('browMidL')]).toBe(255);
        expect(made.coverage[behind()]).toBe(0);
        expect(colour(made, behind())).toEqual([100, 100, 100]);
        expect(made.tone).toEqual([1, 1, 1]);
    });

    it('gives the side a picture did not see what it saw of the other, when asked', () => {
        const picture = halves(-60, [180, 150, 140], [180, 150, 140]);
        // Turned to its own right, the person's left cheek faces the camera and the right one faces away.
        const alone = projectSkin(base, rest, grey(100), [picture], { region, mirror: 0, flatten: 0, matchTone: false });
        const far = alone.coverage[texelOf('cheekL')]! < alone.coverage[texelOf('cheekR')]! ? 'cheekL' : 'cheekR';
        expect(alone.coverage[texelOf(far)]).toBeLessThan(40);
        const both = projectSkin(base, rest, grey(100), [picture], { region, flatten: 0, matchTone: false });
        expect(both.coverage[texelOf(far)]).toBeGreaterThan(200);
        for (const value of colour(both, texelOf(far)).map((c, k) => Math.abs(c - [180, 150, 140][k]!))) expect(value).toBeLessThanOrEqual(12);
    });

    it('takes a picture’s own light back out when asked: one side lit and one in shade come nearer each other', () => {
        const picture = halves(0, [120, 90, 80], [220, 165, 147]);
        const gap = (flatten: number): number => {
            const made = projectSkin(base, rest, grey(100), [picture], { region, mirror: 0, flatten, matchTone: false });
            return Math.abs(colour(made, texelOf('browMidL'))[0]! - colour(made, texelOf('browMidR'))[0]!);
        };
        expect(gap(0)).toBe(100);
        expect(gap(1)).toBeLessThan(gap(0) * 0.7);
    });

    it('brings the rest of the body to the tone of the face it saw', () => {
        const made = projectSkin(base, rest, grey(100), [halves(0, [200, 150, 120], [200, 150, 120])], { region });
        expect(made.tone[0]).toBeCloseTo(2, 1);
        expect(made.tone[1]).toBeCloseTo(1.5, 1);
        expect(made.tone[2]).toBeCloseTo(1.2, 1);
        expect(colour(made, behind())).toEqual([200, 150, 120]);
        // A texel that belongs to no skin at all keeps its place in the picture and takes the tone too.
        expect(made.rgba[3]).toBe(100);
    });

    it('takes only what is inside the face a detected mesh outlines', () => {
        const c = camera(0);
        const mesh = FACE_MESH_MAP.map((place): [number, number] => {
            let x = 0, y = 0;
            for (let k = 0; k < 3; k++) { x += rest[place[k]! * 3]! * place[3 + k]!; y += rest[place[k]! * 3 + 1]! * place[3 + k]!; }
            return [c.scale * x + c.offset[0], -c.scale * y + c.offset[1]];
        });
        const made = projectSkin(base, rest, grey(100), [halves(0, [200, 40, 40], [200, 40, 40], { mesh })], { region, mirror: 0, flatten: 0, matchTone: false });
        expect(made.coverage[texelOf('nasion')]).toBe(255);
        // The neck under the chin is in the picture, and is not the face.
        const neck = projectSkin(base, rest, grey(100), [halves(0, [200, 40, 40], [200, 40, 40])], { region, mirror: 0, flatten: 0, matchTone: false });
        let withMesh = 0, without = 0;
        for (let i = 0; i < SIZE * SIZE; i++) { if (made.coverage[i]! > 127) withMesh++; if (neck.coverage[i]! > 127) without++; }
        expect(withMesh).toBeGreaterThan(1000);
        expect(withMesh).toBeLessThan(without * 0.9);
    });

    it('says what it cannot work with', () => {
        const picture = halves(0, [1, 2, 3], [1, 2, 3]);
        expect(() => projectSkin(base, rest, { size: 8, rgba: new Uint8Array(5) }, [picture], { region })).toThrow(/8 a side and has 5 bytes, not 256/);
        expect(() => projectSkin(base, rest, grey(0), [], { region })).toThrow(/at least one picture/);
        expect(() => projectSkin(base, rest, grey(0), [picture], { region: [] })).toThrow(/names no vertex/);
        expect(() => projectSkin(base, rest, grey(0), [{ ...picture, width: 7 }], { region })).toThrow(/picture 0 is 7x500/);
        expect(() => projectSkin(base, rest, grey(0), [{ ...picture, mesh: [[0, 0]] }], { region })).toThrow(/has point \d+, and this has 1 points/);
    });
});
