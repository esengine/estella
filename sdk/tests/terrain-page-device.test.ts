// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it } from 'vitest';
import { initRendererAPI, shutdownRendererAPI } from '../src/render/renderer';
import { deviceStamp } from '../src/render/deviceSource';
import type { ESEngineModule } from '../src/wasm';
import { currentPageDrawFailure, pageDrawFailure, pagesOutlivedDevice, type PageDevice } from '../src/terrain/pageDevice';

/** A core whose device generation the test moves by hand. */
function core(): { generation: number } {
    const state = { generation: 0 };
    initRendererAPI({ renderer_deviceGeneration: () => state.generation, _malloc: () => 0, _free: () => {} } as unknown as ESEngineModule);
    return state;
}

afterEach(() => shutdownRendererAPI());

describe('a ground\'s pages after a device loss', () => {
    it('are made again on the rebuilt device, and once more when it is whole', () => {
        // Pages made while the rebuilt device was still owed its content were baked from a blank height field: a flat, grey
        // ground with its far hills gone, which nothing made again once the field came back.
        const device = core();
        {
            const pages: PageDevice = { atlasMadeOn: deviceStamp(), atlasWhole: true };
            expect(pagesOutlivedDevice(pages, true)).toBe(false);
            device.generation = 1;
            expect(pagesOutlivedDevice(pages, false)).toBe(true);
            expect(pagesOutlivedDevice(pages, false)).toBe(false);
            expect(pagesOutlivedDevice(pages, true)).toBe(true);
            expect(pagesOutlivedDevice(pages, true)).toBe(false);
            // Lost again before it was whole: made again on each rebuild.
            expect(pagesOutlivedDevice(pages, false)).toBe(false);
            pages.atlasWhole = false;
            device.generation = 2;
            expect(pagesOutlivedDevice(pages, false)).toBe(true);
            expect(pagesOutlivedDevice(pages, true)).toBe(true);
            expect(pages.atlasWhole).toBe(true);
        }
    });

    it('a draw failure holds for the device and atlas size it was given at', () => {
        const device = core();
        {
            const failure = pageDrawFailure(512, new Error('refused'));
            expect(currentPageDrawFailure(failure, 512)).toBe('refused');
            expect(currentPageDrawFailure(failure, 1024)).toBeUndefined();
            device.generation = 1;
            expect(currentPageDrawFailure(failure, 512)).toBeUndefined();
        }
    });
});
