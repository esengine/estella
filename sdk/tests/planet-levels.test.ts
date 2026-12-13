import { describe, expect, it } from 'vitest';
import { changedPlanetLevels, levelPlanetHeights, levelReachesNode, levelledPlanetProvider, planetLevelOfZone, type PlanetLevel } from '../src/terrain/planetLevels';
import { faceOf, nodeAt } from '../src/terrain/sphere';
import type { PlanetProvider } from '../src/terrain/planetProvider';

const R = 100000;

/** The unit direction a point on the sphere `x` world units from the north pole along +x, `z` along +z, stands in. */
function dirAt(x: number, z: number): [number, number, number] {
    const v = [x, R, z];
    const l = Math.hypot(v[0]!, v[1]!, v[2]!);
    return [v[0]! / l, v[1]! / l, v[2]! / l];
}

function heightsAt(points: [number, number][], ground: number, levels: PlanetLevel[]): Float32Array {
    const dirs = new Float32Array(points.flatMap(([x, z]) => dirAt(x, z)));
    const h = new Float32Array(points.length).fill(ground);
    levelPlanetHeights(h, dirs, points.length, R, levels);
    return h;
}

const BOX: PlanetLevel = { id: 'a', centre: [0, 1, 0], axisU: [1, 0, 0], halfU: 200, halfV: 100, falloff: 100, height: 40 };

describe('planet levels', () => {
    it('brings the ground inside a box to its height and leaves what is past its edge', () => {
        const h = heightsAt([[0, 0], [190, 90], [-190, -90], [400, 0], [0, 300]], 100, [BOX]);
        expect(h[0]).toBeCloseTo(40, 3);
        expect(h[1]).toBeCloseTo(40, 3);
        expect(h[2]).toBeCloseTo(40, 3);
        expect(h[3]).toBe(100);
        expect(h[4]).toBe(100);
    });

    it('blends back over the falloff, the box turned by its axis', () => {
        const h = heightsAt([[250, 0], [0, 150], [150, 0]], 100, [BOX]);
        expect(h[0]).toBeGreaterThan(40);
        expect(h[0]).toBeLessThan(100);
        expect(h[1]).toBeCloseTo(h[0]!, 3);
        // Turned a quarter, the long side runs along z: (150, 0) is past the short side and in the edge.
        const turned = heightsAt([[150, 0], [0, 150]], 100, [{ ...BOX, axisU: [0, 0, 1] }]);
        expect(turned[0]).toBeGreaterThan(40);
        expect(turned[1]).toBeCloseTo(40, 3);
    });

    it('reads a zone that stands at a point: its height above the radius, its box laid along the way it faces', () => {
        const level = planetLevelOfZone({
            id: 'z', falloff: 50, flatten: 'at',
            shape: { type: 'rect', x: 0, y: R + 30, z: 0, halfX: 200, halfZ: 100, facing: [0, 0.2, 1] },
        }, [0, 0, 0], R)!;
        expect(level.height).toBeCloseTo(30, 6);
        expect(level.centre[1]).toBeCloseTo(1, 9);
        expect(level.axisU![0]).toBeCloseTo(0, 9);
        expect(level.axisU![2]).toBeCloseTo(1, 9);
        expect(planetLevelOfZone({ id: 'n', falloff: 0, shape: { type: 'circle', x: 0, y: R, z: 0, radius: 5 } }, [0, 0, 0], R)).toBeNull();
    });

    it('wraps a provider so every sample of it is levelled, and reads a ground height at the middle once', () => {
        let asked = 0;
        const base: PlanetProvider = {
            id: 'p', versions: [1], range: () => [0, 200],
            sample: (r) => { asked += r.count === 1 ? 1 : 0; return { heights: new Float32Array(r.count).fill(120) }; },
        };
        const levelled = levelledPlanetProvider(base, [{ ...BOX, height: 'ground', falloff: 0 }]);
        const region = { world: '', seed: 1, version: 1, radius: R, directions: new Float32Array([...dirAt(0, 0), ...dirAt(500, 0)]), count: 2 };
        const got = levelled.sample(region) as { heights: Float32Array };
        expect(got.heights[0]).toBeCloseTo(120, 3);
        levelled.sample(region);
        expect(asked).toBe(1);
        expect(levelledPlanetProvider(base, [])).toBe(base);
        expect(levelledPlanetProvider(base, [BOX]).range(1, 1, R)).toEqual([0, 200]);
        expect(levelledPlanetProvider(base, [{ ...BOX, height: -50 }]).range(1, 1, R)).toEqual([-50, 200]);
    });

    it('names the levels that came, went or changed, and the nodes of the tree they reach', () => {
        const moved = { ...BOX, centre: dirAt(50, 0) };
        const other: PlanetLevel = { ...BOX, id: 'b' };
        expect(changedPlanetLevels([BOX], [BOX]).length).toBe(0);
        expect(changedPlanetLevels([BOX], [BOX, other]).map((l) => l.id)).toEqual(['b']);
        expect(changedPlanetLevels([BOX, other], [BOX]).map((l) => l.id)).toEqual(['b']);
        expect(changedPlanetLevels([BOX], [moved]).length).toBe(2);
        const levels = 12;
        const at = faceOf(0, 1, 0);
        const under = nodeAt(levels, at.face, 0, at.u, at.v);
        expect(levelReachesNode(BOX, levels, under, R)).toBe(true);
        // A leaf a quarter of the way round the face is far past it; the face's root holds everything on it.
        expect(levelReachesNode(BOX, levels, nodeAt(levels, at.face, 0, 0.5, 0.5), R)).toBe(false);
        expect(levelReachesNode(BOX, levels, nodeAt(levels, at.face, levels - 1, 0.5, 0.5), R)).toBe(true);
    });
});
