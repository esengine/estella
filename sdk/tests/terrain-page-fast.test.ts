// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { FieldSource, ModifiedSource, flattenModifier, type TerrainModifier } from '../src/terrain/source';
import { makePage, type PageImage } from '../src/terrain/pages';

// A page is 4489 samples, and a walk over fine ground is pages by the dozen: what a sample costs that it need not is counted in frames.
describe('a terrain\'s page made at less a sample', () => {
    const n = 33;
    const data = new Float32Array(n * n).map((_, k) => Math.sin(k * 0.37) * 0.3 + Math.cos((k % n) * 0.21) * 0.2 + 0.5);
    const splat = (salt: number) => ({ width: 8, height: 8, pixels: new Uint8Array(256).map((_, k) => (k * salt) % 256) });
    const field = (smooth: boolean, splats: 0 | 1 | 2): FieldSource => new FieldSource({ width: n, height: n, data },
        { sizeX: 64, sizeZ: 64, height: 6, rockSlope: 0.5, dirtHeight: 0.3, snowHeight: 0.9, smooth }, splats > 0 ? splat(53) : null, null, undefined, splats > 1 ? splat(31) : null);
    const same = (a: PageImage, b: PageImage): void => {
        expect(Buffer.from(a.heights).equals(Buffer.from(b.heights))).toBe(true);
        expect(Buffer.from(a.paint).equals(Buffer.from(b.paint))).toBe(true);
        expect(Buffer.from(a.paint2).equals(Buffer.from(b.paint2))).toBe(true);
    };

    it('reads the weights a source keeps as the ones it would have made, sample after sample', () => {
        for (const splats of [0, 1, 2] as const) {
            const source = field(false, splats);
            for (let k = 0; k < 200; k++) {
                const x = (k % 17) * 3.7 - 31, z = Math.floor(k / 17) * 4.9 - 30, h = (k % 7), ny = 0.3 + (k % 5) * 0.15;
                expect([...source.paintShared(x, z, h, ny)]).toEqual([...source.paint(x, z, h, ny)]);
            }
            // The kept array is written over: what was read before is gone, which is why only a caller that reads at once asks for it.
            const first = source.paintShared(-20, -20, 1, 0.9), second = source.paintShared(20, 20, 5, 0.4);
            if (splats > 0) expect(first).toBe(second);
        }
    });

    it('reads ground nothing is laid over as the ground itself, and ground a modifier reaches through the modifier', () => {
        for (const smooth of [false, true]) {
            const base = field(smooth, 2);
            const modifiers: TerrainModifier[] = [];
            const terrain = new ModifiedSource(base, () => modifiers, { x: 0, y: 0, z: 0 }, 0.5);
            same(makePage(terrain, -8, -8, 4) as PageImage, makePage(base, -8, -8, 4) as PageImage);
            // A plot levelled far from the page leaves it as it was; one under it does not.
            modifiers.push(flattenModifier('far', { type: 'circle', x: 25, z: 25, radius: 2 }, 3, 1));
            same(makePage(terrain, -8, -8, 4) as PageImage, makePage(base, -8, -8, 4) as PageImage);
            modifiers.push(flattenModifier('here', { type: 'circle', x: -6, z: -6, radius: 2 }, 5.5, 1));
            const levelled = makePage(terrain, -8, -8, 4) as PageImage;
            expect(Buffer.from(levelled.heights).equals(Buffer.from((makePage(base, -8, -8, 4) as PageImage).heights))).toBe(false);
            // The page's border reaches one sample past the square: a modifier there is in the page too.
            modifiers.length = 0;
            modifiers.push(flattenModifier('edge', { type: 'circle', x: -8.3, z: -6, radius: 0.2 }, 5.5, 0.15));
            expect(terrain.touched(-8 - 4 / 64, -8 - 4 / 64, -4 + 4 / 64, -4 + 4 / 64)).toBe(true);
            expect(Buffer.from((makePage(terrain, -8, -8, 4) as PageImage).heights).equals(Buffer.from((makePage(base, -8, -8, 4) as PageImage).heights))).toBe(false);
        }
    });
});
