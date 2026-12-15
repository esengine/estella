// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it } from 'vitest';
import { waveletPlan } from '../src/water/waveletGrid';
import { SPRAY_SIDE, SPRAY_STEP_METRES } from '../src/water/spray';
import { oceanDetailCentre, rippleWindowCentre } from '../src/water/oceanDetailCentre';

it('keeps the beach under the centre ray in both live windows on an oblique aerial shot', () => {
    const pitch = 35 * Math.PI / 180;
    const camera = [3, 108, 100 / Math.tan(pitch)] as const;
    const [x, z] = oceanDetailCentre(camera, { x: 0, y: -Math.sin(pitch), z: -Math.cos(pitch) }, 8);
    expect(x).toBe(3);
    expect(z).toBeCloseTo(0);
    const grid = waveletPlan(16, 8, x, z);
    expect(grid.z).toBeLessThan(0);
    expect(grid.z + grid.cell * grid.cells).toBeGreaterThan(0);
    expect(Math.abs(z)).toBeLessThan(SPRAY_SIDE * SPRAY_STEP_METRES * 0.4);
});

it('keeps the ground point when no visible ocean plane can be targeted', () => {
    const eye = [-55, 46, 19] as const;
    for (const [dy, level] of [[0, 0], [0.1, 42], [-0.8, 47], [-0.8, 46]] as const) {
        expect(oceanDetailCentre(eye, { x: 0.6, y: dy, z: 0 }, level)).toEqual([-55, 19]);
    }
});

it('approaches the horizon continuously and bounds the shift even on a grazing ray', () => {
    for (const down of [1e-9, 0.1, 0.49, 0.5, 0.51, 0.99]) {
        const [x, z] = oceanDetailCentre([1e7, 100, -50], { x: Math.sqrt(1 - down ** 2), y: -down, z: 0 }, 0);
        expect(z).toBe(-50);
        expect(x - 1e7).toBeLessThanOrEqual(200);
        if (down < 1e-6) expect(x).toBeCloseTo(1e7);
    }
});

it('places the ripple window on the visible water at large world coordinates', () => {
    const base = 2 ** 29;
    const eye = { x: base + 0.25, y: base + 6, z: -base + 0.5 };
    const ray = { x: 0.36, y: -0.8, z: -0.48 };
    expect(rippleWindowCentre(eye, ray, base - 2, 64)).toEqual([eye.x + 3.6, eye.z - 4.8]);
    // The smaller rain grid follows the same ray, bounded to 30% of its own width.
    expect(rippleWindowCentre(eye, ray, base - 2, 10)).toEqual([eye.x + 1.8, eye.z - 2.4]);
});

it('keeps vertical views centred and limits the horizontal reach at the horizon', () => {
    const eye = { x: 5, y: 100, z: -10 };
    expect(rippleWindowCentre(eye, { x: 0, y: -1, z: 0 }, 0, 200)).toEqual([5, -10]);
    for (const y of [-1e-9, 0, 0.1]) {
        expect(rippleWindowCentre(eye, { x: 0, y, z: -1 }, 0, 200)).toEqual([5, -70]);
    }
});
