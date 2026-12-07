// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The SoundFonts a person can be asked to fetch: what is said of one before anything is fetched, that only the pinned
 * file is ever kept, and the credit its instruments carry into a project. No test here touches the network.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fetchSoundFont, libraryFont, soundFontFile, soundFontLibraryStatus, SOUNDFONT_LIBRARY, type LibraryFont } from '../src/music/soundFontLibrary';
import { creditOf, licenceWarnings, soundFontCredit, upsertCredit } from '../src/sound/credits';

const root = mkdtempSync(path.join(tmpdir(), 'es-soundfonts-'));
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const BANK = new Uint8Array(4096).map((_, i) => (i * 31) & 255);
const font = (over: Partial<LibraryFont> = {}): LibraryFont => ({
    id: 'check-bank', name: 'Check Bank', version: '1.0', author: 'Nobody', licence: 'CC0 1.0', source: 'https://example.invalid/bank',
    url: 'https://example.invalid/bank.sf2', file: 'bank.sf2', bytes: BANK.length, sha256: createHash('sha256').update(BANK).digest('hex'),
    holds: 'one piano', ...over,
});
/** A folder that holds the file, as a mirror would, and an empty store beside it. */
function place(bytes: Uint8Array = BANK): { store: string; env: NodeJS.ProcessEnv } {
    const dir = mkdtempSync(path.join(root, 'case-'));
    writeFileSync(path.join(dir, 'bank.sf2'), bytes);
    return { store: path.join(dir, 'store'), env: { ESTELLA_SOUNDFONTS_BASE: dir } as NodeJS.ProcessEnv };
}

describe('the library as shipped', () => {
    it('pins every SoundFont to one file: an address at a commit, a size and a SHA-256', () => {
        expect(SOUNDFONT_LIBRARY.length).toBeGreaterThan(0);
        for (const f of SOUNDFONT_LIBRARY) {
            expect(f.id).toMatch(/^[a-z0-9-]+$/);
            expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
            expect(f.bytes).toBeGreaterThan(0);
            // A branch name in the address would let the file change under the pin, and every fetch then fail.
            expect(f.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[0-9a-f]{40}\//);
            expect(f.url.endsWith(`/${f.file}`)).toBe(true);
            for (const said of [f.name, f.version, f.author, f.licence, f.source, f.holds]) expect(said.trim()).not.toBe('');
        }
        expect(new Set(SOUNDFONT_LIBRARY.map((f) => f.id)).size).toBe(SOUNDFONT_LIBRARY.length);
    });

    it('says which ones there are when asked for one there is not', () => {
        expect(() => libraryFont('nothing')).toThrow(/no SoundFont "nothing" in the library; it has "generaluser-gs"/);
    });
});

describe('before anything is fetched', () => {
    it('says what fetching would bring and that it is not here, without a network', () => {
        const { store } = place();
        const status = soundFontLibraryStatus({ store, library: [font({ caution: 'read it' })] });
        expect(status).toEqual([{ font: 'check-bank', name: 'Check Bank', version: '1.0', author: 'Nobody', licence: 'CC0 1.0', source: 'https://example.invalid/bank', megabytes: 0, holds: 'one piano', caution: 'read it', here: false }]);
        expect(existsSync(store)).toBe(false);
    });
});

describe('fetching', () => {
    it('keeps the pinned file, says it is here, and does not fetch it twice', async () => {
        const { store, env } = place();
        const library = [font()];
        const seen: number[] = [];
        const got = await fetchSoundFont('check-bank', { store, env, library, onProgress: (p) => seen.push(p.received / p.total) });
        expect(got.ok).toBe(true);
        expect(new Uint8Array(readFileSync(got.file!))).toEqual(BANK);
        expect(seen.at(-1)).toBe(1);
        expect(soundFontFile('check-bank', { store, library })).toBe(got.file);
        expect(soundFontLibraryStatus({ store, library })[0]!.here).toBe(true);
        // With nowhere to fetch from, a second call is answered from the disk.
        const again = await fetchSoundFont('check-bank', { store, env: { ESTELLA_SOUNDFONTS_BASE: path.join(root, 'gone') } as NodeJS.ProcessEnv, library });
        expect(again).toEqual({ ok: true, file: got.file });
    });

    it('refuses a file that is not the one pinned and leaves nothing behind', async () => {
        const altered = BANK.slice();
        altered[100]! ^= 1;
        const { store, env } = place(altered);
        const library = [font()];
        const got = await fetchSoundFont('check-bank', { store, env, library });
        expect(got.ok).toBe(false);
        expect(got.error).toMatch(/checksum mismatch/);
        expect(soundFontFile('check-bank', { store, library })).toBeNull();
        expect(existsSync(store) ? readdirSync(store) : []).toEqual([]);

        const short = place(BANK.subarray(0, 100));
        const cut = await fetchSoundFont('check-bank', { store: short.store, env: short.env, library });
        expect(cut.error).toMatch(/download is 100 bytes, it is pinned at 4096/);
    });

    it('asks the pinned address and reports what it answered', async () => {
        const { store } = place();
        const asked: string[] = [];
        const fetchImpl = (async (url: string) => { asked.push(url); return { ok: false, status: 404, body: null }; }) as unknown as typeof fetch;
        const got = await fetchSoundFont('check-bank', { store, env: {} as NodeJS.ProcessEnv, library: [font()], fetchImpl });
        expect(asked).toEqual(['https://example.invalid/bank.sf2']);
        expect(got).toEqual({ ok: false, error: 'download failed (HTTP 404 for bank.sf2)' });
    });

    it('does not take a file of the right size for the pinned one once its pin has moved', async () => {
        const { store, env } = place();
        await fetchSoundFont('check-bank', { store, env, library: [font()] });
        expect(soundFontFile('check-bank', { store, library: [font({ sha256: 'f'.repeat(64) })] })).toBeNull();
    });
});

describe('the credit an instrument carries into a project', () => {
    it('is one row for its folder, with whose it is and under what terms', () => {
        const row = soundFontCredit(libraryFont('generaluser-gs'), 'Grand Piano', 'assets/samples/piano/', 17);
        const md = upsertCredit(null, row);
        expect(creditOf(md, 'assets/samples/piano/*.wav')).toEqual([
            '`assets/samples/piano/*.wav`', 'Grand Piano (GeneralUser GS 2.0.3)', 'S. Christian Collins', 'https://www.schristiancollins.com/generaluser',
            'GeneralUser GS License v2.0', '17 recordings taken out of the SoundFont as they are',
        ]);
        expect(licenceWarnings(row.licence)).toEqual([]);
        // Taken out again, the row is the same row.
        expect(upsertCredit(md, row)).toBe(md);
    });
});
