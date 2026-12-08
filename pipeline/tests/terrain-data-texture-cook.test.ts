// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A texture a component reads as numbers ships as the numbers it holds, even while its Use still says Colour.
 *
 * A Terrain's splatmap keeps a layer's weight in each channel, the fourth (rock) 0 on open ground. Cooked as a picture, its clear
 * texels had their neighbours' colour filled in, and on the Terrain & Water example the sand of the whole beach but one square of it
 * turned to grass: the build changed the weights the ground is painted with.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cookAssets } from '../src/assets/cookAssets';
import { buildAddressableManifest } from '../src/assets/addressableManifest';
import { encodeRgbaPng } from '../src/assets/png';

const SPLAT = '71717171-7171-4171-8171-717171717171';
const PICTURE = '72727272-7272-4272-8272-727272727272';
const SCENE = '73737373-7373-4373-8373-737373737373';

/** 8 x 8, the left half solid red, the right half clear with green beneath it: what a splatmap's sand looks like with no rock. */
function halfClear(): Uint8Array {
    const rgba = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < 64; i++) {
        const right = i % 8 >= 4;
        rgba.set(right ? [20, 230, 0, 0] : [255, 0, 0, 255], i * 4);
    }
    return encodeRgbaPng(8, 8, rgba);
}

describe('a texture a component reads as numbers', () => {
    it('ships byte for byte while its Use is Colour, and says so; a picture beside it is still filled', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'estella-terrain-data-'));
        try {
            const write = (rel: string, type: string, uuid: string, body: Uint8Array | string): void => {
                const abs = path.join(root, rel);
                mkdirSync(path.dirname(abs), { recursive: true });
                writeFileSync(abs, body);
                writeFileSync(`${abs}.meta`, JSON.stringify({ uuid, version: '2.0', type, importer: {} }));
            };
            const png = halfClear();
            write('assets/splat.png', 'texture', SPLAT, png);
            write('assets/picture.png', 'texture', PICTURE, png);
            write('assets/main.esscene', 'scene', SCENE, JSON.stringify({
                version: '1.0', name: 'main', entities: [
                    { id: 1, name: 'Ground', parent: null, children: [], components: [{ type: 'Terrain', data: { splatmap: `@uuid:${SPLAT}` } }] },
                    { id: 2, name: 'Sign', parent: null, children: [], components: [{ type: 'Sprite', data: { texture: `@uuid:${PICTURE}` } }] },
                ],
            }));
            const result = await cookAssets(root, { entryScenes: ['assets/main.esscene'], outDir: 'out' });
            expect(result.failed).toEqual([]);
            expect(Buffer.from(readFileSync(path.join(result.outDir, 'assets/splat.png'))).equals(Buffer.from(png))).toBe(true);
            expect(result.warnings.some((w) => w.startsWith('assets/splat.png:') && w.includes('shipped as Data'))).toBe(true);
            const assets = JSON.parse(await buildAddressableManifest(result.outDir)).groups.main.assets;
            expect(assets[SPLAT].textureImport).toMatchObject({ use: 'data', srgb: false });
            expect(assets[PICTURE].textureImport?.use).toBeUndefined();
            // The same image as a picture keeps the fill that stops a dark fringe: only what a component reads as numbers is spared it.
            expect(Buffer.from(readFileSync(path.join(result.outDir, 'assets/picture.png'))).equals(Buffer.from(png))).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        }
    });
});
