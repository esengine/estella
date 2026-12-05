// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { GlyphAtlas, blankDistanceTexel, type AtlasPageStore, type GlyphRasterizer } from '../src/ui/text/glyph-atlas';
import { sdfToAtlasRgba } from '../src/ui/text/glyph-rasterizer';

const rasterizer = (spread: number): GlyphRasterizer => ({
    renderSize: 16, spread,
    rasterize: () => ({ pixels: new Uint8Array(16 * 4), width: 4, height: 4, advance: 5, bearingX: 0, bearingY: 4 }),
});

describe('the parts of a glyph page no glyph covers', () => {
    it('carry the distance scale on a distance page, so a filtered read at a cell edge keeps the scale of the glyph', () => {
        const blanks: (readonly number[] | undefined)[] = [];
        const store: AtlasPageStore = {
            createPage: (_size, _paint, _distance, blank) => { blanks.push(blank); return blanks.length; },
            uploadSubRegion: () => {},
        };
        new GlyphAtlas(rasterizer(6), store, { pageSize: 64, padding: 1, sdf: true }).getGlyph(65, 'Arial');
        new GlyphAtlas(rasterizer(0), store, { pageSize: 64, padding: 1, sdf: false }).getGlyph(65, 'Arial');
        // Far outside (alpha 0), at the same red as every glyph texel of that atlas (2 x spread).
        expect(blanks[0]).toEqual([12, 255, 255, 0]);
        expect(blanks[1]).toBeUndefined();
        const glyph = sdfToAtlasRgba(new Uint8Array([0, 128]), 2, 1, 12);
        expect(glyph[0]).toBe(blanks[0]![0]);
        expect(glyph[4]).toBe(blanks[0]![0]);
    });

    it('clamps the scale to what a byte holds', () => {
        expect(blankDistanceTexel(0)[0]).toBe(1);
        expect(blankDistanceTexel(600)[0]).toBe(255);
    });
});
