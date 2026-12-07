// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  soundFontLibrary.ts — the SoundFonts a person can be asked to fetch, and the one place on a machine they are kept.
 *
 * The engine ships no recordings of instruments: a bank of them is tens of megabytes, and whose they are is the
 * project's to answer for. So a piece that wants a real piano has had to wait for someone to find a SoundFont and
 * put it in the project. This is the short list of ones that were read here, with what each holds, whose it is and
 * under what terms, pinned to one exact file: its address at a commit, its size and its SHA-256. A file that is not
 * that file is refused, so a moved or altered address costs a failed download and never another bank.
 *
 * Nothing here downloads unasked. {@link soundFontLibraryStatus} touches no network and says what fetching would
 * bring, which is what is put in front of the person; {@link fetchSoundFont} is called once they have said yes.
 *
 * A fetched bank is kept outside every project, once for the machine. A project takes out of it the instruments it
 * plays, as recordings (soundFont.ts), and holds those and no more.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { estellaDataDir } from '../../../build-tools/utils/nativeTemplate.js';
import { saveVerified } from '../fs/verifiedDownload';

export interface LibraryFont {
    /** What it is asked for by. */
    id: string;
    name: string;
    version: string;
    author: string;
    licence: string;
    /** The page a person reads about it on, which is what a credit names. */
    source: string;
    /** The file itself, at an address that cannot come to mean another file. */
    url: string;
    file: string;
    bytes: number;
    sha256: string;
    /** What is in it, for whoever is choosing. */
    holds: string;
    /** What its own licence says a game's author should know. */
    caution?: string;
}

export const SOUNDFONT_LIBRARY: readonly LibraryFont[] = [
    {
        id: 'generaluser-gs',
        name: 'GeneralUser GS',
        version: '2.0.3',
        author: 'S. Christian Collins',
        licence: 'GeneralUser GS License v2.0',
        source: 'https://www.schristiancollins.com/generaluser',
        url: 'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/684543d5e5efaef08d02be50dcda8d552478fa60/GeneralUser-GS.sf2',
        file: 'GeneralUser-GS.sf2',
        bytes: 32319396,
        sha256: '9575028c7a1f589f5770fccc8cff2734566af40cd26ed836944e9a5152688cfe',
        holds: 'a whole General MIDI set in one bank: pianos, electric pianos, organs, guitars, basses, solo and ensemble strings, brass, reeds, flutes, synths, a few instruments of other traditions (koto, shamisen, sitar, fiddle, shakuhachi) and drum kits',
        caution: 'its licence allows private and commercial music without restriction and says the bank may be used in software; its author also says he cannot vouch for where every recording in it first came from, which is for the author of a game that is sold to weigh',
    },
];

/** A folder or address that holds the files by name, in place of where each is pinned. For tests and a machine with no network. */
export const SOUNDFONTS_BASE_ENV = 'ESTELLA_SOUNDFONTS_BASE';
/** Where fetched SoundFonts are kept. */
export const SOUNDFONTS_STORE_ENV = 'ESTELLA_SOUNDFONTS_DIR';
const MARKER = '.estella-soundfont.json';

export function soundFontStoreDir(env: NodeJS.ProcessEnv = process.env): string {
    return env[SOUNDFONTS_STORE_ENV] || path.join(estellaDataDir(), 'soundfonts');
}

interface Where { store?: string; library?: readonly LibraryFont[] }

export function libraryFont(id: string, library: readonly LibraryFont[] = SOUNDFONT_LIBRARY): LibraryFont {
    const font = library.find((f) => f.id === id);
    if (!font) throw new Error(`there is no SoundFont "${id}" in the library; it has ${library.map((f) => `"${f.id}"`).join(', ')}`);
    return font;
}

const dirOf = (font: LibraryFont, store: string): string => path.join(store, font.id, font.version);

/** Where @p id is on this machine, or null: there, whole, and the file this engine pins. Looks only at the disk. */
export function soundFontFile(id: string, options: Where = {}): string | null {
    const font = libraryFont(id, options.library);
    const dir = dirOf(font, options.store ?? soundFontStoreDir());
    const file = path.join(dir, font.file);
    try {
        const marker = JSON.parse(readFileSync(path.join(dir, MARKER), 'utf8')) as { sha256?: string };
        return marker.sha256 === font.sha256 && statSync(file).size === font.bytes ? file : null;
    } catch {
        return null;
    }
}

export interface LibraryFontStatus {
    font: string;
    name: string;
    version: string;
    author: string;
    licence: string;
    source: string;
    megabytes: number;
    holds: string;
    caution?: string;
    /** Whether it is on this machine already, so that nothing need be fetched. */
    here: boolean;
}

const megabytes = (bytes: number): number => Math.round(bytes / 1e5) / 10;

/** Every SoundFont of the library, and whether each is here. Touches no network. */
export function soundFontLibraryStatus(options: Where = {}): LibraryFontStatus[] {
    return (options.library ?? SOUNDFONT_LIBRARY).map((f) => ({
        font: f.id, name: f.name, version: f.version, author: f.author, licence: f.licence, source: f.source, megabytes: megabytes(f.bytes), holds: f.holds,
        ...(f.caution ? { caution: f.caution } : {}),
        here: soundFontFile(f.id, options) !== null,
    }));
}

export interface FetchSoundFontResult { ok: boolean; file?: string; error?: string }

type Read = { ok: true; stream: AsyncIterable<Uint8Array> } | { ok: false; error: string };

async function open(font: LibraryFont, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Promise<Read> {
    const base = env[SOUNDFONTS_BASE_ENV]?.replace(/[\\/]+$/, '');
    if (base && !/^https?:\/\//.test(base)) {
        const file = path.join(base, font.file);
        if (!existsSync(file)) return { ok: false, error: `${file} does not exist` };
        const bytes = readFileSync(file);
        return { ok: true, stream: (async function* () { yield new Uint8Array(bytes); })() };
    }
    const res = await fetchImpl(base ? `${base}/${font.file}` : font.url);
    if (!res.ok || !res.body) return { ok: false, error: `HTTP ${res.status} for ${font.file}` };
    return { ok: true, stream: res.body as unknown as AsyncIterable<Uint8Array> };
}

/**
 * Fetch @p id, checked against its pin, into the store. One that is here already is answered without a fetch. Never
 * throws for a failed download: that is a message.
 */
export async function fetchSoundFont(id: string, options: Where & {
    env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; onProgress?: (p: { font: string; received: number; total: number }) => void;
} = {}): Promise<FetchSoundFontResult> {
    const font = libraryFont(id, options.library);
    const store = options.store ?? soundFontStoreDir(options.env);
    const already = soundFontFile(id, { store, library: options.library });
    if (already) return { ok: true, file: already };
    const staging = path.join(store, `.incoming-${randomUUID()}`);
    try {
        const read = await open(font, options.env ?? process.env, options.fetchImpl ?? fetch);
        if (!read.ok) return { ok: false, error: `download failed (${read.error})` };
        mkdirSync(staging, { recursive: true });
        const refused = await saveVerified(read.stream, path.join(staging, font.file), font, (received) => options.onProgress?.({ font: id, received, total: font.bytes }));
        if (refused) return { ok: false, error: refused.replace('the index says', 'it is pinned at') };
        writeFileSync(path.join(staging, MARKER), JSON.stringify({ font: id, version: font.version, sha256: font.sha256 }, null, 2));
        const dest = dirOf(font, store);
        rmSync(dest, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        mkdirSync(path.dirname(dest), { recursive: true });
        renameSync(staging, dest);
        return { ok: true, file: path.join(dest, font.file) };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
        rmSync(staging, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
}
