// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Where the wavelet grid lies and what the open sea is in it: a cell half the shortest wave summed, the window about the eye on its
 *        own cells, and each band's amplitude all in its own wave's heading. What it does to the drawn water (a breakwater's shadow, the
 *        open sea left as it was) is tools/water-wavelets.mjs and tools/water-surface-height.mjs, on the GPU.
 */
import { describe, expect, it } from 'vitest';
import { WAVELET_CELLS, WAVELET_DIRECTIONS, waveletAmbient, waveletExtent, waveletPlan } from '../src/water/waveletGrid';
import { WAVE_SET, WAVE_SET_SIZE } from '../src/water/waves';

describe('the wavelet grid', () => {
    it('has a cell half the shortest wave summed, one band to a summed wave', () => {
        for (const count of [1, 4, WAVE_SET_SIZE]) {
            const plan = waveletPlan(1400, count, 0, 0);
            expect(plan.bands).toBe(count);
            expect(plan.cell).toBeCloseTo((1400 * WAVE_SET[count - 1]![1]) / 2, 9);
            expect(plan.cells).toBe(WAVELET_CELLS);
        }
    });

    it('lies about the eye on whole cells, so a cell stays where it is while the eye moves inside it', () => {
        const plan = waveletPlan(1400, WAVE_SET_SIZE, 12345.6, -789.1);
        expect(Math.abs(plan.x / plan.cell - Math.round(plan.x / plan.cell))).toBeLessThan(1e-9);
        expect(Math.abs(plan.z / plan.cell - Math.round(plan.z / plan.cell))).toBeLessThan(1e-9);
        expect(Math.abs(plan.x + (plan.cells * plan.cell) / 2 - 12345.6)).toBeLessThanOrEqual(plan.cell);
        const nudged = waveletPlan(1400, WAVE_SET_SIZE, 12345.6 + plan.cell * 0.1, -789.1);
        expect(Math.abs(nudged.x - plan.x)).toBeLessThanOrEqual(plan.cell + 1e-9);
    });

    it('keeps four headings to a texel, inside what every WebGL2 device takes', () => {
        const [w, h] = waveletExtent(waveletPlan(1400, WAVE_SET_SIZE, 0, 0));
        expect((w / WAVELET_CELLS) * (h / WAVELET_CELLS) * 4).toBeGreaterThanOrEqual(WAVE_SET_SIZE * WAVELET_DIRECTIONS);
        expect(Math.max(w, h)).toBeLessThanOrEqual(2048);
    });

    it("is the open sea when each band is its own wave's share of the height, in its own heading, and nothing else", () => {
        for (let b = 0; b < WAVE_SET_SIZE; b++) {
            expect(waveletAmbient(b, 0)).toBeCloseTo(WAVE_SET[b]![2], 12);
            for (let j = 1; j < WAVELET_DIRECTIONS; j++) expect(waveletAmbient(b, j)).toBe(0);
        }
    });
});
