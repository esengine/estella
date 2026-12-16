// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Where the wavelet grid lies and what the open sea is in it: a cell half the shortest wave summed, the window about the eye on its
 *        own cells, and each band's amplitude all in its own wave's heading. What it does to the drawn water (a breakwater's shadow, the
 *        open sea left as it was) is tools/water-wavelets.mjs and tools/water-surface-height.mjs, on the GPU.
 */
import { Stamp } from '../src/render/derivedState';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WAVELET_CELLS, WAVELET_DIRECTIONS, WaveletGrid, waveletAmbient, waveletExtent, waveletPlan } from '../src/water/waveletGrid';
import { WAVE_SET, WAVE_SET_SIZE } from '../src/water/waves';
import { Material } from '../src/render/material';
import { Renderer, type RenderTargetHandle } from '../src/render/renderer';
import { RenderTexture } from '../src/render/renderTexture';
import { FoamGrid } from '../src/water/foamGrid';
import { WATER_SURF_GLSL } from '../src/water/waterShader';
import { transpileFragment } from '../src/shaders/wgsl/transpile';
import { ENGINE_SHADER_API } from '../src/shaders/wgsl/engineApi.generated';

afterEach(() => vi.restoreAllMocks());

describe('the wavelet grid', () => {
    it('prepares foam once before allocating its grids and carries its state with the advancing window', () => {
        const grid = new FoamGrid();
        const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(4);
        let id = 10;
        const create = vi.spyOn(RenderTexture, 'create').mockImplementation(({ width, height }) => {
            const target = ++id as RenderTargetHandle;
            return { target, _handle: target, textureId: id, texture: id, width, height, _depth: false, _filter: 'linear', _drawn: new Stamp() };
        });
        vi.spyOn(Material, 'create').mockImplementation(() => ++id);
        vi.spyOn(Material, 'getUniform').mockImplementation((water, name) => name === 'u_surfTransport' ? (water === 3 ? 1.23 : undefined) : 1);
        const set = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        const bake = vi.spyOn(Renderer, 'bakeMaterial').mockReturnValue(1);
        vi.spyOn(Renderer, 'bakeState').mockReturnValue(1);
        expect(grid.prepare()).toBe(true);
        expect(create).not.toHaveBeenCalled();
        const source = compile.mock.calls[0]![0];
        expect(source).toContain(WATER_SURF_GLSL);
        const wgsl = transpileFragment(source, ENGINE_SHADER_API);
        expect(wgsl).toContain('mc.u_surfTransport');
        expect(wgsl).toContain('foamStateBefore');
        const plan = waveletPlan(1600, 8, 0, 0);
        const moved = { ...plan, x: plan.x + plan.cell };
        for (const p of [plan, moved]) {
            expect(grid.step(3, { texture: 9, plan: p }, null, 1 / 60, [.9, 1, 50, 1])).toBe(true);
        }
        expect(compile).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledTimes(2);
        expect(set).toHaveBeenCalledWith(13, 'u_surfTransport', 1.23);
        expect(set).toHaveBeenCalledWith(14, 'u_foamSettings', { x: .9, y: 1, z: 50, w: 1 });
        expect(bake.mock.calls[1]![8]).toEqual([plan.x, plan.z, plan.cell, plan.cells]);
        expect(grid.plan).toBe(moved);
        grid.step(4, { texture: 9, plan: moved }, null, 1 / 60, [.9, 1, 50, 1]);
        expect(set).toHaveBeenCalledWith(13, 'u_surfTransport', 0);
    });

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

    it('reads the packed water state through the native heap', async () => {
        const target = { target: 2 as RenderTargetHandle } as ReturnType<typeof RenderTexture.create>;
        const release = vi.spyOn(RenderTexture, 'release').mockImplementation(() => {});
        const HEAPU8 = new Uint8Array(16);
        const renderer_captureTarget = vi.fn(() => 3);
        const renderer_takeTargetCapture = vi.fn((handle: number, dest: number, size: number) => {
            HEAPU8.set([64, 0, 0, 0].slice(0, size), dest);
            return handle === 3;
        });
        const _free = vi.fn();
        const plan = waveletPlan(1400, 1, 0, 0);
        const read = await WaveletGrid.readPacked({
            HEAPU8, _malloc: () => 4, _free, renderer_captureTarget, renderer_takeTargetCapture,
            renderer_pollFrameCapture: () => 1,
        }, { target, width: 1, height: 1, plan, ticket: 1 });

        expect(renderer_captureTarget).toHaveBeenCalledWith(target.target, 1, 1);
        expect(renderer_takeTargetCapture).toHaveBeenCalledWith(3, 4, 4);
        expect(_free).toHaveBeenCalledWith(4);
        expect(release).toHaveBeenCalledWith(target);
        HEAPU8.fill(0);
        expect(read).toEqual({ bytes: new Uint8Array([64, 0, 0, 0]), width: 1, height: 1, plan });
    });

    it('restarts from the boundary without recreating compatible GPU resources', () => {
        let id = 10;
        const create = vi.spyOn(RenderTexture, 'create').mockImplementation(({ width, height }) => {
            const target = ++id as RenderTargetHandle;
            return { target, _handle: target, textureId: id, texture: id, width, height, _depth: false, _filter: 'linear', _drawn: new Stamp() };
        });
        const release = vi.spyOn(RenderTexture, 'release').mockImplementation(() => {});
        const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(1);
        vi.spyOn(Material, 'create').mockImplementation(() => ++id);
        const get = vi.spyOn(Material, 'getUniform').mockReturnValue(1);
        const set = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        const bake = vi.spyOn(Renderer, 'bakeMaterial').mockReturnValue(1);
        const grid = new WaveletGrid('settling');
        const plan = waveletPlan(1400, WAVE_SET_SIZE, 0, 0);
        expect(grid.step(1, plan, 1 / 60)).toBe(false);
        expect(grid.settle(1, plan, 2)).toBe(true);
        const copied = get.mock.calls.length;

        grid.restart();
        expect(grid.plan).toBeNull();
        const writeCount = set.mock.calls.length;
        get.mockClear();
        expect(grid.settle(1, plan, 6)).toBe(true);

        expect(create).toHaveBeenCalledTimes(2);
        expect(compile).toHaveBeenCalledTimes(1);
        expect(compile.mock.calls[0]?.[1]).toEqual(['WAVELET_SETTLING']);
        expect(release).not.toHaveBeenCalled();
        expect(get.mock.calls).toHaveLength(copied);
        expect(new Set(get.mock.calls.map(([, name]) => name)).size).toBe(copied);
        expect(set.mock.calls.slice(writeCount)).toHaveLength(2 * (copied + 3));
        expect(bake.mock.calls.slice(2).map(([, , target]) => target)).toEqual([12, 11, 12, 11, 12, 11]);
        expect(bake.mock.calls[2]?.[8]).toEqual([plan.x + 1e9, plan.z + 1e9, plan.cell, plan.cells]);
        for (const pass of bake.mock.calls.slice(3)) expect(pass[8]).toEqual([plan.x, plan.z, plan.cell, plan.cells]);

        const shifted = { ...plan, x: plan.x + plan.cell };
        bake.mockReturnValueOnce(1).mockReturnValueOnce(0);
        expect(grid.settle(1, shifted, 6)).toBe(false);
        expect(bake.mock.calls.slice(8).map(([, , target]) => target)).toEqual([12, 11]);
        expect(grid.texture).toBe(12);
        expect(grid.plan).toBe(shifted);
    });
});
