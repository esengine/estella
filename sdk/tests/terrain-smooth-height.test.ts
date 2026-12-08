// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The curved ground between a heightmap's samples: it passes through every sample, turns without a crease across them, never
 * stands above or below the samples about it, and is what a Terrain with `smooth` answers heights and normals from.
 */
import { describe, expect, it } from 'vitest';
import { sampleHeight, sampleHeightSmooth, terrainNormalSmooth, type Heightfield } from '../src/terrain/heightfield';
import { FieldSource } from '../src/terrain/source';

const field = (n: number, at: (i: number, j: number) => number): Heightfield => {
    const data = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) data[j * n + i] = at(i, j);
    return { width: n, height: n, data };
};
const hills = field(17, (i, j) => 0.5 + 0.3 * Math.sin(i * 0.9) * Math.cos(j * 0.7) + 0.15 * Math.sin((i + j) * 1.7));

describe('curved ground between samples', () => {
    it('passes through every sample', () => {
        for (let j = 0; j < 17; j += 3) for (let i = 0; i < 17; i += 2) {
            expect(sampleHeightSmooth(hills, i / 16, j / 16)).toBeCloseTo(hills.data[j * 17 + i]!, 6);
        }
    });

    it('is a plane where the samples lie on one, as the flat reading is', () => {
        const plane = field(9, (i, j) => 0.1 + 0.05 * i + 0.03 * j);
        for (const [u, v] of [[0.31, 0.47], [0.5, 0.5], [0.83, 0.12], [0.07, 0.93]] as const) {
            expect(sampleHeightSmooth(plane, u, v)).toBeCloseTo(sampleHeight(plane, u, v), 6);
        }
    });

    it('turns without a crease where the flat reading creases', () => {
        // Across a sample line the flat reading's slope jumps; the curved one's is the same from either side.
        const slope = (read: (f: Heightfield, u: number, v: number) => number, u: number): number => (read(hills, u + 1e-4, 0.4) - read(hills, u - 1e-4, 0.4)) / 2e-4;
        let flatJump = 0, curvedJump = 0;
        for (let i = 2; i < 15; i++) {
            const at = i / 16;
            flatJump = Math.max(flatJump, Math.abs(slope(sampleHeight, at + 2e-4) - slope(sampleHeight, at - 2e-4)));
            curvedJump = Math.max(curvedJump, Math.abs(slope(sampleHeightSmooth, at + 2e-4) - slope(sampleHeightSmooth, at - 2e-4)));
        }
        expect(flatJump).toBeGreaterThan(1);
        expect(curvedJump).toBeLessThan(flatJump / 50);
    });

    it('never stands above or below the samples about a place: a ledge has no lip', () => {
        const ledge = field(12, (i) => (i < 6 ? 0.2 : 0.8));
        let least = Infinity, most = -Infinity;
        for (let k = 0; k <= 400; k++) { const v = sampleHeightSmooth(ledge, k / 400, 0.5); least = Math.min(least, v); most = Math.max(most, v); }
        expect(least).toBeGreaterThanOrEqual(0.2 - 1e-6);
        expect(most).toBeLessThanOrEqual(0.8 + 1e-6);
        for (let k = 0; k <= 60; k++) for (let m = 0; m <= 60; m++) {
            const v = sampleHeightSmooth(hills, k / 60, m / 60);
            const i = Math.min(Math.floor(k / 60 * 16), 15), j = Math.min(Math.floor(m / 60 * 16), 15);
            const corners = [hills.data[j * 17 + i]!, hills.data[j * 17 + i + 1]!, hills.data[(j + 1) * 17 + i]!, hills.data[(j + 1) * 17 + i + 1]!];
            expect(v).toBeGreaterThanOrEqual(Math.min(...corners) - 1e-5);
            expect(v).toBeLessThanOrEqual(Math.max(...corners) + 1e-5);
        }
    });

    it('rounds a crest the flat reading leaves a tent', () => {
        // One high sample among level ones: flat, its sides are straight to the top; curved, the top is level where it is reached.
        const peak = field(9, (i, j) => (i === 4 && j === 4 ? 1 : 0));
        const near = (read: (f: Heightfield, u: number, v: number) => number): number => read(peak, 0.5 - 0.1 / 8, 0.5);
        expect(near(sampleHeight)).toBeCloseTo(0.9, 5);
        expect(near(sampleHeightSmooth)).toBeGreaterThan(0.96);
        const n = terrainNormalSmooth(peak, 0.5, 0.5, 80, 80, 10);
        expect(n[1]).toBeCloseTo(1, 4);
    });

    it('is what a terrain with `smooth` answers from, heights and normals alike', () => {
        const params = { sizeX: 160, sizeZ: 160, height: 50, rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 };
        const flat = new FieldSource(hills, params, null, null), curved = new FieldSource(hills, { ...params, smooth: true }, null, null);
        // Between samples the two differ; on a sample they agree.
        expect(curved.height(3.1, -7.3)).toBeCloseTo(sampleHeightSmooth(hills, 3.1 / 160 + 0.5, -7.3 / 160 + 0.5) * 50, 5);
        expect(curved.height(3.1, -7.3)).not.toBeCloseTo(flat.height(3.1, -7.3)!, 3);
        expect(curved.height(-30, 20)).toBeCloseTo(flat.height(-30, 20)!, 5);
        expect(curved.normal(3.1, -7.3)).toEqual(terrainNormalSmooth(hills, 3.1 / 160 + 0.5, -7.3 / 160 + 0.5, 160, 160, 50));
        expect(curved.height(200, 0)).toBeNull();
        // The same ground from its data, as a worker makes it.
        expect(FieldSource.fromData(curved.toData()).height(3.1, -7.3)).toBe(curved.height(3.1, -7.3));
        expect(FieldSource.fromData(flat.toData()).height(3.1, -7.3)).toBe(flat.height(3.1, -7.3));
    });
});
