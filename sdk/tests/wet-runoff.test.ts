import { describe, expect, it } from 'vitest';
import { wetRunoffSteps } from '../src/postprocess/wetGround';

/** The share of its water a cell gives a neighbour in one part of a fixed step: what the step shader works out. */
const shareOf = (dt: number, runoff: number, metre: number, cell: number): number => {
    const parts = wetRunoffSteps(dt, runoff, metre, cell);
    return ((dt / parts) * runoff * metre) / cell;
};

describe('wet ground runoff steps', () => {
    it('takes one step where the water crosses less than a fifth of a cell in it', () => {
        // The default map: 60 m over 256 cells, water at 0.5 m/s.
        expect(wetRunoffSteps(0.05, 0.5, 100, 6000 / 256)).toBe(1);
        expect(wetRunoffSteps(0.05, 0, 100, 6000 / 256)).toBe(1);
    });

    it('cuts the step so no part moves more than a fifth of a cell, so the water runs at the speed asked', () => {
        for (const [runoff, cell] of [[0.5, 2000 / 256], [1, 2000 / 256], [2.5, 6000 / 256], [4, 2000 / 256]] as const) {
            const parts = wetRunoffSteps(0.05, runoff, 100, cell);
            expect(parts).toBeGreaterThan(1);
            expect(shareOf(0.05, runoff, 100, cell)).toBeLessThanOrEqual(0.2 + 1e-9);
            // No more parts than it needs.
            expect((((0.05 / (parts - 1)) * runoff * 100) / cell)).toBeGreaterThan(0.2);
        }
    });

    it('holds the parts to sixteen a step', () => {
        expect(wetRunoffSteps(0.05, 100, 100, 1)).toBe(16);
    });
});
