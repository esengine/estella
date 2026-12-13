// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { encodeRgbaPng } from '../src/assets/png';
import { bakeModel } from '../src/modeling/modelBake';
import { compareModelViews } from '../src/modeling/compareViews';

const source = { version: 1, steps: [{ op: 'box', size: [0.75, 1, 0.5], at: [0.25, 1, 0.25] }] };
const calibration = { origin: [10, 21, 35, 60], unitsPerPixel: 0.125 } as const;
const width = 72, height = 24;
const reference = { width, height, rgba: new Uint8Array(width * height * 4).fill(71) };
const pixel = (image: Uint8Array, x: number, y: number) => Array.from(image.subarray((width * y + x) * 4, (width * y + x + 1) * 4));
const paper = [71, 71, 71, 71];

describe('the measured outline of a model', () => {
    it('projects +X, +Z and -X to the right with one floor and scale, preserving all other pixels', () => {
        const { rgba, views } = compareModelViews(bakeModel(source), reference, calibration);
        const ranges = [[9, 15], [35, 39], [55, 61]] as const;
        expect(views.map(v => v.name)).toEqual(['front', 'side', 'back']);
        const expected = new Uint8Array(reference.rgba);
        views.forEach((view, i) => {
            const [left, right] = ranges[i]!;
            expect(view.bounds).toEqual({ left, right, top: 9, bottom: 17 });
            expect(view.clipped).toBe(false);
            expect(view.areaPixels).toBe((right - left) * 8);
            expect(view.outlinePixels).toBe(2 * (right - left + 6));
            for (let y = 9; y < 17; y++) for (let x = left; x < right; x++) {
                if (x === left || x === right - 1 || y === 9 || y === 16) expected.set([...view.color, 255], (y * width + x) * 4);
            }
        });
        expect(rgba).toEqual(expected);
        expect(reference.rgba.every(n => n === 71)).toBe(true);
    });

    it('round-trips measurements from a shifted turnaround without fitting the mesh to the image', () => {
        const model = bakeModel({ version: 1, steps: [{
            op: 'turnaround', origin: [10, 21, 35], unitsPerPixel: 0.125, sides: 16,
            rows: [[4, 8, 12, 32, 36], [14, 5, 15, 30, 41]],
        }] });
        const { views, rgba } = compareModelViews(model, reference, calibration);
        expect(views.map(v => v.bounds)).toEqual([
            { left: 5, top: 4, right: 15, bottom: 14 },
            { left: 30, top: 4, right: 41, bottom: 14 },
            { left: 55, top: 4, right: 65, bottom: 14 },
        ]);
        expect(pixel(rgba, 5, 4)).toEqual(paper);
        expect(pixel(rgba, 5, 13)).toEqual([...views[0]!.color, 255]);
        expect(pixel(rgba, 40, 13)).toEqual([...views[1]!.color, 255]);
    });

    it('hides occluded parts and shared edges in either order, while tracing an open hole', () => {
        const outer = { op: 'box', size: [8, 8, 8] };
        const hidden = { op: 'box', size: [4, 4, 2], at: [1, 0, -2] };
        const draw = (...steps: unknown[]) => compareModelViews(bakeModel({ version: 1, steps }), reference,
            { origin: [10, 12, 35, 60], unitsPerPixel: 1 });
        expect(draw(outer, hidden).rgba).toEqual(draw(outer).rgba);
        expect(draw(hidden, outer).rgba).toEqual(draw(outer).rgba);
        const frame = draw(
            ...[-3, 3].map(x => ({ op: 'box', size: [2, 8, 1], at: [x, 0, 0] })),
            ...[-3, 3].map(y => ({ op: 'box', size: [4, 2, 1], at: [0, y, 0] })),
        );
        expect(frame.views[0]!.areaPixels).toBe(48);
        expect(pixel(frame.rgba, 10, 12)).toEqual(paper);
        expect(pixel(frame.rgba, 7, 12)).toEqual([...frame.views[0]!.color, 255]);
        expect(pixel(frame.rgba, 7, 9)).toEqual(paper);
    });

    it('keeps subpixel bounds and avoids drawing a false edge at the image crop', () => {
        const { views, rgba } = compareModelViews(bakeModel(source), reference, { ...calibration, origin: [-1.25, 21, 35, 60] });
        expect(views[0]).toMatchObject({ clipped: true, bounds: { left: -2.25, right: 3.75 }, areaPixels: 32, outlinePixels: 14 });
        expect(pixel(rgba, 0, 12)).toEqual(paper);
        expect(pixel(rgba, 3, 12)).toEqual([...views[0]!.color, 255]);
    });

    it('rejects non-finite calibration, projection overflow and bad reference dimensions', () => {
        const model = bakeModel(source);
        for (const unitsPerPixel of [0, -1, Infinity, NaN, Number.MIN_VALUE]) {
            expect(() => compareModelViews(model, reference, { ...calibration, unitsPerPixel })).toThrow(/unitsPerPixel|projection/);
        }
        expect(() => compareModelViews(model, reference, { ...calibration, origin: [1, 2, 3, NaN] })).toThrow(/origin/);
        expect(() => compareModelViews(model, { ...reference, width: 1 }, calibration)).toThrow(/reference/);
    });

    it('writes only the requested overlay, reports bounds and refuses to overwrite the reference', () => {
        const dir = mkdtempSync(join(tmpdir(), 'estella-compare-'));
        try {
            const model = join(dir, 'part.esmodel'), drawing = join(dir, 'drawing.png'), out = join(dir, 'overlay.png');
            const cli = fileURLToPath(new URL('../bin/estella.mjs', import.meta.url));
            const execute = (dest: string, origin = '10,21,35,60') => spawnSync(process.execPath, [
                cli, 'compare-model', model, '--reference', drawing, '--out', dest, '--origin', origin, '--units-per-pixel', '0.125',
            ], { encoding: 'utf8' });
            const original = Buffer.from(encodeRgbaPng(width, height, reference.rgba));
            writeFileSync(model, JSON.stringify(source));
            writeFileSync(drawing, original);
            const result = execute(out);
            expect(result.status, result.stderr).toBe(0);
            const report = JSON.parse(result.stdout);
            expect(report.views[1].bounds).toEqual({ left: 35, right: 39, top: 9, bottom: 17 });
            const png = PNG.sync.read(readFileSync(out));
            expect(pixel(png.data, 35, 10)).toEqual([...report.views[1].color, 255]);
            expect(pixel(png.data, 36, 10)).toEqual(paper);
            expect(execute(out, '10,,35,60').status).toBe(2);
            expect(execute(out, '10,21,35').status).toBe(2);
            const pair = execute(out, '10,21,-,60');
            expect(pair.status, pair.stderr).toBe(0);
            expect(JSON.parse(pair.stdout).views.map((v: { name: string }) => v.name)).toEqual(['front', 'back']);
            expect(pixel(PNG.sync.read(readFileSync(out)).data, 35, 10)).toEqual(paper);
            expect(execute(out, '10,-,35,60').status).toBe(2);
            expect(execute(drawing).stderr).toMatch(/separate/);
            expect(readFileSync(drawing)).toEqual(original);
            expect(JSON.parse(readFileSync(model, 'utf8'))).toEqual(source);
        } finally {
            rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        }
    }, 30000);
});
