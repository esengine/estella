// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A face's shadow picture, over a head that is half a cylinder facing +Z: what is lit how far round follows from its angle. */
import { describe, expect, it } from 'vitest';
import { faceShadowMap } from '../src/people/faceShadow';
import type { BaseMesh } from '../src/people/makehumanData';

function halfCylinder(columns: number, rows: number): { base: BaseMesh; face: number[] } {
    const positions: number[] = [], uvs: number[] = [];
    for (let j = 0; j <= rows; j++) {
        for (let i = 0; i <= columns; i++) {
            const angle = (i / columns - 0.5) * Math.PI;
            positions.push(0.1 * Math.sin(angle), 1.5 + 0.1 * (j / rows), 0.1 * Math.cos(angle));
            uvs.push(i / columns, j / rows);
        }
    }
    const faces: BaseMesh['faces'] = [];
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < columns; i++) {
            const a = j * (columns + 1) + i, v = [a, a + 1, a + columns + 2, a + columns + 1];
            faces.push({ v, uv: [...v], group: 'body' });
        }
    }
    return { base: { positions: Float32Array.from(positions), uvs: Float32Array.from(uvs), faces, groups: new Map() }, face: positions.map((_, i) => i).slice(0, positions.length / 3) };
}

describe('a face shadow picture', () => {
    const { base, face } = halfCylinder(24, 6);
    const made = faceShadowMap(base, base.positions, face, 128);
    const at = (u: number): number[] => [...made.rgba.slice((64 * 128 + Math.round(u * 127)) * 4, (64 * 128 + Math.round(u * 127)) * 4 + 3)];

    it('holds the +X side lit further round for a lamp on that side than for one on the other', () => {
        const [plus, minus] = at(0.75);
        expect(plus!).toBeGreaterThan(minus! + 60);
        const [otherPlus, otherMinus] = at(0.25);
        expect(otherMinus!).toBeGreaterThan(otherPlus! + 60);
    });

    it('is the same either side at the front, and says where the face is', () => {
        const [plus, minus, here] = at(0.5);
        expect(Math.abs(plus! - minus!)).toBeLessThan(16);
        expect(here).toBe(255);
    });
});
