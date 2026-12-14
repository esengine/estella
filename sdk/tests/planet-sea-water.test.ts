// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { planetSeaWavePhases } from '../src/terrain/planetSea';
import { describe, it, expect } from 'vitest';
import { PlanetRegistry, type PlanetFacts } from '../src/terrain/planetQuery';
import { planetGravityAt } from '../src/water/floating';

/** A planet of radius 1000 at (0, -1000, 0) whose ground is 5 under its radius toward +y and 20 over it elsewhere, with a sea at 0. */
function planet(sea = true): PlanetRegistry {
    const registry = new PlanetRegistry();
    const facts: PlanetFacts = {
        centre: [0, -1000, 0], radius: 1000, gravity: 9.81, layers: [], fieldNames: [], fieldsAt: null, paint: null, sampleMany: null,
        height: (_x, dy) => (dy > 0.99 ? -5 : 20),
        ...(sea ? { sea: { level: 0, color: [0.1, 0.4, 0.4] as const } } : {}),
    };
    registry.planets.set(1 as never, facts);
    return registry;
}

describe('the sea of a planet as water', () => {
    it('is the sphere at its sea level, over the ground that dips under it, and nowhere over dry land', () => {
        const registry = planet();
        const under = registry.seaAt(0, -2, 0)!;
        expect(under.depth).toBeCloseTo(-2, 9);
        expect(under.normal[1]).toBeCloseTo(1, 9);
        expect(under.surface[1]).toBeCloseTo(0, 9);
        expect(under.waterDepth).toBeCloseTo(5, 9);
        expect(registry.seaAt(0, 30, 0)!.depth).toBeCloseTo(30, 9);
        // Round the side of the planet the ground stands over the sea: no water there.
        expect(registry.seaAt(1000, -1000, 0)).toBeNull();
        expect(planet(false).seaAt(0, -2, 0)).toBeNull();
    });

    it('holds a floating body up against the pull of the planet, not the world', () => {
        const registry = planet();
        // Beside the planet, at +x of its centre: pulled toward -x.
        const g = planetGravityAt(registry, 1001, -1000, 0)!;
        expect(g[0]).toBeCloseTo(-9.81, 6);
        expect(Math.abs(g[1])).toBeLessThan(1e-9);
        expect(planetGravityAt(null, 0, 0, 0)).toBeNull();
    });
});

describe('the ripples, chop and wave groups of a planet\'s sea', () => {
    it('stay where they are on the sea when the render origin moves', () => {
        const L = 2000, at = { x: 120.5, y: -40.25, z: 77.125 };
        const origins = [{ x: 0, y: 0, z: 0 }, { x: 35_000, y: -1_250, z: 90_000 }, { x: -700_000, y: 640_000, z: 12_345 }];
        const centre = { x: 10, y: -1_000_000, z: 250 };
        const cells = origins.map((o) => planetSeaWavePhases({ x: centre.x - o.x, y: centre.y - o.y, z: centre.z - o.z }, L)).map(({ ripples, chop, groups }, from) => [...ripples, chop, groups]
            .map((phase, i) => (['x', 'y', 'z'] as const).map((axis) => {
                // A place on the sea as the shader has it, from the render origin, in cells of the layer's lattice.
                const cell = Math.fround(L * Math.fround([0.06, 0.023, 0.0085, 0.17, 2.1][i]!));
                return ((((at[axis] - origins[from]![axis]) / cell + phase[axis]) % 128) + 128) % 128;
            })));
        for (const other of cells.slice(1)) other.forEach((layer, i) => layer.forEach((v, k) => {
            const gap = Math.abs(v - cells[0]![i]![k]!);
            expect(Math.min(gap, 128 - gap)).toBeLessThan(1e-3);
        }));
    });
});
