// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The build ships the outline a whole-picture sprite is drawn as (tightOutline.ts) in a picture's import settings:
 *        for a sprite's picture with clear corners, not for one with none, not for data, and the runtime reads it back.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cookAssets, type CookManifest } from '../src/assets/cookAssets';
import { encodeRgbaPng } from '../src/assets/png';
import { textureImportSettingsFrom } from '../../sdk/src/asset/textureImportSettings';

/** A size x size PNG drawn where `drawn(x, y)` (y from the top). */
function png(size: number, drawn: (x: number, y: number) => boolean): Uint8Array {
    const rgba = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        if (!drawn(x, y)) continue;
        rgba.set([200, 120, 60, 255], (y * size + x) * 4);
    }
    return encodeRgbaPng(size, size, rgba);
}

describe('the build ships a sprite picture\'s outline', () => {
    it('for a picture with clear corners, not for a full one or one read as data', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'estella-cook-outline-'));
        const pictures = {
            disc: { uuid: '10000000-0000-4000-8000-000000000001', bytes: png(128, (x, y) => (x - 63.5) ** 2 + (y - 63.5) ** 2 < 36 ** 2), importer: {} },
            full: { uuid: '10000000-0000-4000-8000-000000000002', bytes: png(64, () => true), importer: {} },
            data: { uuid: '10000000-0000-4000-8000-000000000003', bytes: png(128, (x, y) => (x - 63.5) ** 2 + (y - 63.5) ** 2 < 36 ** 2), importer: { use: 'data' } },
        };
        const scene = 'assets/main.esscene';
        try {
            mkdirSync(path.join(root, 'assets'));
            writeFileSync(path.join(root, 'project.esproject'), JSON.stringify({ formatVersion: '1', name: 'Outline', defaultScene: scene }));
            const entities = Object.values(pictures).map((p, i) => ({
                id: i + 1, name: `S${i}`, parent: null, children: [],
                components: [{ type: 'Sprite', data: { texture: `@uuid:${p.uuid}` } }],
            }));
            writeFileSync(path.join(root, scene), JSON.stringify({ version: 4, name: 'main', entities }));
            writeFileSync(path.join(root, `${scene}.meta`), JSON.stringify({ uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', version: '2.0', type: 'scene', importer: {} }));
            for (const [name, p] of Object.entries(pictures)) {
                const file = path.join(root, 'assets', `${name}.png`);
                writeFileSync(file, p.bytes);
                writeFileSync(`${file}.meta`, JSON.stringify({ uuid: p.uuid, version: '2.0', type: 'texture', importer: p.importer }));
            }
            const result = await cookAssets(root, { entryScenes: [scene], outDir: 'build/cooked' });
            expect(result.failed).toEqual([]);
            const manifest = JSON.parse(readFileSync(result.manifestPath!, 'utf8')) as CookManifest;
            const importer = (uuid: string) => manifest.entries.find((e) => e.uuid === uuid)?.importer as Record<string, unknown> | undefined;

            const outline = importer(pictures.disc.uuid)?.outline as number[];
            expect(outline.length % 2).toBe(0);
            expect(outline.length / 2).toBeGreaterThanOrEqual(3);
            expect(outline.length / 2).toBeLessThanOrEqual(12);
            // What the runtime reads it as: the same corners, so the sprite is drawn as them.
            expect(textureImportSettingsFrom(importer(pictures.disc.uuid))?.outline).toEqual(outline);
            expect(importer(pictures.full.uuid)?.outline).toBeUndefined();
            expect(importer(pictures.data.uuid)?.outline).toBeUndefined();
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });
});
