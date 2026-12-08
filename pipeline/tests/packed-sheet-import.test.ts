// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A packed sprite sheet (TexturePacker's JSON) comes in as its sprites: each back on its own canvas, upright, and a
 *        clip for each run of numbered names.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { importSourceFile } from '../src/assets/importSourceFile';
import { isPackedSheetHead, parsePackedSheet, sheetAnimations, sheetClip, spriteFileName, unpackSprite } from '../src/assets/packedSheetImport';

type Rgba = [number, number, number, number];

/** A page with one texel set per call: enough to say which way a sprite was turned. */
function page(width: number, height: number, texels: Array<[number, number, Rgba]>): PNG {
    const png = new PNG({ width, height });
    png.data.fill(0);
    for (const [x, y, c] of texels) png.data.set(c, (y * width + x) * 4);
    return png;
}
const at = (png: PNG, x: number, y: number) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4)];
const RED: Rgba = [255, 0, 0, 255], GREEN: Rgba = [0, 255, 0, 255], BLUE: Rgba = [0, 0, 255, 255];

describe('a packed sheet description', () => {
    it('is told from other JSON by how it opens', () => {
        expect(isPackedSheetHead('{"frames": {\n\n"a.png":\n{\n\t"frame": {"x":2,"y":2,"w":8,"h":8},')).toBe(true);
        expect(isPackedSheetHead('{ "frames": [ { "filename": "a", "frame": { "x": 0, "y": 0, "w": 1, "h": 1 } } ] }')).toBe(true);
        expect(isPackedSheetHead('{"skeleton":{"spine":"4.1"},"frames":{}}')).toBe(false);
        expect(isPackedSheetHead('{"frames": 12, "frame": {"x": 1}}')).toBe(false);
        expect(isPackedSheetHead('[{"frame": {"x": 1}}]')).toBe(false);
    });

    it('reads the keyed form and the list form alike', () => {
        const row = { frame: { x: 2, y: 4, w: 8, h: 6 }, rotated: true, trimmed: true,
            spriteSourceSize: { x: 3, y: 5, w: 8, h: 6 }, sourceSize: { w: 16, h: 20 }, pivot: { x: 0.5, y: 1 } };
        const keyed = parsePackedSheet(JSON.stringify({ frames: { 'a.png': row }, meta: { image: 'sheet.png', related_multi_packs: ['sheet-1.json'] } }));
        const listed = parsePackedSheet(JSON.stringify({ frames: [{ filename: 'a.png', ...row }], meta: { image: 'sheet.png', related_multi_packs: ['sheet-1.json'] } }));
        expect(keyed).toEqual(listed);
        expect(keyed.sprites[0]).toEqual({ name: 'a.png', frame: { x: 2, y: 4, w: 8, h: 6 }, rotated: true,
            placed: { x: 3, y: 5, w: 8, h: 6 }, source: { w: 16, h: 20 }, pivot: { x: 0.5, y: 1 } });
        expect(keyed.image).toBe('sheet.png');
        expect(keyed.related).toEqual(['sheet-1.json']);
    });

    it('takes an untrimmed sprite at the size of its frame', () => {
        const sheet = parsePackedSheet(JSON.stringify({ frames: { a: { frame: { x: 0, y: 0, w: 4, h: 3 } } } }));
        expect(sheet.sprites[0]).toMatchObject({ rotated: false, placed: { x: 0, y: 0, w: 4, h: 3 }, source: { w: 4, h: 3 } });
    });

    it('refuses what is not a sheet', () => {
        expect(() => parsePackedSheet('{"hp": 3}')).toThrow(/not a sprite sheet/);
        expect(() => parsePackedSheet('{')).toThrow(/not valid JSON/);
        expect(() => parsePackedSheet('{"frames": {"a": {}}}')).toThrow(/"a" has no frame/);
    });
});

describe('a sprite taken off its page', () => {
    it('stands where it stood in its source picture', () => {
        // A 3x2 sprite at (4, 1) on the page, cut from (5, 6) of a 12x10 picture.
        const sheet = page(16, 8, [[4, 1, RED], [6, 1, GREEN], [4, 2, BLUE]]);
        const out = PNG.sync.read(Buffer.from(unpackSprite(sheet, {
            name: 'a', frame: { x: 4, y: 1, w: 3, h: 2 }, rotated: false, placed: { x: 5, y: 6, w: 3, h: 2 }, source: { w: 12, h: 10 },
        })));
        expect([out.width, out.height]).toEqual([12, 10]);
        expect(at(out, 5, 6)).toEqual(RED);
        expect(at(out, 7, 6)).toEqual(GREEN);
        expect(at(out, 5, 7)).toEqual(BLUE);
        expect(at(out, 4, 6)[3]).toBe(0);
    });

    it('is stood upright again when the page holds it turned a quarter clockwise', () => {
        // The same 3x2 sprite, turned: the page holds 2 across and 3 down, and its top-left texel is the region's top-right.
        const sheet = page(16, 8, [[5, 1, RED], [5, 3, GREEN], [4, 1, BLUE]]);
        const out = PNG.sync.read(Buffer.from(unpackSprite(sheet, {
            name: 'a', frame: { x: 4, y: 1, w: 3, h: 2 }, rotated: true, placed: { x: 0, y: 0, w: 3, h: 2 }, source: { w: 3, h: 2 },
        })));
        expect([out.width, out.height]).toEqual([3, 2]);
        expect(at(out, 0, 0)).toEqual(RED);
        expect(at(out, 2, 0)).toEqual(GREEN);
        expect(at(out, 0, 1)).toEqual(BLUE);
    });

    it('says which sprite a page is too small for', () => {
        expect(() => unpackSprite(page(4, 4, []), {
            name: 'big', frame: { x: 2, y: 0, w: 2, h: 4 }, rotated: true, placed: { x: 0, y: 0, w: 2, h: 4 }, source: { w: 2, h: 4 },
        })).toThrow(/"big" lies outside the 4x4 page/);
    });
});

