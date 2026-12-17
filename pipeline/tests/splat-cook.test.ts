// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cookAssets } from '../src/assets/cookAssets';

interface AssetManifest { entries: { uuid: string; path: string }[] }

describe('a Gaussian splat in a build', () => {
    it.each(['person.splat', 'person.ply', 'person.spz'])('ships the %s a GaussianSplat names, by path or by uuid, as its own bytes', async (file) => {
        const r = mkdtempSync(path.join(tmpdir(), 'estella-cook-splat-'));
        try {
            const write = (rel: string, type: string, uuid: string, body: Buffer | string): void => {
                const abs = path.join(r, rel);
                mkdirSync(path.dirname(abs), { recursive: true });
                writeFileSync(abs, body);
                writeFileSync(`${abs}.meta`, JSON.stringify({ uuid, version: '2.0', type, importer: {} }));
            };
            const SPLAT = '99999999-9999-4999-8999-999999999991';
            const OTHER = '99999999-9999-4999-8999-999999999992';
            const bytes = Buffer.alloc(64, 7);
            write(`c/${file}`, 'splat', SPLAT, bytes);
            write('c/unused.splat', 'splat', OTHER, bytes);
            write('s/main.esscene', 'scene', '99999999-9999-4999-8999-999999999993', JSON.stringify({
                version: '1.0', name: 's', entities: [
                    { id: 1, name: 'A', parent: null, children: [], components: [{ type: 'GaussianSplat', data: { splat: `c/${file}` } }] },
                    { id: 2, name: 'B', parent: null, children: [], components: [{ type: 'GaussianSplat', data: { splat: `@uuid:${SPLAT}` } }] },
                ],
            }));
            const res = await cookAssets(r, { entryScenes: ['s/main.esscene'], outDir: 'out' });
            const m = JSON.parse(readFileSync(res.manifestPath!, 'utf8')) as AssetManifest;
            const shipped = m.entries.find((e) => e.uuid === SPLAT);
            expect(shipped?.path).toMatch(new RegExp(`${path.extname(file).replace('.', '\\.')}$`));
            expect(readFileSync(path.join(res.outDir, shipped!.path)).equals(bytes)).toBe(true);
            expect(m.entries.some((e) => e.uuid === OTHER)).toBe(false);
        } finally {
            rmSync(r, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        }
    }, 30_000);
});
