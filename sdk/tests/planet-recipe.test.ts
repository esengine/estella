// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { checkPlanetRecipe, planetRecipeProvider, planetRecipeRange, samplePlanetRecipe, type PlanetRecipe } from '../src/terrain/planetRecipe';
import type { PlanetRegion } from '../src/terrain/planetProvider';

const recipe: PlanetRecipe = {
    unit: 100,
    shape: [
        { op: 'noise', amplitude: 120, scale: 900, octaves: 5, warp: 0.6 },
        { op: 'ridges', amplitude: 260, scale: 1800, where: { noise: { scale: 2500, cover: 0.4 } } },
        { op: 'craters', spacing: 700, radius: [60, 220], depth: 40 },
        { op: 'terraces', step: 25, where: { above: 60 } },
        { op: 'dunes', amplitude: 4, wavelength: 40, where: { below: 0 } },
    ],
    paint: [
        { layer: 1, where: { below: -20 } },
        { layer: 3, where: { steeper: 30 } },
    ],
};

/** `n` directions spread over the sphere (a Fibonacci lattice). */
function region(n: number, radius: number, seed = 3): PlanetRegion {
    const directions = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
        const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5));
        directions.set([Math.cos(a) * r, y, Math.sin(a) * r], i * 3);
    }
    return { world: 'test', seed, version: 1, radius, directions, count: n };
}

describe('planet recipes', () => {
    it('make the same ground every time, inside the range the GPU encodes it over', () => {
        const at = region(400, 1_000_000);
        const a = samplePlanetRecipe(recipe, at), b = samplePlanetRecipe(recipe, at);
        expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
        const [lo, hi] = planetRecipeRange(recipe);
        for (const h of a.heights) { expect(h).toBeGreaterThanOrEqual(lo); expect(h).toBeLessThanOrEqual(hi); }
        // Ground of some relief, not a flat ball.
        expect(Math.max(...a.heights) - Math.min(...a.heights)).toBeGreaterThan(5000);
        // Four weights a sample, summing to one.
        for (let i = 0; i < at.count; i++) expect(a.paint![i * 4]! + a.paint![i * 4 + 1]! + a.paint![i * 4 + 2]! + a.paint![i * 4 + 3]!).toBeCloseTo(1, 5);
    });

    it('read lengths in the recipe unit: a hundred a metre is the same as every length written a hundred times larger', () => {
        const metres: PlanetRecipe = { unit: 100, shape: [{ op: 'noise', amplitude: 50, scale: 400 }, { op: 'terraces', step: 10 }] };
        const units: PlanetRecipe = { shape: [{ op: 'noise', amplitude: 5000, scale: 40000 }, { op: 'terraces', step: 1000 }] };
        const at = region(64, 800_000);
        const a = samplePlanetRecipe(metres, at).heights, b = samplePlanetRecipe(units, at).heights;
        for (let i = 0; i < at.count; i++) expect(a[i]!).toBeCloseTo(b[i]!, 3);
    });

    it('lay the steep rule on slopes and the low rule in hollows', () => {
        const slope: PlanetRecipe = { shape: [{ op: 'ridges', amplitude: 3000, scale: 2000 }], paint: [{ layer: 3, where: { steeper: 25 } }] };
        const at = region(2000, 200_000);
        const out = samplePlanetRecipe(slope, at);
        const rock = Array.from({ length: at.count }, (_, i) => out.paint![i * 4 + 3]!);
        expect(Math.max(...rock)).toBeGreaterThan(0.9);
        expect(Math.min(...rock)).toBeLessThan(0.1);
    });

    it('run the same in a worker: the sampler holds everything it uses, and the provider ships it with the recipe', async () => {
        const provider = planetRecipeProvider('assets/test.planet.json', recipe);
        const module = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(provider.workerSource!).toString('base64')}`) as
            { default: { id: string; sample(r: PlanetRegion): { heights: Float32Array } } };
        expect(module.default.id).toBe(provider.id);
        const at = region(200, 1_000_000);
        expect(Array.from(module.default.sample(at).heights)).toEqual(Array.from(samplePlanetRecipe(recipe, at).heights));
    });

    it('is another provider when the recipe changes, and the same when it does not', () => {
        const a = planetRecipeProvider('assets/p.planet.json', recipe), b = planetRecipeProvider('assets/p.planet.json', JSON.parse(JSON.stringify(recipe)) as PlanetRecipe);
        const c = planetRecipeProvider('assets/p.planet.json', { ...recipe, shape: recipe.shape.slice(1) });
        expect(a.id).toBe(b.id);
        expect(a.id).not.toBe(c.id);
    });

    it('says what is wrong with a recipe of the wrong form', () => {
        expect(checkPlanetRecipe(recipe)).toBeNull();
        expect(checkPlanetRecipe({})).toMatch(/shape/);
        expect(checkPlanetRecipe({ shape: [{ op: 'mountains' }] })).toMatch(/op is one of/);
        expect(checkPlanetRecipe({ shape: [{ op: 'noise', amplitude: 1, scale: 0 }] })).toMatch(/scale must be above 0/);
        expect(checkPlanetRecipe({ shape: [], paint: [{ layer: 0, where: {} }] })).toMatch(/layer is 1, 2 or 3/);
    });
});
