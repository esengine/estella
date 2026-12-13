// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { FieldBounds, PageDrawPace, TERRAIN_PAGE_BAKE_SHADER_TEMPLATE, packFieldTexels, pageBakeFits, pageBakeLayout, pageBox, pageOverride, writePageParams } from '../src/terrain/pageBake';
import { PAGE_SIDE, PATCH_CELLS, PageTable, makePage, pageAxisRuns, pageHeightRange, pageSampleStep, type PageImage } from '../src/terrain/pages';
import { FieldSource, ModifiedSource, flattenModifier, type TerrainModifier } from '../src/terrain/source';
import { initialPaintWeights, materialPaintWeights, type TerrainPaintTarget } from '../src/terrain/paintLayers';
import { withWgslTwin, wgslTwinProblem } from '../src/shaders/wgsl/twin';
import type { Heightfield } from '../src/terrain/heightfield';
import { GroundQuery, groundPaintAt } from '../src/terrain/groundQuery';
import { TerrainSurface } from '../src/terrain/surface';

function hills(n: number): Heightfield {
    const data = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        data[j * n + i] = 0.5 + 0.3 * Math.sin(i * 0.37) * Math.cos(j * 0.23) + 0.2 * Math.sin((i + j) * 0.11);
    }
    return { width: n, height: n, data };
}

const params = { sizeX: 256, sizeZ: 256, height: 80, rockSlope: 0.5, dirtHeight: 0.3, snowHeight: 0.8 };

