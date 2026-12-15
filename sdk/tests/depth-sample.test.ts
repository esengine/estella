// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { depthSampleOffset, fitDepthSample } from '../src/postprocess/depthSample';

describe('resolved scene depth', () => {
    it.each([[-0.125, -0.375], [0.125, -0.375], [0.25, 0.25], [0.0625, -0.1875]])(
        'fits a constant offset (%s, %s) through readback quantization', (x, y) => {
            const z = [x, -x, y, -y, (x + y) / 2, (x - y) / 2]
                .map(d => Math.round(65535 * (0.5 + d)) / 65535);
            const [u, v] = fitDepthSample(z);
            expect(u).toBeCloseTo(x, 4);
            expect(v).toBeCloseTo(y, 4);
        });
    it('leaves nearest-depth, inconsistent, empty and centred resolves alone', () => {
        for (const values of [
            [0.125, 0.125, 0.125, 0.125, 0.25, 0.25],
            [0.375, 0.625, 0.125, 0.875, 0.125, 0.625],
            Array(6).fill(0), Array(6).fill(32768 / 65535),
        ]) expect(fitDepthSample(values)).toEqual([0, 0]);
    });
    it('does not probe a missing, single-sample or incomplete context', () => {
        const createProgram = vi.fn();
        const GL = { currentContext: { GLctx: { texStorage2D: vi.fn(), createProgram } } };
        const host = { GL, postprocess_effectiveMsaaSamples: () => 4 } as unknown as Parameters<typeof depthSampleOffset>[0];
        expect(depthSampleOffset({})).toEqual([0, 0]);
        expect(depthSampleOffset({ ...host, postprocess_effectiveMsaaSamples: () => 1 })).toEqual([0, 0]);
        expect(depthSampleOffset(host)).toEqual([0, 0]);
        expect(createProgram).not.toHaveBeenCalled();
    });
});