describe('the files of a sheet', () => {
    it('names a sprite by its name, with its folders and without the extension it had', () => {
        expect(spriteFileName('walk_01.png')).toBe('walk_01.png');
        expect(spriteFileName('hero/walk_01')).toBe('hero/walk_01.png');
        expect(spriteFileName('..\\hero\\run 1.jpg')).toBe('hero/run 1.png');
        expect(spriteFileName('a:b?.png')).toBe('a_b_.png');
        expect(spriteFileName('')).toBe('sprite.png');
    });

    const sprite = (name: string, pivot?: { x: number; y: number }) =>
        ({ name, frame: { x: 0, y: 0, w: 1, h: 1 }, rotated: false, placed: { x: 0, y: 0, w: 1, h: 1 }, source: { w: 1, h: 1 }, ...(pivot ? { pivot } : {}) });
    const sheetOf = (names: string[], animations: Array<{ name: string; frames: string[] }> = []) =>
        ({ sprites: names.map(name => sprite(name)), related: [], animations });

    it('makes a run of names that differ only in a number at the end, in the number\'s order', () => {
        const runs = sheetAnimations(sheetOf(['hero/walk_10.png', 'hero/walk_2.png', 'hero/walk_1.png', 'coin.png', 'idle-01', 'idle-02', 'boss1.png', '7.png', '8.png']));
        expect(runs).toEqual([
            { name: 'hero/walk', frames: ['hero/walk_1.png', 'hero/walk_2.png', 'hero/walk_10.png'] },
            { name: 'idle', frames: ['idle-01', 'idle-02'] },
        ]);
    });

    it('plays the runs the sheet declares, where it declares any', () => {
        const runs = sheetAnimations(sheetOf(['a1.png', 'a2.png', 'b.png'], [{ name: 'spin', frames: ['b.png', 'a2.png', 'gone.png'] }]));
        expect(runs).toEqual([{ name: 'spin', frames: ['b.png', 'a2.png'] }]);
    });

    it('writes a clip of whole images that sizes itself by its frames', () => {
        const sprites = new Map([['a1', sprite('a1')], ['a2', sprite('a2', { x: 0.5, y: 1 })]]);
        const clip = sheetClip({ name: 'a', frames: ['a1', 'a2'] }, sprites, name => `art/${name}.png`);
        expect(clip).toMatchObject({ type: 'animation-clip', loop: true, frameSizing: 'frame' });
        // The sheet's anchor is from the top; the engine's is from the bottom.
        expect(clip.frames).toEqual([{ texture: 'art/a1.png' }, { texture: 'art/a2.png', pivot: { x: 0.5, y: 0 } }]);
    });

    it('keeps what was set on a clip since, and follows the sheet only in which frames it plays', () => {
        const sprites = new Map(['a1', 'a2', 'a3'].map(name => [name, sprite(name)]));
        const edited = { version: '1.7', type: 'animation-clip' as const, fps: 24, loop: false, events: [{ frame: 1, name: 'step' }],
            frames: [{ texture: 'art/a1.png', duration: 0.5 }, { texture: 'art/a2.png' }] };
        const clip = sheetClip({ name: 'a', frames: ['a1', 'a3'] }, sprites, name => `art/${name}.png`, edited);
        expect(clip).toMatchObject({ fps: 24, loop: false, events: [{ frame: 1, name: 'step' }] });
        expect(clip.frames).toEqual([{ texture: 'art/a1.png', duration: 0.5 }, { texture: 'art/a3.png' }]);
    });
});

