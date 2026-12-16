// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A face worked by hand: strokes move the template's own vertices, and the skin's picture puts brows, lips and a line on the lids where this face has them. */
import { describe, expect, it } from 'vitest';
import { MakeHumanData, findMakeHumanData, parseBaseObj } from '../src/people/makehumanData';
import { applyStrokes, shapePositions } from '../src/people/personShape';
import { paintSkin, poreNormals } from '../src/people/facePaint';
import { eyeMaps } from '../src/people/eyeMaps';
import { FACE_LANDMARKS } from '../src/people/faceFit';
import { personScalpFaces } from '../src/modeling/person';

describe('strokes', () => {
    // A strip of five quads along x, each side of the middle.
    const strip = (): { base: ReturnType<typeof parseBaseObj>; positions: Float32Array } => {
        const lines: string[] = [];
        for (let i = 0; i <= 10; i++) lines.push(`v ${i - 5} 0 0`, `v ${i - 5} 1 0`);
        lines.push('g body');
        for (let i = 0; i < 10; i++) lines.push(`f ${i * 2 + 1} ${i * 2 + 3} ${i * 2 + 4} ${i * 2 + 2}`);
        const base = parseBaseObj(lines.join('\n'));
        return { base, positions: Float32Array.from(base.positions) };
    };
    const x = (p: Float32Array, column: number): number => p[column * 2 * 3]!;
    const z = (p: Float32Array, column: number): number => p[column * 2 * 3 + 2]!;

    it('moves what is near and less of what is further, and nothing past its radius', () => {
        const { base, positions } = strip();
        applyStrokes(base, positions, [{ brush: 'move', at: [0.3, 0.05, 0], radius: 0.25, by: [0, 0, 0.1], mirror: false }]);
        expect(z(positions, 8)).toBeGreaterThan(0.06);
        expect(z(positions, 7)).toBeGreaterThan(0);
        expect(z(positions, 7)).toBeLessThan(z(positions, 8));
        expect(z(positions, 5)).toBe(0);
        expect(z(positions, 2)).toBe(0);
    });

    it('does the same on the other side unless told not to, each side moving away from the middle', () => {
        const { base, positions } = strip();
        applyStrokes(base, positions, [{ brush: 'move', at: [0.3, 0.05, 0], radius: 0.15, by: [0.02, 0, 0.1] }]);
        expect(z(positions, 2)).toBeCloseTo(z(positions, 8), 6);
        expect(x(positions, 8) - 0.3).toBeCloseTo(-(x(positions, 2) + 0.3), 6);
        expect(x(positions, 8)).toBeGreaterThan(0.3);
    });

    it('evens out a bump, and swells along the way the surface faces', () => {
        const { base, positions } = strip();
        positions[5 * 2 * 3 + 2] = 0.05; positions[5 * 2 * 3 + 5] = 0.05;
        applyStrokes(base, positions, [{ brush: 'smooth', at: [0, 0.05, 0], radius: 0.4, passes: 4 }]);
        expect(z(positions, 5)).toBeLessThan(0.03);
        expect(z(positions, 5)).toBeGreaterThan(0);
        const flat = strip();
        applyStrokes(flat.base, flat.positions, [{ brush: 'inflate', at: [0.2, 0.05, 0], radius: 0.2, amount: 0.01, mirror: false }]);
        expect(z(flat.positions, 7)).toBeGreaterThan(0.004);
        expect(x(flat.positions, 7)).toBeCloseTo(0.2, 6);
    });

    it('says which stroke is wrong', () => {
        const { base, positions } = strip();
        expect(() => applyStrokes(base, positions, [{ brush: 'move', at: [0, 0, 0], radius: 0.1 }])).toThrow(/strokes\[0\] \(move\): a move needs `by`/);
        expect(() => applyStrokes(base, positions, [{ brush: 'inflate', at: [0, 9, 0], radius: 0.1, amount: 0.01 }])).toThrow(/no part of the body is within/);
        expect(() => applyStrokes(base, positions, [{ brush: 'smooth', at: [0, 0, 0], radius: 0 }])).toThrow(/radius 0 must be positive/);
    });
});

