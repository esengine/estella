// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A person's upper lashes grown longer, curled and flared, their roots left on the lid. */
import { describe, expect, it } from 'vitest';
import { findMakeHumanData } from '../src/people/makehumanData';
import { person } from '../src/modeling/person';
import { lashPicture } from '../src/people/lashPicture';
import type { PolyMesh, Vec3 } from '../src/modeling/polyMesh';

// The template is MakeHuman's, which is not in the repository: these run where MakeHuman or MPFB is installed.
describe.skipIf(!findMakeHumanData())('a person\'s lashes', () => {
    const who = { gender: 0, age: 24, asian: 1 };
    const tagged = (m: PolyMesh, tag: string): Vec3[] => [...new Set(m.faces.filter((f) => f.tag === tag).flatMap((f) => f.v))].map((v) => m.positions[v]!);
    const left = (points: Vec3[]): Vec3[] => points.filter((q) => q[0] > 0);
    /** How far the left lashes reach from where they are nearest the eye's middle, and that nearest distance. */
    const reach = (m: PolyMesh): { root: number; tip: number; top: number; outer: number } => {
        const eye = left(tagged(m, 'eye')), lashes = left(tagged(m, 'lashes'));
        const c = [0, 1, 2].map((k) => eye.reduce((s, q) => s + q[k]!, 0) / eye.length);
        const d = lashes.map((q) => Math.hypot(q[0] - c[0]!, q[1] - c[1]!, q[2] - c[2]!));
        const outerHalf = lashes.filter((q) => q[0] > c[0]!).map((q) => Math.hypot(q[0] - c[0]!, q[1] - c[1]!, q[2] - c[2]!));
        return { root: Math.min(...d), tip: Math.max(...d), top: Math.max(...lashes.map((q) => q[1])), outer: Math.max(...outerHalf) };
    };
    const made = (lashes?: { length?: number; lift?: number; flare?: number }): PolyMesh => person({ positions: [], faces: [] }, { ...who, ...(lashes ? { lashes } : {}) });

    it('grows them from the lid: the roots stay, the tips go out by the length asked', () => {
        const plain = reach(made()), long = reach(made({ length: 1.6 }));
        expect(long.root).toBeCloseTo(plain.root, 6);
        expect((long.tip - long.root) / (plain.tip - plain.root)).toBeCloseTo(1.6, 1);
        expect(made({ length: 1 }).positions).toEqual(made().positions);
    });

    it('curls the tips up by lift, and makes the outer ones longer by flare', () => {
        const plain = reach(made());
        expect(reach(made({ lift: 1 })).top - plain.top).toBeGreaterThan(0.0008);
        const flared = reach(made({ flare: 0.6 }));
        expect(flared.outer - plain.outer).toBeGreaterThan(0.25 * (plain.tip - plain.root));
        expect(flared.root).toBeCloseTo(plain.root, 6);
    });

    it('says what is wrong with a length or a flare', () => {
        expect(() => made({ length: 0 })).toThrow(/lashes.length 0 must be above 0/);
        expect(() => made({ flare: 2 })).toThrow(/lashes.flare 2 must be 0..1/);
    });
});

describe('the picture lashes are cut from', () => {
    /** How many separate hairs cross a row: runs of alpha above half. */
    const hairsAcross = (pic: ReturnType<typeof lashPicture>, row: number): number => {
        let runs = 0, inside = false;
        for (let x = 0; x < pic.width; x++) {
            const on = pic.rgba[(row * pic.width + x) * 4 + 3]! > 127;
            if (on && !inside) runs++;
            inside = on;
        }
        return runs;
    };

    it('draws a solid line of roots, then as many hairs as asked with clear ground between them, thinning to the tips', () => {
        const pic = lashPicture(60);
        expect(hairsAcross(pic, 14)).toBeGreaterThan(40);
        expect(hairsAcross(pic, 14)).toBeLessThanOrEqual(60);
        expect(hairsAcross(lashPicture(120), 14)).toBeGreaterThan(hairsAcross(pic, 14));
        // Along the lid the roots are one solid line.
        expect(hairsAcross(pic, 2)).toBe(1);
        const covered = (row: number): number => { let n = 0; for (let x = 0; x < pic.width; x++) n += pic.rgba[(row * pic.width + x) * 4 + 3]!; return n; };
        expect(covered(14)).toBeLessThan(pic.width * 255 * 0.8);
        expect(covered(pic.height - 4)).toBeLessThan(covered(14) * 0.25);
    });

    it('says what is wrong with a density', () => {
        expect(() => lashPicture(3)).toThrow(/lashes.density 3 must be a whole number of lashes, 10..400/);
    });
});
