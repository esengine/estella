// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Where a bake places each entity of a document: the frame's rule (a child is its parent's matrix times its own,
 *        a folder without a Transform passes its parent's on), and a flat scene exactly as before.
 */
import { describe, it, expect } from 'vitest';
import { bakePlacements } from '../src/lightmap';
import { composeTRS, multiplyAffine } from '../src/math/mat4';

const tf = (position: number[], rotation = [0, 0, 0, 1], scale = [1, 1, 1]) => ({ type: 'Transform', data: {
    position: { x: position[0], y: position[1], z: position[2] },
    rotation: { x: rotation[0], y: rotation[1], z: rotation[2], w: rotation[3] },
    scale: { x: scale[0], y: scale[1], z: scale[2] },
} });
const yaw90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2];

describe('a bake\'s placement of a document', () => {
    it('places a root by its own Transform, in float32, as a flat scene always was', () => {
        const placed = bakePlacements([{ id: 1, components: [tf([0.1, 2, 3], yaw90, [2, 2, 2])] }]).get(1)!;
        const f = Math.fround;
        expect(placed.matrix).toEqual(composeTRS({ x: f(0.1), y: 2, z: 3 }, { x: 0, y: f(Math.SQRT1_2), z: 0, w: f(Math.SQRT1_2) },
                                                 { x: 2, y: 2, z: 2 }));
        expect(placed.position).toEqual([f(0.1), 2, 3]);
        expect(placed.rotation).toEqual({ x: 0, y: f(Math.SQRT1_2), z: 0, w: f(Math.SQRT1_2) });
    });

    it('places a child by its parent\'s matrix times its own, turned with it', () => {
        const placed = bakePlacements([
            { id: 1, components: [tf([10, 0, 0], yaw90, [2, 2, 2])] },
            { id: 2, parent: 1, components: [tf([1, 0, 0])] },
        ]);
        const child = placed.get(2)!;
        expect(child.matrix).toEqual(multiplyAffine(placed.get(1)!.matrix, composeTRS({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 },
                                                                                    { x: 1, y: 1, z: 1 })));
        expect(child.position[0]).toBeCloseTo(10, 5);
        expect(child.position[2]).toBeCloseTo(-2, 5);
        expect(Math.abs(child.rotation.y)).toBeCloseTo(Math.SQRT1_2, 5);
        expect(Math.abs(child.rotation.w)).toBeCloseTo(Math.SQRT1_2, 5);
    });

    it('passes a parent\'s matrix through a folder without a Transform, and takes a root folder as identity', () => {
        const placed = bakePlacements([
            { id: 1, components: [tf([5, 0, 0])] },
            { id: 2, parent: 1, components: [] },
            { id: 3, parent: 2, components: [tf([0, 1, 0])] },
            { id: 4, components: [] },
            { id: 5, parent: 4, components: [tf([0, 0, 7])] },
        ]);
        expect(placed.get(3)!.position).toEqual([5, 1, 0]);
        expect(placed.get(5)!.position).toEqual([0, 0, 7]);
    });

    it('takes a parent the document does not hold as no parent', () => {
        expect(bakePlacements([{ id: 2, parent: 99, components: [tf([1, 2, 3])] }]).get(2)!.position).toEqual([1, 2, 3]);
    });
});
