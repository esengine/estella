// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
//
// Waters.sample's share of what stands in the water: the settled wavelet grid read back to bytes, and the waves those amplitudes make
// (waveletSurface), summed as the wave field bakes them for the mesh. These hold the CPU arithmetic against the summed waves (waves.ts):
// the open sea adds nothing, a heading taken away takes its wave away, and a heading added is that wave turned.
import { describe, expect, it } from 'vitest';
import { WAVELET_COLUMNS, WAVELET_DIRECTIONS, WAVELET_READ_OPEN, waveletExtent, waveletSurface, type WaveletPlan, type WaveletReadback } from '../src/water/waveletGrid';
import { waveHeight, waveSlope, type WaveParams } from '../src/water/waves';

const plan: WaveletPlan = { cell: 100, cells: 32, x: -1600, z: -1600, bands: 8 };

/** A read-back grid with every band in its own heading at `open` (WAVELET_READ_OPEN is the open sea), and `set` applied after. */
function readback(open: number, set?: (put: (b: number, j: number, byte: number) => void) => void): WaveletReadback {
    const [width, height] = waveletExtent(plan);
    const bytes = new Uint8Array(width * height * 4);
    const n = plan.cells;
    const put = (b: number, j: number, byte: number): void => {
        const tile = b * (WAVELET_DIRECTIONS / 4) + (j >> 2);
        const ox = (tile % WAVELET_COLUMNS) * n, oz = Math.floor(tile / WAVELET_COLUMNS) * n;
        for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) bytes[((oz + k) * width + ox + i) * 4 + (j & 3)] = byte;
    };
    for (let b = 0; b < plan.bands; b++) put(b, 0, open);
    set?.(put);
    return { bytes, width, height, plan };
}

const params: WaveParams = { height: 40, length: 1400, speed: 1, direction: 30 };
const points: [number, number][] = [[0, 0], [130, -270], [-410, 360]];

describe('the waves what stands in the water makes, read back for Waters.sample', () => {
    it('adds nothing on the open sea, or outside the grid', () => {
        const open = readback(WAVELET_READ_OPEN);
        for (const [x, z] of points) for (const t of [0, 1.7]) expect(waveletSurface(open, params, x, z, t)).toEqual([0, 0, 0]);
        // Past the grid: nothing, whatever it holds.
        expect(waveletSurface(readback(0), params, 5000, 0, 0)).toEqual([0, 0, 0]);
    });

    it('takes a wave away where its heading is gone, as a breakwater\'s shadow does', () => {
        const shadow = readback(WAVELET_READ_OPEN, (put) => put(0, 0, 0));
        const first: WaveParams = { ...params, count: 1 };
        for (const [x, z] of points) for (const t of [0, 0.9, 2.3]) {
            const [h, sx, sz] = waveletSurface(shadow, params, x, z, t);
            expect(h).toBeCloseTo(-waveHeight(first, x, z, t), 4);
            const [ax, az] = waveSlope(first, x, z, t);
            expect(sx).toBeCloseTo(-ax, 5);
            expect(sz).toBeCloseTo(-az, 5);
        }
    });

    it('adds the wave turned about where the opposite heading holds it, as a cliff gives it back', () => {
        const back = readback(WAVELET_READ_OPEN, (put) => put(0, WAVELET_DIRECTIONS / 2, WAVELET_READ_OPEN));
        const turned: WaveParams = { ...params, direction: params.direction + 180, count: 1 };
        for (const [x, z] of points) for (const t of [0, 1.3]) {
            const [h, sx, sz] = waveletSurface(back, params, x, z, t);
            expect(h).toBeCloseTo(waveHeight(turned, x, z, t), 4);
            const [ax, az] = waveSlope(turned, x, z, t);
            expect(sx).toBeCloseTo(ax, 5);
            expect(sz).toBeCloseTo(az, 5);
        }
    });

    it('fades a wave the mesh cannot draw, as the summed waves do', () => {
        const shadow = readback(WAVELET_READ_OPEN, (put) => { for (let b = 0; b < 8; b++) put(b, 0, 0); });
        // A mesh cell of 250 holds none of the waves shorter than 750 and part of those up to 1500.
        for (const [x, z] of points) expect(waveletSurface(shadow, params, x, z, 0.4, 250)[0]).toBeCloseTo(-waveHeight(params, x, z, 0.4, 250), 4);
    });
});
