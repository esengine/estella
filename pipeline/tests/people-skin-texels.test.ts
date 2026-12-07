// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** The texels of a skin's picture no face uses, filled from the ones beside them so no seam reads the page's colour. */
import { describe, expect, it } from 'vitest';
import { parseBaseObj } from '../src/people/makehumanData';
import { padTexels, usedTexels } from '../src/people/skinTexels';

describe('a skin picture\'s unused texels', () => {
    // One square of skin mapped onto the left half of the picture.
    const base = parseBaseObj(['v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0', 'vt 0 0', 'vt 0.5 0', 'vt 0.5 1', 'vt 0 1', 'g body', 'f 1/1 2/2 3/3 4/4'].join('\n'));

    it('knows which texels a face of the skin covers', () => {
        const used = usedTexels(base, 16);
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) expect(used[y * 16 + x]).toBe(x < 8 ? 1 : 0);
    });

    it('fills outward from the used texels as far as it is asked, and leaves the used ones alone', () => {
        const used = usedTexels(base, 16);
        const rgba = new Uint8Array(16 * 16 * 4).fill(255);
        for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) rgba.set([10 + y, 20, 30, 255], (y * 16 + x) * 4);
        padTexels(rgba, used, 16, 3);
        const at = (x: number, y: number): number[] => [...rgba.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 3)];
        expect(at(7, 5)).toEqual([15, 20, 30]);
        // Three texels out took the colour beside them, row by row.
        expect(at(8, 5)).toEqual([15, 20, 30]);
        expect(at(10, 5)[1]).toBe(20);
        expect(Math.abs(at(10, 5)[0]! - 15)).toBeLessThanOrEqual(1);
        // The fourth was not reached.
        expect(at(11, 5)).toEqual([255, 255, 255]);
        // By default it reaches a sixty-fourth of the side: one texel here.
        const again = new Uint8Array(16 * 16 * 4).fill(255);
        for (let i = 0; i < 16 * 16; i++) if (used[i]) again.set([1, 2, 3, 255], i * 4);
        padTexels(again, used, 16);
        expect([...again.slice((5 * 16 + 8) * 4, (5 * 16 + 8) * 4 + 3)]).toEqual([1, 2, 3]);
        expect(again[(5 * 16 + 9) * 4]).toBe(255);
    });
});
