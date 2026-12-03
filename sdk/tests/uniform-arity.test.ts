// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    uniform-arity.test.ts
 * @brief   packUniformFloats — shared classifier used by both the
 *          material-registration serializer and the per-draw uniform
 *          binder. Previously each site had its own parallel branches.
 */
import { describe, expect, it } from 'vitest';
import { packUniformFloats } from '../src/render/material';

describe('packUniformFloats', () => {
    it('classifies a plain number as arity 1', () => {
        const out = packUniformFloats(3.14);
        expect(out).toEqual([1, 3.14, 0, 0, 0]);
    });

    it('classifies Vec2 as arity 2', () => {
        const out = packUniformFloats({ x: 1, y: 2 });
        expect(out).toEqual([2, 1, 2, 0, 0]);
    });

    it('classifies Vec3 as arity 3', () => {
        const out = packUniformFloats({ x: 1, y: 2, z: 3 });
        expect(out).toEqual([3, 1, 2, 3, 0]);
    });

    it('classifies Vec4 as arity 4', () => {
        const out = packUniformFloats({ x: 1, y: 2, z: 3, w: 4 });
        expect(out).toEqual([4, 1, 2, 3, 4]);
    });

    it('treats w presence as precedence (w > z > y detection order)', () => {
        // Safety: an object with { x, y, z, w } matches the w-branch first so
        // we never mis-classify a Vec4 as Vec3.
        const out = packUniformFloats({ x: 1, y: 2, z: 3, w: 4 });
        expect(out[0]).toBe(4);
    });

    it('packs number[] up to length 4, zero-pads remaining slots', () => {
        expect(packUniformFloats([5])).toEqual([1, 5, 0, 0, 0]);
        expect(packUniformFloats([5, 6])).toEqual([2, 5, 6, 0, 0]);
        expect(packUniformFloats([5, 6, 7])).toEqual([3, 5, 6, 7, 0]);
        expect(packUniformFloats([5, 6, 7, 8])).toEqual([4, 5, 6, 7, 8]);
    });

    it('truncates number[] longer than 4 at arity 4', () => {
        const out = packUniformFloats([5, 6, 7, 8, 9, 10]);
        expect(out).toEqual([4, 5, 6, 7, 8]);
    });

    it('handles an empty number[] as arity 1 (degenerate but safe)', () => {
        const out = packUniformFloats([]);
        expect(out).toEqual([1, 0, 0, 0, 0]);
    });
});
