import { describe, expect, it } from 'vitest';
import { chopSlope, waveChopAt, waveHeight, waveRestOf, waveSlope, type WaveParams } from '../src/water/waves';

const SEA: WaveParams = { height: 250, length: 3000, speed: 1, direction: 20, chop: 1 };
const POINTS: [number, number, number][] = [[120, -340, 0.7], [2210, 905, 3.3], [-1530, 4470, 11.9], [37, 41, 25]];

/** The chopped surface's height at the world place (x, z): the height of the water that rested where the chop moved it from. */
const heightAt = (p: WaveParams, x: number, z: number, t: number): number => {
    const [rx, rz] = waveRestOf(p, x, z, t);
    return waveHeight(p, rx, rz, t);
};

describe('wave chop', () => {
    it('finds where the water now at a place rested: moved by the chop, it lands back there', () => {
        for (const [x, z, t] of POINTS) {
            const [rx, rz] = waveRestOf(SEA, x, z, t);
            const [mx, mz] = waveChopAt(SEA, rx, rz, t);
            expect(Math.hypot(rx + mx - x, rz + mz - z)).toBeLessThan(0.01);
            expect(Math.hypot(mx, mz)).toBeGreaterThan(0);
        }
    });

    it('gives the slope of the surface as it is drawn, chopped', () => {
        const step = 0.5;
        for (const [x, z, t] of POINTS) {
            const [rx, rz] = waveRestOf(SEA, x, z, t);
            const [sx, sz] = chopSlope(waveSlope(SEA, rx, rz, t), waveChopAt(SEA, rx, rz, t));
            const fx = (heightAt(SEA, x + step, z, t) - heightAt(SEA, x - step, z, t)) / (2 * step);
            const fz = (heightAt(SEA, x, z + step, t) - heightAt(SEA, x, z - step, t)) / (2 * step);
            expect(sx).toBeCloseTo(fx, 2);
            expect(sz).toBeCloseTo(fz, 2);
        }
    });

    it('squeezes the water toward a crest: the move\'s Jacobian falls under 1 there and rises over it in a trough', () => {
        // The longest wave alone, across one length of it along its heading.
        const one: WaveParams = { ...SEA, count: 1, direction: 0 };
        const area = (z: number): number => {
            const j = waveChopAt(one, 0, z, 0);
            return j[2] * j[5] - j[3] * j[4];
        };
        let least = Infinity, most = -Infinity;
        for (let z = 0; z < one.length; z += one.length / 64) { least = Math.min(least, area(z)); most = Math.max(most, area(z)); }
        expect(least).toBeLessThan(0.9);
        expect(most).toBeGreaterThan(1);
    });

    it('leaves the water where it rests with no chop', () => {
        const calm: WaveParams = { ...SEA, chop: 0 };
        expect(waveRestOf(calm, 10, 20, 1)).toEqual([10, 20]);
        expect(waveChopAt(calm, 10, 20, 1)).toEqual([0, 0, 1, 0, 0, 1]);
        expect(chopSlope([0.2, -0.1], waveChopAt(calm, 10, 20, 1))).toEqual([0.2, -0.1]);
    });
});
