// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { FieldBounds, PageDrawPace, TERRAIN_PAGE_BAKE_SHADER_TEMPLATE, packFieldTexels, pageBakeFits, pageBakeLayout, pageBakeParams, pageBox } from '../src/terrain/pageBake';
import { PAGE_SIDE, PageTable, makePage, pageAxisRuns, pageHeightRange, pageSampleStep, type PageImage } from '../src/terrain/pages';
import { FieldSource } from '../src/terrain/source';
import { initialPaintWeights, materialPaintWeights, type TerrainPaintTarget } from '../src/terrain/paintLayers';
import { withWgslTwin, wgslTwinProblem } from '../src/shaders/wgsl/twin';
import type { Heightfield } from '../src/terrain/heightfield';

function hills(n: number): Heightfield {
    const data = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        data[j * n + i] = 0.5 + 0.3 * Math.sin(i * 0.37) * Math.cos(j * 0.23) + 0.2 * Math.sin((i + j) * 0.11);
    }
    return { width: n, height: n, data };
}

const params = { sizeX: 256, sizeZ: 256, height: 80, rockSlope: 0.5, dirtHeight: 0.3, snowHeight: 0.8 };

describe('the shader that draws a heightfield ground\'s pages', () => {
    it('is one WebGPU can be given', () => {
        expect(wgslTwinProblem(TERRAIN_PAGE_BAKE_SHADER_TEMPLATE.source)).toBeNull();
        // Every function it calls is one it has, under whichever of its features: a name written in both branches of an #ifdef
        // is given a name of its own in each, and a call to it then names nothing.
        const twin = withWgslTwin(TERRAIN_PAGE_BAKE_SHADER_TEMPLATE.source);
        const wgsl = twin.slice(twin.indexOf('#pragma fragment wgsl'));
        const made = new Set([...wgsl.matchAll(/\bfn (pb\w+)/g)].map(m => m[1]));
        const called = new Set([...wgsl.matchAll(/\b(pb[A-Z]\w*)\(/g)].map(m => m[1]));
        expect(made.size).toBeGreaterThan(8);
        expect([...called].filter(name => !made.has(name))).toEqual([]);
    });

    it('takes a field of at least a cell each way that fits a texture', () => {
        expect(pageBakeFits({ width: 513, height: 513, data: new Float32Array(0) })).toBe(true);
        expect(pageBakeFits({ width: 1, height: 513, data: new Float32Array(0) })).toBe(false);
        expect(pageBakeFits({ width: 8193, height: 513, data: new Float32Array(0) })).toBe(false);
        expect(pageBakeFits({ width: 4096, height: 2, data: new Float32Array(0) }, 2048)).toBe(false);
    });

    it('is sent a height in three bytes, and how much grass the rain took', () => {
        const field: Heightfield = { width: 2, height: 2, data: new Float32Array([0, 1, 0.5, 0.25]) };
        const whole = packFieldTexels(field, new Float32Array([0, 1, 0.65, 0.45]));
        const height = (k: number) => (whole[k * 4]! * 65536 + whole[k * 4 + 1]! * 256 + whole[k * 4 + 2]!) / 16777215;
        for (let k = 0; k < 4; k++) expect(height(k)).toBeCloseTo(field.data[k]!, 6);
        // No rain under 0.45 of the busiest channel; four fifths of the grass at 0.85 and over; half of that half way.
        expect([whole[3], whole[7], whole[11], whole[15]]).toEqual([0, 204, 102, 0]);
        // A rectangle of it is the same texels, as rows of their own.
        expect([...packFieldTexels(field, null, 1, 0, 1, 1)]).toEqual([...whole.slice(4, 7), 0, ...whole.slice(12, 15), 0]);
    });
});

describe('what a page\'s draws are told', () => {
    it('is the page\'s first sample as a whole number on the level\'s grid, so a sample two pages share is worked out the same in both', () => {
        const bounds = [-128, -128, 128, 128] as const;
        const left = pageBakeParams(-64, 0, 32, bounds, [0, 80]), right = pageBakeParams(-32, 0, 32, bounds, [0, 80]);
        const step = pageSampleStep(32);
        expect(left.a).toEqual([-129, -1, step, 0]);
        // The left page's sample 65 and the right page's sample 1 stand on the shared edge.
        expect(left.a[0] + 65).toBe(right.a[0] + 1);
        // A page twice as wide stands on every second sample of the same grid.
        const parent = pageBakeParams(-64, 0, 64, bounds, [0, 80]);
        expect((parent.a[0] + 1) * parent.a[2]).toBe((left.a[0] + 1) * left.a[2]);
        expect(left.b.slice(2)).toEqual([0, 80]);
    });

    it('says where the samples repeat the terrain\'s edge, as the CPU\'s pages find it', () => {
        const unpack = (v: number) => ({ afterLow: v % 128, beforeHigh: Math.floor(v / 128) - 1 });
        const bounds = [-100, -100, 100, 100] as const;
        for (const [x0, size] of [[-128, 32], [96, 32], [-256, 512], [0, 32], [-100, 25]] as const) {
            const { b } = pageBakeParams(x0, x0, size, bounds, [0, 1]);
            expect(unpack(b[0])).toEqual(pageAxisRuns(x0, pageSampleStep(size), -100, 100));
            expect(b[1]).toBe(b[0]);
        }
        // Wholly on the ground: nothing repeats.
        expect(pageAxisRuns(0, 0.5, -100, 100)).toEqual({ afterLow: 1, beforeHigh: PAGE_SIDE - 2 });
        // Wholly off it: every sample is the edge's.
        expect(pageAxisRuns(200, 0.5, -100, 100)).toEqual({ afterLow: PAGE_SIDE, beforeHigh: -1 });
    });
});

describe('a page\'s box, from the field\'s least and most over blocks', () => {
    for (const smooth of [false, true]) {
        it(`holds every height the ${smooth ? 'curved' : 'flat'} page has`, () => {
            const field = hills(129);
            const source = new FieldSource(field, { ...params, smooth }, null, null);
            const bounds = new FieldBounds(field);
            for (const [x0, z0, size] of [[-128, -128, 32], [32, -64, 32], [0, 0, 64], [-128, -128, 256], [96, 96, 32], [-256, -256, 512], [3.5, -17.25, 11]] as const) {
                const page = makePage(source, x0, z0, size) as PageImage;
                const [lo, hi] = pageBox(bounds, source, x0, z0, size, pageHeightRange(source));
                expect(lo).toBeLessThanOrEqual(page.min);
                expect(hi).toBeGreaterThanOrEqual(page.max);
                // No looser than its blocks of sixteen samples make it.
                expect(lo).toBeGreaterThanOrEqual(0);
                expect(hi).toBeLessThanOrEqual(80);
            }
        });
    }

    it('follows an edit to the samples it is told changed', () => {
        const field = hills(65);
        const bounds = new FieldBounds(field);
        (field.data as Float32Array)[16 * 65 + 16] = 7;
        expect(bounds.over(10, 10, 20, 20)[1]).toBeLessThan(2);
        bounds.refresh(16, 16, 16, 16);
        // A sample on a seam between blocks is in each of them.
        for (const [x0, y0, x1, y1] of [[10, 10, 16, 16], [16, 16, 20, 20], [16, 10, 20, 16], [10, 16, 16, 20]] as const) {
            expect(bounds.over(x0, y0, x1, y1)[1]).toBe(7);
        }
        expect(bounds.over(33, 33, 40, 40)[1]).toBeLessThan(2);
    });
});

describe('a ground\'s layout of layers, as the shader\'s tables', () => {
    const target = (name: string, slot: number, materialIndex: number, blend: 'weight' | 'alpha' = 'weight'): TerrainPaintTarget =>
        ({ name, slot, materialIndex, blend, info: '', physicalMaterial: '', hardness: 0.5 });
    // What the shader does with the tables, written out.
    const through = (raw: readonly number[], t: ReturnType<typeof pageBakeLayout>): number[] => {
        const out = t.weightSlot.map(slot => slot < 0 ? 0 : raw[slot] ?? 0);
        const sum = out.reduce((a, b) => a + b, 0);
        if (sum > 0) out.forEach((v, i) => { out[i] = v / sum; });
        else if (t.background >= 0) out[t.background] = 1;
        for (let k = 0; k < 8; k++) {
            if (t.alphaSlot[k]! < 0) continue;
            const alpha = Math.min(Math.max(raw[t.alphaSlot[k]!] ?? 0, 0), 1);
            out.forEach((v, i) => { out[i] = i === t.alphaLayer[k] ? alpha : v * (1 - alpha); });
        }
        return out;
    };

    it('is off for a ground without one, whose rain is laid on its first two layers', () => {
        expect(pageBakeLayout(undefined)).toMatchObject({ on: false, seed: [1, 1, 1, 1], rainLaid: true });
    });

    it('carries stored channels to layers as the CPU does: weights shared, overlays laid over in order', () => {
        const layout = [target('rock', 2, 0), target('moss', 0, 1), target('road', 5, 2, 'alpha'), target('gone', 1, -1), target('snow', 3, 3), target('mud', 6, 4, 'alpha')];
        const tables = pageBakeLayout(layout);
        expect(tables).toMatchObject({ on: true, background: 0, seed: [1, 0, 1, 1], weightSlot: [2, 0, -1, 3, -1, -1, -1, -1], rainLaid: false });
        for (const raw of [[0.2, 0.9, 0.5, 0.1, 0, 0.4, 0.25, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 1, 1, 0], [1, 1, 1, 1, 1, 1, 1, 1]]) {
            const want = materialPaintWeights(raw, layout), got = through(raw, tables);
            for (let i = 0; i < 8; i++) expect(got[i]).toBeCloseTo(want[i]!, 12);
        }
        // The height-and-slope paint seeds the weighted channels it has, shared between them.
        const seeded = initialPaintWeights([0.4, 0.3, 0.2, 0.1], layout);
        const masked = [0.4, 0.3, 0.2, 0.1].map((v, i) => v * tables.seed[i]!), sum = masked.reduce((a, b) => a + b, 0);
        for (let i = 0; i < 4; i++) expect(masked[i]! / sum).toBeCloseTo(seeded[i]!, 12);
    });

    it('lays the rain where the first two stored channels are weighted layers', () => {
        expect(pageBakeLayout([target('grass', 0, 0), target('dirt', 1, 1)]).rainLaid).toBe(true);
        expect(pageBakeLayout([target('grass', 0, 0), target('dirt', 1, 1, 'alpha')]).rainLaid).toBe(false);
    });
});

describe('a slot held for a page being drawn', () => {
    it('is not drawn from until the page is claimed, and goes back if it never is', () => {
        const table = new PageTable(PAGE_SIDE * 2);
        expect(table.capacity).toBe(4);
        const slot = table.hold('0:0:0');
        expect(slot).not.toBeNull();
        expect(table.hold('0:0:0')).toBe(slot);
        expect(table.get('0:0:0')).toBeUndefined();
        expect(table.has('0:0:0')).toBe(true);
        expect(table.claim('0:0:0', 1, 2)).toMatchObject({ slot, min: 1, max: 2 });
        expect(table.size).toBe(1);

        const other = table.hold('0:1:0')!;
        table.release('0:1:0');
        expect(table.has('0:1:0')).toBe(false);
        expect(table.hold('0:2:0')).toBe(other);
    });

    it('is the page\'s own when the ground changed under it, and is never given to another', () => {
        const table = new PageTable(PAGE_SIDE * 2);
        const page = table.claim('0:0:0', 0, 1)!;
        table.markStale(() => true);
        expect(table.hold('0:0:0')).toBe(page.slot);
        expect(table.claim('0:0:0', 3, 4)).toBe(page);
        expect(table.isStale('0:0:0')).toBe(false);

        // Three more held: the atlas is full of pages drawn now and slots held, so there is none to give.
        table.touch('0:0:0');
        for (const key of ['a', 'b', 'c']) expect(table.hold(key)).not.toBeNull();
        expect(table.hold('d')).toBeNull();
        // The next frame the resident page is the least recently drawn, and gives its slot; the held ones never do.
        table.tick();
        expect(table.hold('d')).toBe(page.slot);
        expect(table.get('0:0:0')).toBeUndefined();
        table.tick();
        expect(table.hold('e')).toBeNull();
        table.clear();
        expect(table.has('a')).toBe(false);
        expect(table.hold('e')).not.toBeNull();
    });

    it('encodes over the range the ground has when it is asked', () => {
        const source = new FieldSource(hills(33), params, null, null, [-20, 60]);
        expect(pageBakeParams(0, 0, 32, source.bounds, pageHeightRange(source)).b.slice(2)).toEqual([-20, 80]);
    });
});

describe('how many pages a frame asks the GPU for', () => {
    it('grows while the frames that draw pages take no longer than the ones that draw none', () => {
        const pace = new PageDrawPace();
        expect(pace.frame(0, 0)).toBe(16);
        // Frames that asked for nothing say how long a frame is.
        for (let i = 0; i < 5; i++) pace.frame(16.7, 0);
        expect(pace.frame(17, 16)).toBe(24);
        expect(pace.frame(18, 24)).toBe(36);
        // A frame that asked for fewer than it could (there were no more to ask for) proves nothing.
        expect(pace.frame(17, 5)).toBe(36);
        let pages = 36;
        for (let i = 0; i < 12; i++) pages = pace.frame(17, pages);
        expect(pages).toBe(256);
    });

    it('halves when a frame runs long, and never goes under what a frame always could', () => {
        const pace = new PageDrawPace();
        for (let i = 0; i < 5; i++) pace.frame(16.7, 0);
        let pages = 16;
        for (let i = 0; i < 4; i++) pages = pace.frame(17, pages);
        expect(pages).toBe(81);
        expect(pace.frame(40, 81)).toBe(40);
        expect(pace.frame(33, 40)).toBe(20);
        expect(pace.frame(33, 20)).toBe(16);
        expect(pace.frame(33, 16)).toBe(16);
        // A game held to thirty frames a second: its quiet frames are that long too, and its pages are not blamed for it.
        const slow = new PageDrawPace();
        for (let i = 0; i < 5; i++) slow.frame(33.3, 0);
        expect(slow.frame(34, 16)).toBe(24);
    });
});