describe('the pictures a face is shaded with', () => {
    it('gives an eye a dome over its iris: white at the middle, nothing past its rim, leaning out toward the rim', () => {
        const maps = eyeMaps(128, 0.2);
        const depth = (x: number, y: number): number => maps.depth[(y * 128 + x) * 4]!;
        const normal = (x: number, y: number): number[] => [...maps.normal.slice((y * 128 + x) * 4, (y * 128 + x) * 4 + 3)];
        expect(depth(64, 64)).toBe(255);
        expect(depth(4, 4)).toBe(0);
        expect(depth(64 + 40, 64)).toBe(0);
        // Flat at the middle and outside; right of the middle it leans right.
        expect(normal(64, 64)[2]).toBeGreaterThan(250);
        expect(normal(4, 4)).toEqual([128, 128, 255]);
        expect(normal(64 + 24, 64)[0]).toBeGreaterThan(150);
        expect(normal(64 - 24, 64)[0]).toBeLessThan(106);
        expect(() => eyeMaps(128, 0.6)).toThrow(/irisSize 0.6 must be/);
    });

    it('gives the skin pores that come round at the edges of the picture, and are bumps rather than a slope', () => {
        const size = 64, pores = poreNormals(size);
        let x = 0, y = 0, tilted = 0;
        for (let i = 0; i < size * size; i++) { x += pores[i * 4]! - 127.5; y += pores[i * 4 + 1]! - 127.5; if (Math.abs(pores[i * 4]! - 128) > 12) tilted++; }
        expect(Math.abs(x / (size * size))).toBeLessThan(2);
        expect(Math.abs(y / (size * size))).toBeLessThan(2);
        expect(tilted).toBeGreaterThan(size * size * 0.1);
        // The left edge carries on from the right: laid twice, no line shows between them.
        let jump = 0, within = 0;
        for (let r = 0; r < size; r++) { jump += Math.abs(pores[(r * size) * 4]! - pores[(r * size + size - 1) * 4]!); within += Math.abs(pores[(r * size + 20) * 4]! - pores[(r * size + 21) * 4]!); }
        expect(jump).toBeLessThan(within * 3 + size * 4);
    });
});

