// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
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
