import { describe, expect, it } from 'vitest';
import { GlobalSdf } from '../src/gi/globalSdf';
import { analyticBox } from '../src/gi/gpuScene';
import { boxCardCell } from '../src/gi/giInstances';
import { sampleMeshSdf } from '../src/gi/meshSdfFormat';

const at = (centre: number[]): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, centre[0]!, centre[1]!, centre[2]!, 1];

describe('a box in the dynamic GI', () => {
    it('has its own distance, exact however thin it is and however far the point', () => {
        const wall = analyticBox([10, 300, 500], [0.5, 0.5, 0.5], 20);
        expect(wall.inflate).toBe(0);
        expect(sampleMeshSdf(wall, [0, 0, 0])).toBeCloseTo(-5, 6);
        expect(sampleMeshSdf(wall, [5, 0, 0])).toBeCloseTo(0, 6);
        expect(sampleMeshSdf(wall, [21, 40, -100])).toBeCloseTo(16, 6);
        expect(sampleMeshSdf(wall, [8, 153, 254])).toBeCloseTo(Math.hypot(3, 3, 4), 6);
        expect(sampleMeshSdf(wall, [-2000, 0, 0])).toBeCloseTo(1995, 6);
    });

    // A room's wall a tenth of a metre thick beside a sky panel 36 m wide: no box's field may depend on another box's size.
    it('keeps a thin wall in a scene with a far larger box: a ray across the room stops at it, in the fine level and in a coarse one', () => {
        for (const cell of [10, 40]) {
            const sdf = new GlobalSdf([{ dim: 128, cell }]);
            sdf.setCenter([0, 150, 0]);
            sdf.update({ id: 0, sdf: analyticBox([10, 300, 500], [0.5, 0.5, 0.5], 20), worldFromLocal: at([-205, 150, 0]) });
            sdf.update({ id: 1, sdf: analyticBox([3600, 2000, 10], [1, 1, 1], 20), worldFromLocal: at([0, 500, 1500]) });
            for (const [y, z] of [[150, 0], [37, 113], [262, -191]]) {
                const hit = sdf.sphereTrace([0, y!, z!], [-1, 0, 0], 2000);
                expect(hit, `cell ${cell}, y ${y}, z ${z}`).not.toBeNull();
                // The wall's inner face is 200 from the ray's start; a level grows a wall thinner than its cell to a cell, and a hit is within a
                // quarter of a cell of where the field crosses nothing.
                expect(hit!).toBeGreaterThan(200 - cell);
                expect(hit!).toBeLessThan(200 + cell * 0.25);
            }
            // And is no thicker than a cell and its own ten: a point a cell and a half clear of it is in the open.
            expect(sdf.sample([-200 + cell * 1.5, 150, 0])!).toBeGreaterThan(cell * 0.9);
        }
    });

    // Grown, a crate half a metre from a wall closes the gap a ray should see a window through (2026-12-06: the wall behind the crate read a
    // third of Cycles' light, four fifths of which it sees directly).
    it('is grown by a level only along a side thinner than a cell of that level', () => {
        const crate = analyticBox([80, 80, 80], [0.5, 0.5, 0.5], 20), wall = analyticBox([10, 300, 500], [0.5, 0.5, 0.5], 20);
        expect(GlobalSdf.grownBox(crate.box!, 1, true, 10)).toEqual([40, 40, 40]);
        expect(GlobalSdf.grownBox(crate.box!, 1, true, 40)).toEqual([40, 40, 40]);
        expect(GlobalSdf.grownBox(wall.box!, 1, true, 10)).toEqual([5, 150, 250]);
        // Thicker, and no longer or taller: a lamp that grew all round was a tenth brighter than it is.
        expect(GlobalSdf.grownBox(wall.box!, 1, true, 40)).toEqual([20, 150, 250]);
        // Turned against the grid a wall must be the cell's diagonal thick for a centre to be inside it.
        expect(GlobalSdf.grownBox(wall.box!, 1, false, 10)[0]).toBeCloseTo((Math.sqrt(3) * 10) / 2, 6);
        // A mesh's thickness is not known: half a cell, less what its field was grown by already.
        expect(GlobalSdf.skinOf({ ...crate, box: undefined, inflate: 2 }, 1, 10)).toBeCloseTo(3, 6);

        // The gap between the crate and a wall 50 from it stays open in a 10 cell field: its middle reads the 25 it is from either.
        const sdf = new GlobalSdf([{ dim: 64, cell: 10 }]);
        sdf.setCenter([0, 40, 0]);
        sdf.update({ id: 0, sdf: crate, worldFromLocal: at([-110, 40, 0]) });
        sdf.update({ id: 1, sdf: wall, worldFromLocal: at([-205, 150, 0]) });
        expect(sdf.sample([-175, 40, 0])!).toBeGreaterThan(22);
    });

    it('shares the card pixels by the total, so one wide ground does not leave the walls a pixel or two', () => {
        const room = [[420, 10, 520], [420, 10, 520], [10, 300, 500], [10, 300, 500], [420, 300, 10], [420, 300, 10], [80, 80, 80]];
        const alone = boxCardCell(room);
        const withGround = boxCardCell([...room, [2400, 10, 1300], [3600, 2000, 10]]);
        // A wall 500 long is at least a dozen pixels along in either scene.
        expect(500 / alone).toBeGreaterThan(12);
        expect(500 / withGround).toBeGreaterThan(12);
        expect(withGround).toBeLessThan(alone * 2);
    });
});