// The template is MakeHuman's, which is not in the repository: these run where MakeHuman or MPFB is installed.
const folder = findMakeHumanData();
describe.skipIf(!folder)('the skin\'s picture', () => {
    const data = folder ? new MakeHumanData(folder) : null!;
    const who = { gender: 0, age: 24, origin: { asian: 1 } };

    /** The picture's colour where the template maps a vertex. */
    const at = (tex: { size: number; rgba: Uint8Array }, vertex: number): number[] => {
        const base = data.base();
        const face = base.faces.find((f) => f.group === 'body' && f.v.includes(vertex) && f.uv.length === f.v.length)!;
        const uv = face.uv[face.v.indexOf(vertex)]!;
        const px = Math.min(tex.size - 1, Math.floor(base.uvs[uv * 2]! * tex.size)), py = Math.min(tex.size - 1, Math.floor((1 - base.uvs[uv * 2 + 1]!) * tex.size));
        return [...tex.rgba.slice((py * tex.size + px) * 4, (py * tex.size + px) * 4 + 3)];
    };

    it('reddens the lips and leaves the cheek the skin\'s tone, and a stroke on the face moves what is painted with it', () => {
        const positions = shapePositions(data, who);
        const tex = paintSkin(data.base(), positions, { size: 1024, skin: [0.8, 0.65, 0.58], variation: 0 });
        expect(tex.rgba.length).toBe(1024 * 1024 * 4);
        // Just inside the upper lip, and on the jaw well away from anything drawn.
        const lip = at(tex, FACE_LANDMARKS.lowerLipBottom!), jaw = at(tex, FACE_LANDMARKS.jawL!);
        expect(jaw).toEqual([204, 166, 148]);
        const bare = paintSkin(data.base(), positions, { size: 1024, skin: [0.8, 0.65, 0.58], variation: 0, lips: { strength: 0 }, blush: { strength: 0 }, brows: { strength: 0 }, liner: { strength: 0 }, shadow: { strength: 0 } });
        expect(at(bare, FACE_LANDMARKS.lowerLipBottom!)).toEqual([204, 166, 148]);
        // The middle of the lower lip, a third of the way up from its lower edge.
        const lower = positions[FACE_LANDMARKS.lowerLipBottom! * 3 + 1]!, mid = positions[FACE_LANDMARKS.lipsMid! * 3 + 1]!;
        let reddest = 1;
        for (const f of data.base().faces) {
            if (f.group !== 'body') continue;
            for (const v of f.v) {
                if (Math.abs(positions[v * 3]!) > 0.006 || positions[v * 3 + 2]! < positions[FACE_LANDMARKS.lipsMid! * 3 + 2]! - 0.004) continue;
                const y = positions[v * 3 + 1]!;
                if (y > lower + (mid - lower) * 0.25 && y < lower + (mid - lower) * 0.75) { const c = at(tex, v); reddest = Math.min(reddest, c[1]! / c[0]!); }
            }
        }
        expect(reddest).toBeLessThan(0.62);
        expect(lip[0]).toBeGreaterThan(0);
        // Beside the colour, how rough: the lips are wetter than the jaw, and none of it is metal.
        const rough = (vertex: number): number => at({ size: tex.size, rgba: tex.surface }, vertex)[1]!;
        expect(rough(FACE_LANDMARKS.lipsMid!)).toBeLessThan(rough(FACE_LANDMARKS.jawL!) - 40);
        expect(at({ size: tex.size, rgba: tex.surface }, FACE_LANDMARKS.jawL!)[2]).toBe(0);
    }, 60000);

    it('keeps the hollow of the mouth dark with nothing on the lips, so a corner that gapes does not show pale skin', () => {
        const positions = shapePositions(data, who);
        const tex = paintSkin(data.base(), positions, { size: 1024, skin: [0.8, 0.65, 0.58], variation: 0, lips: { strength: 0 } });
        const lip = FACE_LANDMARKS.lipsMid! * 3;
        const inside: number[] = [];
        for (const face of data.base().faces) {
            if (face.group !== 'body') continue;
            for (const v of face.v) if (Math.abs(positions[v * 3]!) > 0.022 && Math.abs(positions[v * 3]!) < 0.034 && Math.abs(positions[v * 3 + 1]! - positions[lip + 1]!) < 0.008 && positions[lip + 2]! - positions[v * 3 + 2]! > 0.016 && positions[lip + 2]! - positions[v * 3 + 2]! < 0.045) inside.push(v);
        }
        expect(inside.length).toBeGreaterThan(3);
        for (const v of inside) expect(at(tex, v)[0]).toBeLessThan(90);
        // The lip itself is left the skin's.
        expect(at(tex, FACE_LANDMARKS.lowerLipBottom!)[0]).toBeGreaterThan(180);
        // And so is the cheek beside the mouth, which is as far back as the hollow behind it.
        const cheek = [...new Set(data.base().faces.filter((f) => f.group === 'body').flatMap((f) => f.v))].filter((v) => Math.abs(positions[v * 3]!) > positions[FACE_LANDMARKS.mouthCornerL! * 3]! * 1.25 && Math.abs(positions[v * 3]!) < positions[FACE_LANDMARKS.mouthCornerL! * 3]! * 1.6 && Math.abs(positions[v * 3 + 1]! - positions[lip + 1]!) < 0.01 && positions[v * 3 + 2]! > positions[FACE_LANDMARKS.mouthCornerL! * 3 + 2]! - 0.012);
        expect(cheek.length).toBeGreaterThan(3);
        for (const v of cheek) expect(at(tex, v)[0]).toBeGreaterThan(180);
    });

    it('tones the scalp to a soft edge that crosses faces, not along their outline', () => {
        const positions = shapePositions(data, who);
        const scalpFaces = personScalpFaces(data);
        const off = { strength: 0 };
        const tex = paintSkin(data.base(), positions, { size: 1024, skin: [1, 0, 0], variation: 0, scalpFaces, scalp: { color: [0, 0, 1], strength: 1 }, brows: off, blush: off, shadow: off, liner: off, lips: off });
        const scalp = new Set(scalpFaces.flatMap((f) => data.base().faces[f]!.v));
        let hair = 0, between = 0;
        for (const v of scalp) { const blue = at(tex, v)[2]!; if (blue > 240) hair++; else if (blue > 25 && blue < 230) between++; }
        expect(hair).toBeGreaterThan(50);
        expect(between).toBeGreaterThan(10);
        // The brow is no part of it.
        expect(at(tex, FACE_LANDMARKS.browMidL!)).toEqual([255, 0, 0]);
    });

    it('smudges shadow under the eye only when asked, along the lower lid and not over the cheek', () => {
        const positions = shapePositions(data, who);
        const off = { strength: 0 };
        const plain = { size: 1024, skin: [0.8, 0.65, 0.58] as [number, number, number], variation: 0, lips: off, blush: off, brows: off, liner: off, shadow: off };
        const bare = paintSkin(data.base(), positions, plain);
        const under = paintSkin(data.base(), positions, { ...plain, under: { color: [0.2, 0.1, 0.1], strength: 1 } });
        expect(paintSkin(data.base(), positions, { ...plain, under: { strength: 0 } }).rgba).toEqual(bare.rgba);
        expect(at(under, FACE_LANDMARKS.lidLowerL!)[0]).toBeLessThan(at(bare, FACE_LANDMARKS.lidLowerL!)[0]! - 40);
        expect(at(under, FACE_LANDMARKS.cheekL!)).toEqual(at(bare, FACE_LANDMARKS.cheekL!));
        expect(at(under, FACE_LANDMARKS.lidUpperL!)).toEqual(at(bare, FACE_LANDMARKS.lidUpperL!));
    }, 60000);

    it('refuses a size that is not a picture\'s', () => {
        expect(() => paintSkin(data.base(), shapePositions(data, who), { size: 10 })).toThrow(/size 10 must be/);
    });
});
