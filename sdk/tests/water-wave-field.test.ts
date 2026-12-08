// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Where the wave field's levels lie: fine enough for the shortest wave summed, on the mesh's lattice, reaching the longest as far as
 *        it is drawn, and with texels that stay put as the eye moves.
 */
import { describe, expect, it } from 'vitest';
import {
    WAVE_FIELD_COLUMNS, WAVE_FIELD_MOST_LEVELS, WAVE_FIELD_TEXELS, waveFieldExtent, waveFieldOrigin, waveFieldPlan,
} from '../src/water/waveField';
import { WAVE_SET, WAVE_SET_SIZE } from '../src/water/waves';
import { WATER_CAUSTIC_BAKE, WATER_SHADER_TEMPLATE, WAVE_FIELD_OVERSAMPLE } from '../src/water/waterShader';
import { withWgslTwin } from '../src/shaders/wgsl/twin';

/** The centre of texel i of level l along one axis. */
const centre = (origin: number, cell: number, i: number) => origin + (i + 0.5) * cell;

describe('the wave field', () => {
    const MESH = 100;

    it('shares the declarations for the optical bake inputs with the visible water surface', () => {
        const declarations = (source: string) => new Map(
            Array.from(source.matchAll(/^#pragma param (\w+) (.+)$/gm), ([, name, declaration]) => [name, declaration]),
        );
        const surface = declarations(WATER_SHADER_TEMPLATE.source);
        const bake = declarations(WATER_CAUSTIC_BAKE);
        for (const name of ['u_rippleMap', 'u_rainRippleOn', 'u_waveFieldAt', 'u_cellSize']) {
            expect(surface.has(name)).toBe(true);
            expect(bake.get(name)).toBe(surface.get(name));
        }
        expect(bake.has('u_rain')).toBe(false);
    });

    it('keeps the same optical height function with either wave source', () => {
        const fragment = withWgslTwin(WATER_CAUSTIC_BAKE).split('#pragma fragment wgsl')[1]!;
        expect(fragment.match(/\bfn waterWaveHeight(?:_\d+)?\s*\(/g)).toEqual(['fn waterWaveHeight(']);
        expect(fragment).toMatch(/let height\s*=.*\bwaterWaveHeight\(/);
        expect(fragment).toMatch(/#ifdef WATER_ANALYTIC_WAVES[\s\S]*#else\s+return waveField\(p, cell\)\.r;/);
    });

    it('has a first texel fine enough for the shortest wave summed, that is the mesh cell halved and oversampled', () => {
        for (const count of [1, 3, WAVE_SET_SIZE]) {
            const plan = waveFieldPlan(1600, count, MESH, 0, 0, 0, 0);
            const shortest = 1600 * WAVE_SET[count - 1]![1];
            expect(plan.cell * WAVE_FIELD_OVERSAMPLE).toBeLessThanOrEqual(shortest / 6 + 1e-9);
            // No finer than it must be: twice it would not hold the shortest six times.
            expect(plan.cell * WAVE_FIELD_OVERSAMPLE * 2).toBeGreaterThan(shortest / 6);
            const halvings = Math.log2(MESH / (plan.cell * WAVE_FIELD_OVERSAMPLE));
            expect(Math.abs(halvings - Math.round(halvings))).toBeLessThan(1e-9);
        }
    });

    it('has as many levels as hold the longest wave out to where it is drawn, and no more than its most', () => {
        const plan = waveFieldPlan(1600, WAVE_SET_SIZE, MESH, 0, 0, 0, 0);
        const holds = (l: number) => (plan.texels / 2 - 2) * plan.cell * 2 ** l;
        expect(holds(plan.levels - 1)).toBeGreaterThanOrEqual(220 * 1600);
        expect(holds(plan.levels - 2)).toBeLessThan(220 * 1600);
        expect(plan.levels).toBeLessThanOrEqual(WAVE_FIELD_MOST_LEVELS);
        expect(plan.texels).toBe(WAVE_FIELD_TEXELS);
        expect(plan.activeLevels).toBeLessThan(plan.levels);
        const bakedCell = plan.cell * WAVE_FIELD_OVERSAMPLE * 2 ** (plan.activeLevels - 1);
        // The last tile can still hold the longest wave. The next level is calm.
        expect(1600 / bakedCell).toBeGreaterThan(3);
        expect(1600 / (bakedCell * 2)).toBeLessThanOrEqual(3);
        const [w, h] = waveFieldExtent(plan);
        const tiles = plan.activeLevels + 1;
        expect(w).toBe(Math.min(tiles, WAVE_FIELD_COLUMNS) * plan.texels);
        expect(h).toBe(Math.ceil(tiles / WAVE_FIELD_COLUMNS) * plan.texels);
        expect(Math.max(w, h)).toBeLessThanOrEqual(2048);
    });

    it('keeps a tile for a wave just above the three-cell cutoff', () => {
        const atCutoff = waveFieldPlan(1200, 1, MESH, 0, 0, 0, 0);
        const aboveCutoff = waveFieldPlan(1200.0002, 1, MESH, 0, 0, 0, 0);
        expect(atCutoff.cell).toBe(aboveCutoff.cell);
        expect(atCutoff.activeLevels).toBe(1);
        expect(aboveCutoff.activeLevels).toBe(2);
    });

    it('centres texels on the mesh: a vertex of a ring of any cell lies on a texel centre of the level made for that cell', () => {
        // A zone whose origin is not a whole number of cells from 0: the lattice goes through it.
        const ox = 12345.67, oz = -789.1;
        const plan = waveFieldPlan(1600, WAVE_SET_SIZE, MESH, ox, oz, 4321.9, -1234.5);
        const m = Math.round(Math.log2(MESH / (plan.cell * WAVE_FIELD_OVERSAMPLE)));
        for (let ring = 0; ring + m < plan.levels; ring++) {
            const level = ring + m, cell = MESH * 2 ** ring, c = plan.cell * 2 ** level;
            expect(c * WAVE_FIELD_OVERSAMPLE).toBeCloseTo(cell, 6);
            const [x0, z0] = waveFieldOrigin(plan, level);
            // A vertex near the eye: on the mesh lattice through (ox, oz).
            const vx = ox + Math.round((plan.x - ox) / cell) * cell, vz = oz + Math.round((plan.z - oz) / cell) * cell;
            const ix = (vx - x0) / c - 0.5, iz = (vz - z0) / c - 0.5;
            expect(Math.abs(ix - Math.round(ix))).toBeLessThan(1e-6);
            expect(Math.abs(iz - Math.round(iz))).toBeLessThan(1e-6);
            expect(centre(x0, c, Math.round(ix))).toBeCloseTo(vx, 4);
            expect(Math.round(ix)).toBeGreaterThanOrEqual(0);
            expect(Math.round(ix)).toBeLessThan(plan.texels);
        }
    });

    it('moves a level only by whole texels, keeping the eye within a texel of its middle', () => {
        const plan = waveFieldPlan(1600, WAVE_SET_SIZE, MESH, 0, 0, 12345.6, -789.1);
        for (let l = 0; l < plan.levels; l++) {
            const c = plan.cell * 2 ** l;
            const [ox, oz] = waveFieldOrigin(plan, l);
            expect(Math.abs(ox + (plan.texels + 1) * c / 2 - plan.x)).toBeLessThanOrEqual(c);
            expect(Math.abs(oz + (plan.texels + 1) * c / 2 - plan.z)).toBeLessThanOrEqual(c);
            const a = waveFieldOrigin({ ...plan, x: Math.floor(plan.x / c) * c + c * 0.01 }, l)[0];
            const b = waveFieldOrigin({ ...plan, x: Math.floor(plan.x / c) * c + c * 0.99 }, l)[0];
            expect(a).toBe(b);
            const next = waveFieldOrigin({ ...plan, x: plan.x + c }, l)[0];
            expect((next - ox) / c).toBeCloseTo(1, 9);
        }
    });
});
