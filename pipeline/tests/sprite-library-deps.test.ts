// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A sprite library's textures travel with it: the scan finds them whether the library names them by path or by uuid, and the cook
 *        stages them and rewrites a relative path to the logical project path a cooked build resolves.
 */
import { afterEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scanAssetDatabase } from '../src/assets/assetDb';
import { cookAssets } from '../src/assets/cookAssets';

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) {
        if (path.dirname(path.resolve(root)) !== path.resolve(tmpdir())) throw new Error('Unexpected fixture root');
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

it('stages the textures a library names by relative path and by uuid, and rewrites the path to a logical one', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'estella-sprite-library-')); roots.push(root);
    const put = (file: string, uuid: string, type: string, data: string) => {
        const absolute = path.join(root, file);
        mkdirSync(path.dirname(absolute), { recursive: true });
        writeFileSync(absolute, data);
        writeFileSync(absolute + '.meta', JSON.stringify({ uuid, type, version: '2.0', importer: {} }));
    };
    put('assets/looks/outfits.esspritelib', 'library', 'sprite-library', JSON.stringify({ version: 1, categories: [
        { name: 'Outfit', labels: [
            { name: 'Red', texture: '../art/red.png' },
            { name: 'Blue', texture: '@uuid:blue', uvOffset: { x: 0, y: 0 }, uvScale: { x: 0.5, y: 1 } },
        ] },
    ], editorNote: '../art/unused.png' }));
    put('assets/art/red.png', 'red', 'texture', 'texture fixture red');
    put('assets/art/blue.png', 'blue', 'texture', 'texture fixture blue');
    put('assets/art/unused.png', 'unused', 'texture', 'texture fixture unused');
    put('main.esscene', 'scene', 'scene', JSON.stringify({ version: 4, entities: [{ id: 1, parent: null, children: [], components: [
        { type: 'Sprite', data: {} }, { type: 'SpriteResolver', data: { library: '@uuid:library', category: 'Outfit', label: 'Red' } },
    ] }] }));

    expect((await scanAssetDatabase(root, { write: false })).index.deps.library?.slice().sort()).toEqual(['blue', 'red']);
    const cooked = await cookAssets(root, { entryScenes: ['main.esscene'], outDir: 'build', contentAddressed: true });
    expect(cooked.ok, cooked.warnings.join('\n')).toBe(true);
    // The library and both textures it names come along; a note that merely looks like a path does not.
    expect(cooked.included.slice().sort()).toEqual(['blue', 'library', 'red', 'scene']);
    const manifest = JSON.parse(readFileSync(cooked.manifestPath!, 'utf8'));
    const staged = manifest.entries.find((row: { uuid: string }) => row.uuid === 'library');
    expect(JSON.parse(readFileSync(path.join(cooked.outDir, staged.path), 'utf8'))).toMatchObject({
        categories: [{ labels: [{ name: 'Red', texture: 'assets/art/red.png' }, { name: 'Blue', texture: '@uuid:blue' }] }], editorNote: '../art/unused.png',
    });
});
