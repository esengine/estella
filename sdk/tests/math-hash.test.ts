// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { fnv1a, mulberry32 } from '../src/math/hash';

describe('math/hash', () => {
    // Cooked assets and saved seeds were made with these bits.
    it('keeps the mulberry32 sequence', () => {
        const first = (seed: number): number[] => { const next = mulberry32(seed); return [next(), next()]; };
        expect(first(1)).toEqual([0.6270739405881613, 0.002735721180215478]);
        expect(first(-5)).toEqual([0.48384718922898173, 0.05296749505214393]);
        expect(first(123456789012)).toEqual([0.4485722673125565, 0.786885894369334]);
    });

    it('is the published FNV-1a', () => {
        expect(fnv1a('')).toBe(0x811c9dc5);
        expect(fnv1a('a')).toBe(0xe40c292c);
        expect(fnv1a('foobar')).toBe(0xbf9cf968);
    });
});
