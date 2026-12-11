// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { pagesOutlivedDevice } from '../src/terrain/pageDevice';

describe('a ground\'s pages after a device loss', () => {
    it('are made again on the rebuilt device, and once more when it is whole', () => {
        // Pages made while the rebuilt device was still owed its content were baked from a blank height field: a flat, grey
        // ground with its far hills gone, which nothing made again once the field came back.
        const pages = { atlasGeneration: 0, atlasWhole: true };
        expect(pagesOutlivedDevice(pages, 0, true)).toBe(false);
        expect(pagesOutlivedDevice(pages, 1, false)).toBe(true);
        expect(pagesOutlivedDevice(pages, 1, false)).toBe(false);
        expect(pagesOutlivedDevice(pages, 1, true)).toBe(true);
        expect(pagesOutlivedDevice(pages, 1, true)).toBe(false);
    });

    it('are made again on each rebuild of a device lost again before it was whole', () => {
        const pages = { atlasGeneration: 1, atlasWhole: false };
        expect(pagesOutlivedDevice(pages, 2, false)).toBe(true);
        expect(pagesOutlivedDevice(pages, 2, true)).toBe(true);
        expect(pages).toEqual({ atlasGeneration: 2, atlasWhole: true });
    });
});