it('uses the page paint slope at a snowy crest for live and worker queries', () => {
    const row = [0.7, 0.7, 1, 0.7, 0.7];
    const field = { width: row.length, height: 3, data: Float32Array.from([...row, ...row, ...row]) };
    const cell = 2;
    const source = new FieldSource(field, { ...params, cellSize: cell, sizeX: 16, sizeZ: 32, rockSlope: 0.35 }, null, null);
    const origin = { x: 5000, y: 80, z: -3000 };
    const live = new ModifiedSource(source, () => [], origin, cell);
    const surface = new TerrainSurface(live, cell);
    const page = makePage(live, 0, 0, cell * PATCH_CELLS) as PageImage;
    const paintAtCrest = Array.from(page.paint.subarray((PAGE_SIDE + 1) * 4, (PAGE_SIDE + 2) * 4));
    expect(paintAtCrest).toEqual([0, 0, 255, 0]);
    const hit = surface.sample(0, 0)!;
    expect(hit.normal[1]).toBeLessThan(0.25);
    expect(groundPaintAt(live, surface, origin, origin.x, origin.z)).toEqual([0, 0, 1, 0]);
    const worker = new GroundQuery({ origin, cell, source: { kind: 'field', data: source.toData() } });
    expect(worker.sampleAt(origin.x, origin.z)!.normal).toEqual(hit.normal);
    expect(worker.paintAt(origin.x, origin.z)).toEqual([0, 0, 1, 0]);
});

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
    it('finds where a CPU page extends past each terrain edge', () => {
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
            out.forEach((v, i) => { out[i] = v * (1 - alpha) + (i === t.alphaLayer[k] ? alpha : 0); });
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

    it('composites opacity-only paint over the first surface even if all storage slots are reserved', () => {
        for (const slot of [2, -1]) {
            const layout = [target('soil', slot, 0, 'alpha'), target('moss', 0, 1, 'alpha'), target('snow', 4, 4, 'alpha')];
            const tables = pageBakeLayout(layout);
            expect(tables.background).toBe(0);
            for (const raw of [[0, 0, 0, 0, 0], [1 / 255, 0, 0.25, 0, 0], [0.5, 0, 0.25, 0, 0.25], [0, 0, 0, 0, 1]]) {
                expect(through(raw, tables)).toEqual(materialPaintWeights(raw, layout));
            }
        }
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

    it('keeps a resident page pinned across frames until its redraw finishes or is released', () => {
        const table = new PageTable(PAGE_SIDE);
        const resident = table.claim('old', 1, 2)!;
        table.markStale(() => true);
        expect(table.hold('old')).toBe(resident.slot);
        table.tick();
        expect(table.hold('new')).toBeNull();
        expect(table.claim('new', 8, 9)).toBeNull();
        expect(table.get('old')).toBe(resident);

        table.release('old');
        expect(table.get('old')).toBe(resident);
        expect(table.hold('new')).toBe(resident.slot);
    });

    it('encodes over the range the ground has when it is asked', () => {
        const source = new FieldSource(hills(33), params, null, null, [-20, 60]);
    });
});

describe('how many pages a frame asks the GPU for', () => {
    it('grows while the frames that draw pages take no longer than the ones that draw none', () => {
        const pace = new PageDrawPace();
        expect(pace.frame(0, 0)).toBe(64);
        // Frames that asked for nothing say how long a frame is.
        for (let i = 0; i < 5; i++) pace.frame(16.7, 0);
        expect(pace.frame(17, 64)).toBe(96);
        expect(pace.frame(18, 96)).toBe(144);
        // A frame that asked for fewer than it could (there were no more to ask for) proves nothing.
        expect(pace.frame(17, 5)).toBe(144);
        let pages = 144;
        for (let i = 0; i < 4; i++) pages = pace.frame(17, pages);
        expect(pages).toBe(256);
    });

    it('halves when a frame runs long, and never goes under what a frame always could', () => {
        const pace = new PageDrawPace();
        for (let i = 0; i < 5; i++) pace.frame(16.7, 0);
        let pages = 64;
        for (let i = 0; i < 3; i++) pages = pace.frame(17, pages);
        expect(pages).toBe(216);
        expect(pace.frame(40, 216)).toBe(108);
        expect(pace.frame(33, 108)).toBe(64);
        expect(pace.frame(33, 64)).toBe(64);
        // A game held to thirty frames a second: its quiet frames are that long too, and its pages are not blamed for it.
        const slow = new PageDrawPace();
        for (let i = 0; i < 5; i++) slow.frame(33.3, 0);
        expect(slow.frame(34, 64)).toBe(96);
    });
});

describe('the samples of a page that a modifier owns', () => {
    const ground = (modifiers: TerrainModifier[], origin = { x: 0, y: 0, z: 0 }) =>
        new ModifiedSource(new FieldSource(hills(129), params, null, null), () => modifiers, origin, 2);
    const height = (texels: Uint8Array, i: number, j: number, [low, span]: readonly [number, number]) => {
        const at = (j * PAGE_SIDE + i) * 4;
        return texels[at + 3] ? low + (texels[at]! * 65536 + texels[at + 1]! * 256 + texels[at + 2]!) / 16777215 * span : null;
    };

    it('are none where no modifier reaches the page', () => {
        const source = ground([flattenModifier('plot', { type: 'circle', x: 100, z: 100, radius: 10 }, 30, 4)]);
        expect(pageOverride(source, -128, -128, 32, pageHeightRange(source))).toBeNull();
    });

    it('are the heights the ground answers, where the modifier can reach, and nothing elsewhere', () => {
        const source = ground([flattenModifier('plot', { type: 'circle', x: 16, z: 16, radius: 6 }, 30, 4)]);
        const range = pageHeightRange(source), step = pageSampleStep(32);
        const laid = pageOverride(source, 0, 0, 32, range)!;
        for (let j = 0; j < PAGE_SIDE; j++) for (let i = 0; i < PAGE_SIDE; i++) {
            const x = (i - 1) * step, z = (j - 1) * step;
            // The modifier's reach is its square, its edge included: the circle, its falloff, and the corners it never changes.
            const reached = Math.abs(x - 16) <= 10 && Math.abs(z - 16) <= 10;
            const got = height(laid.texels, i, j, range);
            if (!reached) expect(got).toBeNull();
            else expect(got).toBeCloseTo(source.height(x, z)!, 4);
        }
        // Level inside the circle; the box is of what was laid, the plot and the ground it blends back to.
        expect(height(laid.texels, 33, 33, range)).toBeCloseTo(30, 4);
        expect(laid.min).toBeLessThanOrEqual(30);
        expect(laid.max).toBeGreaterThanOrEqual(30);
    });

    it('gives a sample two pages share the same height in both, whichever page asks', () => {
        const source = ground([flattenModifier('road', { type: 'rect', x: 32, z: 20, halfX: 9, halfZ: 5, yaw: 0.4 }, 12, 6)], { x: 3, y: -5, z: -7 });
        const range = pageHeightRange(source);
        const left = pageOverride(source, 0, 0, 32, range)!, right = pageOverride(source, 32, 0, 32, range)!;
        const parent = pageOverride(source, 0, 0, 64, range)!;
        for (let j = 0; j < PAGE_SIDE; j++) {
            // The shared edge and the border either side of it.
            for (let d = 0; d < 3; d++) expect(height(left.texels, 64 + d, j, range)).toBe(height(right.texels, d, j, range));
        }
        for (let j = 1; j <= 65; j += 2) for (let i = 1; i <= 65; i += 2) {
            expect(height(left.texels, i, j, range)).toBe(height(parent.texels, 1 + (i - 1) / 2, 1 + (j - 1) / 2, range));
        }
    });

    it('holds a height past the ground\'s own range, which grows to take it', () => {
        const source = ground([flattenModifier('tower', { type: 'circle', x: 0, z: 0, radius: 8 }, 200, 0)]);
        const range = pageHeightRange(source);
        expect(range[0] + range[1]).toBe(200);
        const laid = pageOverride(source, -32, -32, 32, range)!;
        expect(height(laid.texels, 65, 65, range)).toBeCloseTo(200, 3);
        expect(laid.max).toBe(200);
    });

    it('uses one slope and layer blend where fine and coarse pages meet, including an edit outside the shared height sample', () => {
        const field = new FieldSource(hills(513), { ...params, cellSize: 1 }, null, null);
        const modifier = flattenModifier('edge', { type: 'circle', x: 31, z: 16, radius: 0.4 }, 0, 0);
        const edited = new ModifiedSource(field, () => [modifier], { x: 0, y: 0, z: 0 }, 1);
        const sample = (i: number, j: number) => (j * PAGE_SIDE + i) * 4;
        const fineAt = sample(65, 33), coarseAt = sample(1, 17);
        for (const source of [field, edited]) {
            const fine = makePage(source, 0, 0, 32) as PageImage;
            const coarse = makePage(source, 32, 0, 64) as PageImage;
            expect(fine.heights.slice(fineAt, fineAt + 4)).toEqual(coarse.heights.slice(coarseAt, coarseAt + 4));
            expect(fine.paint.slice(fineAt, fineAt + 4)).toEqual(coarse.paint.slice(coarseAt, coarseAt + 4));
        }
        const laid = pageOverride(edited, 32, 0, 64, pageHeightRange(edited))!;
        const normalAt = PAGE_SIDE * PAGE_SIDE * 4 + coarseAt;
        const coarse = makePage(edited, 32, 0, 64) as PageImage;
        expect(laid.texels[coarseAt + 3]).toBe(0);
        expect(laid.texels[normalAt + 3]).toBeGreaterThanOrEqual(128);
        expect(laid.texels.slice(normalAt, normalAt + 2)).toEqual(coarse.heights.slice(coarseAt + 2, coarseAt + 4));
        expect(coarse.heights.slice(coarseAt + 2, coarseAt + 4)).not.toEqual((makePage(field, 32, 0, 64) as PageImage).heights.slice(coarseAt + 2, coarseAt + 4));
    });
});

describe('what a slot of the atlas is told its page is', () => {
    it('packs a level-relative grid, with the same world-space samples across levels', () => {
        const bytes = new Uint8Array(48).fill(7), fine = { x0: -64, z0: 0, size: 32, level: 0, staged: 128 };
        writePageParams(bytes, 12, fine);
        writePageParams(bytes, 24, { ...fine, size: 64, level: 1, staged: 0 });
        const grid = (at: number) => bytes[at]! * 65536 + bytes[at + 1]! * 256 + bytes[at + 2]! - 8388608;
        expect([grid(12), grid(16)]).toEqual([-129, -1]);
        expect([bytes[15], bytes[19], bytes[31]]).toEqual([255, 0, 1]);
        expect(bytes[20]! + 256 * bytes[21]!).toBe(128);
        expect((grid(12) + 1) * pageSampleStep(32)).toBe((grid(24) + 1) * pageSampleStep(64));
        expect([...bytes.subarray(0, 12), ...bytes.subarray(36)].every(b => b === 7)).toBe(true);
    });
});
