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
import { isPackedSheetHead, parsePackedSheet, parsePackedSheetFile, parsePackedSheetPages, settleSheet, sheetAnimations, sheetClip, spriteFileName, unpackSprite } from '../src/assets/packedSheetImport';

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

    it('reads every page of the form Phaser 3 takes, each with its own image', () => {
        const row = (filename: string) => ({ filename, rotated: false, trimmed: false, sourceSize: { w: 4, h: 4 },
            spriteSourceSize: { x: 0, y: 0, w: 4, h: 4 }, frame: { x: 0, y: 0, w: 4, h: 4 } });
        const text = JSON.stringify({ textures: [
            { image: 'sheet-0.png', format: 'RGBA8888', size: { w: 4, h: 4 }, scale: 1, frames: [row('a.png')] },
            { image: 'sheet-1.png', format: 'RGBA8888', size: { w: 4, h: 4 }, scale: 1, frames: [row('b.png')] },
        ], meta: { app: 'https://www.codeandweb.com/texturepacker', version: '3.0' } }, null, '	');
        expect(isPackedSheetHead(text.slice(0, 4096))).toBe(true);
        const pages = parsePackedSheetPages('sheet.json', text);
        expect(pages.map(page => [page.image, page.sprites.map(sprite => sprite.name)])).toEqual([['sheet-0.png', ['a.png']], ['sheet-1.png', ['b.png']]]);
        // Any other description is one page.
        expect(parsePackedSheetPages('one.json', JSON.stringify({ frames: { a: { frame: { x: 0, y: 0, w: 1, h: 1 } } } }))).toHaveLength(1);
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

describe('a cocos2d property list', () => {
    const plist = (frames: string, metadata: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple Computer//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>frames</key><dict>${frames}</dict><key>metadata</key><dict>${metadata}</dict></dict></plist>`;

    it('is told from other property lists by its frames', () => {
        expect(isPackedSheetHead(plist('', ''), 'hero.plist')).toBe(true);
        expect(isPackedSheetHead('<?xml version="1.0"?><plist version="1.0"><dict><key>angle</key><real>0</real></dict></plist>', 'fire.plist')).toBe(false);
        expect(isPackedSheetHead('anything', 'hero.tpsheet')).toBe(true);
        expect(isPackedSheetHead('{"frames": {"a": {"frame": {"x": 0', 'hero.txt')).toBe(false);
    });

    it('reads the shape with a frame, an offset and a source rectangle', () => {
        const sheet = parsePackedSheetFile('hero.plist', plist(`
            <key>walk &amp; run.png</key><dict>
                <key>frame</key><string>{{2,4},{8,6}}</string><key>offset</key><string>{-1,2}</string>
                <key>rotated</key><true/><key>sourceColorRect</key><string>{{3,5},{8,6}}</string>
                <key>sourceSize</key><string>{16,20}</string>
            </dict>`, '<key>format</key><integer>2</integer><key>realTextureFileName</key><string>hero.png</string><key>textureFileName</key><string>hero.pvr</string>'));
        expect(sheet.image).toBe('hero.png');
        expect(sheet.sprites).toEqual([{ name: 'walk & run.png', frame: { x: 2, y: 4, w: 8, h: 6 }, rotated: true,
            placed: { x: 3, y: 5, w: 8, h: 6 }, source: { w: 16, h: 20 } }]);
    });

    it('reads the shape with a texture rectangle, and places the sprite by how far its centre moved, up being positive', () => {
        const sheet = parsePackedSheetFile('hero.plist', plist(`
            <key>a.png</key><dict>
                <key>aliases</key><array/><key>anchor</key><string>{0.5,0}</string>
                <key>spriteOffset</key><string>{-1,2}</string><key>spriteSize</key><string>{8,6}</string>
                <key>spriteSourceSize</key><string>{16,20}</string><key>textureRect</key><string>{{2,4},{8,6}}</string>
                <key>textureRotated</key><false/>
            </dict>`, '<key>format</key><integer>3</integer><key>textureFileName</key><string>hero.png</string>'));
        // (16 - 8) / 2 - 1 = 3 from the left; (20 - 6) / 2 - 2 = 5 from the top. The anchor is from the bottom; a pivot here is from the top.
        expect(sheet.sprites).toEqual([{ name: 'a.png', frame: { x: 2, y: 4, w: 8, h: 6 }, rotated: false,
            placed: { x: 3, y: 5, w: 8, h: 6 }, source: { w: 16, h: 20 }, pivot: { x: 0.5, y: 1 } }]);
    });

    it('reads the oldest shape, one number to a key', () => {
        const sheet = parsePackedSheetFile('old.plist', plist(`
            <key>a</key><dict><key>x</key><integer>2</integer><key>y</key><integer>4</integer>
                <key>width</key><integer>8</integer><key>height</key><integer>6</integer>
                <key>offsetX</key><real>0</real><key>offsetY</key><real>0</real>
                <key>originalWidth</key><integer>10</integer><key>originalHeight</key><integer>6</integer></dict>`, ''));
        expect(sheet.sprites[0]).toMatchObject({ frame: { x: 2, y: 4, w: 8, h: 6 }, placed: { x: 1, y: 0 }, source: { w: 10, h: 6 }, rotated: false });
    });

    it('refuses a property list that is not a sheet', () => {
        expect(() => parsePackedSheetFile('fire.plist', '<plist version="1.0"><dict><key>angle</key><real>0</real></dict></plist>')).toThrow(/not a sprite sheet/);
    });
});

describe('a sheet written for Unity', () => {
    const text = [
        '#', '# Sprite sheet data for Unity.', '#',
        ':format=40300', ':texture=hero.png', ':size=64x32', ':pivotpoints=enabled', ':borders=disabled', '',
        'walk_1;2;4;8;6; 0.5;0; 0;0;0;0', 'coin;20;0;4;4; 0.5;0.5; 0;0;0;0', '',
    ].join('\n');

    it('measures a sprite from the bottom of the page and keeps its pivot', () => {
        const sheet = parsePackedSheetFile('hero.tpsheet', text);
        expect(sheet.image).toBe('hero.png');
        // 4 up from the bottom of a page 32 high, 6 tall: its top is 22 down.
        expect(sheet.sprites).toEqual([
            { name: 'walk_1', frame: { x: 2, y: 22, w: 8, h: 6 }, rotated: false, placed: { x: 0, y: 0, w: 8, h: 6 }, source: { w: 8, h: 6 }, pivot: { x: 0.5, y: 1 } },
            { name: 'coin', frame: { x: 20, y: 28, w: 4, h: 4 }, rotated: false, placed: { x: 0, y: 0, w: 4, h: 4 }, source: { w: 4, h: 4 }, pivot: { x: 0.5, y: 0.5 } },
        ]);
    });

    it('takes the page\'s height from the image where the sheet does not give it', () => {
        const sheet = settleSheet(parsePackedSheetFile('hero.tpsheet', text.replace(':size=64x32\n', '')), 32);
        expect(sheet.sprites.map(sprite => sprite.frame.y)).toEqual([22, 28]);
    });

    it('gives a name back the characters the exporter wrote as codes', () => {
        const sheet = parsePackedSheetFile('a.tpsheet', [':size=8x8', '50%25 off%3B a%3Ab %23 1;0;0;4;4; 0.5;0.5; 0;0;0;0', ''].join('\n'));
        expect(sheet.sprites[0].name).toBe('50% off; a:b # 1');
    });

    it('refuses a sheet with no sprites', () => {
        expect(() => parsePackedSheetFile('none.tpsheet', '# nothing\n:format=40300\n')).toThrow(/lists no sprites/);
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

    it('takes a .tpsheet and a .plist apart the same way', async () => {
        const root = project();
        try {
            const dir = path.join(root, 'assets/art');
            // hero.png is 16x8 with red at (0,0), green at (4,0), blue at (8,0): from the bottom those rows start 4 up.
            writeFileSync(path.join(dir, 'hero.tpsheet'), ':format=40300\n:texture=hero.png\n:size=16x8\n\nrun_1;0;4;4;4; 0.5;0; 0;0;0;0\nrun_2;4;4;4;4; 0.5;0; 0;0;0;0\n');
            const unity = (await run(root, 'assets/art/hero.tpsheet'))!;
            expect(unity.products).toEqual(['assets/art/hero.atlas/run_1.png', 'assets/art/hero.atlas/run_2.png', 'assets/art/hero.atlas/run.esanim']);
            expect(at(PNG.sync.read(readFileSync(path.join(dir, 'hero.atlas/run_2.png'))), 0, 0)).toEqual(GREEN);
            const clip = JSON.parse(readFileSync(path.join(dir, 'hero.atlas/run.esanim'), 'utf8'));
            expect(clip.frames[0]).toEqual({ texture: 'assets/art/hero.atlas/run_1.png', pivot: { x: 0.5, y: 0 } });

            writeFileSync(path.join(dir, 'cocos.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>frames</key><dict>
                <key>gem.png</key><dict><key>frame</key><string>{{8,0},{4,4}}</string><key>offset</key><string>{0,0}</string>
                <key>rotated</key><false/><key>sourceColorRect</key><string>{{0,0},{4,4}}</string><key>sourceSize</key><string>{4,4}</string></dict>
                </dict><key>metadata</key><dict><key>textureFileName</key><string>hero.png</string></dict></dict></plist>`);
            const cocos = (await run(root, 'assets/art/cocos.plist'))!;
            expect(cocos.products).toEqual(['assets/art/cocos.atlas/gem.png']);
            expect(at(PNG.sync.read(readFileSync(path.join(dir, 'cocos.atlas/gem.png'))), 0, 0)).toEqual(BLUE);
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
