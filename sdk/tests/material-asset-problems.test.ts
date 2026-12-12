// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { assetPropertyProblems } from '../src/render/materialProblems';
import { readMaterialProperty } from '../src/render/materialProperty';

describe('the properties of a material asset that nothing reads', () => {
    it('accepts what a material is written with', () => {
        expect(assetPropertyProblems({
            u_roughness: 0.4,
            u_tiling: { x: 12, y: 12 },
            u_tint: { r: 1, g: 0.5, b: 0.2 },
            u_range: { x: 1, y: 2, z: 3 },
            mainTex: 'textures/wall.png',
        })).toEqual([]);
    });

    it('accepts a list of two to four numbers, which is what an author writes first', () => {
        // A sky planet's centre written [x, y, z] was dropped, and the planet was shaded as if it stood at the world's origin.
        expect(assetPropertyProblems({ u_tiling: [12, 12], u_centre: [-100000, 100000, -150000], u_tint: [1, 0.5, 0.2, 1] })).toEqual([]);
    });

    it('names a list that is not two to four numbers, and says what to write instead', () => {
        const [short, long, words] = assetPropertyProblems({ a: [1], b: [1, 2, 3, 4, 5], c: [1, 'two'] });
        expect(short).toMatch(/^a is a list that is not two to four numbers/);
        expect(short).toContain('[x, y, z]');
        expect(long).toContain('"r"');
        expect(words).toMatch(/^c is a list/);
    });

    it('reads a list as the vector or the colour its parameter is', () => {
        expect(readMaterialProperty([1, 2])).toEqual({ x: 1, y: 2 });
        expect(readMaterialProperty([1, 2, 3])).toEqual({ x: 1, y: 2, z: 3 });
        expect(readMaterialProperty([1, 0.5, 0.2], 'color')).toEqual({ x: 1, y: 0.5, z: 0.2, w: 1 });
        expect(readMaterialProperty([1, 0.5, 0.2, 0.4])).toEqual({ x: 1, y: 0.5, z: 0.2, w: 0.4 });
        expect(readMaterialProperty([1, Number.NaN])).toBeUndefined();
    });

    it('names an object of no known shape, a boolean and a null', () => {
        const problems = assetPropertyProblems({ a: { foo: 1 }, b: true, c: null });
        expect(problems).toHaveLength(3);
        expect(problems[0]).toMatch(/^a is an object with none of the keys/);
        expect(problems[1]).toMatch(/^b is boolean/);
        expect(problems[2]).toMatch(/^c is null/);
    });
});