describe('importing a packed sheet into a project', () => {
    function project(): string {
        const root = mkdtempSync(path.join(tmpdir(), 'estella-sheet-'));
        mkdirSync(path.join(root, 'assets/art'), { recursive: true });
        const png = page(16, 8, [[0, 0, RED], [4, 0, GREEN], [8, 0, BLUE]]);
        writeFileSync(path.join(root, 'assets/art/hero.png'), PNG.sync.write(png));
        return root;
    }
    const cell = (x: number) => ({ frame: { x, y: 0, w: 4, h: 4 }, rotated: false, trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: 4, h: 4 }, sourceSize: { w: 4, h: 4 } });
    const write = (root: string, frames: Record<string, unknown>) =>
        writeFileSync(path.join(root, 'assets/art/hero.json'), JSON.stringify({ frames, meta: { image: 'hero.png' } }));
    const run = (root: string, file = 'assets/art/hero.json') =>
        importSourceFile({ root, destDir: 'assets/art', absSource: path.join(root, file) });
    const uuidOf = (root: string, rel: string) => JSON.parse(readFileSync(path.join(root, rel + '.meta'), 'utf8')).uuid as string;

    it('writes each sprite and each run into the folder a build packs', async () => {
        const root = project();
        try {
            write(root, { 'run_1.png': cell(0), 'run_2.png': cell(4), 'coin.png': cell(8) });
            const result = (await run(root))!;
            expect(result.warnings).toEqual([]);
            expect(result.products).toEqual([
                'assets/art/hero.atlas/run_1.png', 'assets/art/hero.atlas/run_2.png', 'assets/art/hero.atlas/coin.png',
                'assets/art/hero.atlas/run.esanim',
            ]);
            const coin = PNG.sync.read(readFileSync(path.join(root, 'assets/art/hero.atlas/coin.png')));
            expect([coin.width, coin.height, ...at(coin, 0, 0)]).toEqual([4, 4, ...BLUE]);
            const clip = JSON.parse(readFileSync(path.join(root, 'assets/art/hero.atlas/run.esanim'), 'utf8'));
            expect(clip.frames).toEqual([{ texture: 'assets/art/hero.atlas/run_1.png' }, { texture: 'assets/art/hero.atlas/run_2.png' }]);
            for (const file of result.products) expect(uuidOf(root, file), file).toMatch(/^[0-9a-f-]{36}$/);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });

    it('keeps every id and a clip\'s own settings when the sheet is imported again with a frame more', async () => {
        const root = project();
        try {
            write(root, { 'run_1.png': cell(0), 'run_2.png': cell(4) });
            const first = (await run(root))!;
            const ids = first.products.map(file => uuidOf(root, file));
            const clipFile = path.join(root, 'assets/art/hero.atlas/run.esanim');
            const clip = JSON.parse(readFileSync(clipFile, 'utf8'));
            clip.fps = 30;
            clip.frames[0].duration = 0.25;
            writeFileSync(clipFile, JSON.stringify(clip));

            write(root, { 'run_1.png': cell(0), 'run_2.png': cell(4), 'run_3.png': cell(8) });
            const second = (await run(root))!;
            expect(first.products.map(file => uuidOf(root, file))).toEqual(ids);
            expect(second.products).toContain('assets/art/hero.atlas/run_3.png');
            const again = JSON.parse(readFileSync(clipFile, 'utf8'));
            expect(again.fps).toBe(30);
            expect(again.frames).toEqual([
                { texture: 'assets/art/hero.atlas/run_1.png', duration: 0.25 },
                { texture: 'assets/art/hero.atlas/run_2.png' }, { texture: 'assets/art/hero.atlas/run_3.png' },
            ]);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });

    it('brings in the other pages of a pack that ran over one', async () => {
        const root = project();
        try {
            const dir = path.join(root, 'assets/art');
            writeFileSync(path.join(dir, 'pack-0.png'), PNG.sync.write(page(4, 4, [[0, 0, RED]])));
            writeFileSync(path.join(dir, 'pack-1.png'), PNG.sync.write(page(4, 4, [[0, 0, GREEN]])));
            const meta = (image: string) => ({ image, related_multi_packs: ['pack-0.json', 'pack-1.json', 'pack-2.json'] });
            writeFileSync(path.join(dir, 'pack-0.json'), JSON.stringify({ frames: { 'a.png': cell(0) }, meta: meta('pack-0.png') }));
            writeFileSync(path.join(dir, 'pack-1.json'), JSON.stringify({ frames: { 'b.png': cell(0) }, meta: meta('pack-1.png') }));
            const result = (await run(root, 'assets/art/pack-0.json'))!;
            expect(result.products).toEqual(['assets/art/pack.atlas/a.png', 'assets/art/pack.atlas/b.png']);
            expect(result.warnings).toEqual([expect.stringContaining('pack-2.json')]);
            expect(at(PNG.sync.read(readFileSync(path.join(dir, 'pack.atlas/b.png'))), 0, 0)).toEqual(GREEN);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });

    it('leaves any other JSON alone, and says what is missing from a sheet', async () => {
        const root = project();
        try {
            writeFileSync(path.join(root, 'assets/art/levels.json'), JSON.stringify({ levels: [{ frames: 3 }] }));
            expect(await run(root, 'assets/art/levels.json')).toBeNull();
            expect(existsSync(path.join(root, 'assets/art/levels.atlas'))).toBe(false);
            writeFileSync(path.join(root, 'assets/art/lost.json'), JSON.stringify({ frames: { a: cell(0) }, meta: { image: 'lost.png' } }));
            await expect(run(root, 'assets/art/lost.json')).rejects.toThrow(/lost\.png, which is not beside it/);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });
});
