// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  makehumanFetch.ts — MakeHuman's template on a machine that has none: fetched once, checked, and kept.
 *
 *        The people tools shape MakeHuman's base mesh by its targets and hang it on its rig. Those are assets of the MakeHuman
 *        project, released CC0, and are not in this repository. A machine with MPFB installed in Blender has them already
 *        (makehumanData.ts finds them there); any other fetches the part of MPFB's own source archive that is the data, at one
 *        named version, and keeps it in the machine's cache.
 *
 *        Only what is used is kept: the base mesh, the targets, and the game rig with its weights. What was fetched is checked
 *        against one digest of all of it, so a different archive under the same name is refused and not half-used.
 */
import { nodeBuiltin } from './nodeBuiltin';

/** The version of MPFB whose data this is written against. */
export const MAKEHUMAN_DATA_VERSION = '2.0.17';
export const MAKEHUMAN_DATA_URL = `https://codeload.github.com/makehumancommunity/mpfb2/tar.gz/refs/tags/v${MAKEHUMAN_DATA_VERSION}`;
/** One digest of every kept file's path and content: see {@link makeHumanDigest}. */
export const MAKEHUMAN_DATA_DIGEST = '32783238bb2e56fa5a5909b4b2f2b44876217d9bb64cd483c00c277e293c6362';

// Inside the archive, under its one top folder.
const DATA = 'src/mpfb/data/';

/** Whether a path under MPFB's data folder is one the people tools read. */
export function keptTemplateFile(path: string): boolean {
    if (path === '3dobjs/base.obj' || path === 'targets/target.json') return true;
    if (path === 'rigs/standard/rig.game_engine.json' || path === 'rigs/standard/weights.game_engine.json') return true;
    return path.startsWith('targets/') && (path.endsWith('.target.gz') || path.endsWith('.target'));
}

/** Where a fetched template is kept on this machine. */
export function makeHumanCache(): string {
    const base = process.platform === 'win32' ? process.env.LOCALAPPDATA ?? nodeBuiltin('node:path').join(nodeBuiltin('node:os').homedir(), 'AppData', 'Local')
        : process.platform === 'darwin' ? nodeBuiltin('node:path').join(nodeBuiltin('node:os').homedir(), 'Library', 'Caches')
        : process.env.XDG_CACHE_HOME ?? nodeBuiltin('node:path').join(nodeBuiltin('node:os').homedir(), '.cache');
    return nodeBuiltin('node:path').join(base, 'estella', 'makehuman', `mpfb-${MAKEHUMAN_DATA_VERSION}`);
}

/** Every kept file under @p root, as paths with forward slashes, sorted. */
function keptFiles(root: string): string[] {
    const out: string[] = [];
    const walk = (dir: string, prefix: string): void => {
        for (const entry of nodeBuiltin('node:fs').readdirSync(dir, { withFileTypes: true })) {
            const path = prefix + entry.name;
            if (entry.isDirectory()) walk(nodeBuiltin('node:path').join(dir, entry.name), `${path}/`);
            else if (keptTemplateFile(path)) out.push(path);
        }
    };
    walk(root, '');
    return out.sort();
}

/** One digest of a template folder: of each kept file's path and its own digest, in the order of their paths. */
export function makeHumanDigest(root: string): string {
    const all = nodeBuiltin('node:crypto').createHash('sha256');
    for (const path of keptFiles(root)) all.update(`${path}\0${nodeBuiltin('node:crypto').createHash('sha256').update(nodeBuiltin('node:fs').readFileSync(nodeBuiltin('node:path').join(root, path))).digest('hex')}\n`);
    return all.digest('hex');
}

/** The files of a tar archive, already unzipped, that @p keep names: each by its path and its bytes. */
export function* tarEntries(tar: Uint8Array, keep: (path: string) => boolean): Generator<{ path: string; bytes: Uint8Array }> {
    const text = (from: number, length: number): string => {
        let end = from;
        while (end < from + length && tar[end] !== 0) end++;
        return Buffer.from(tar.buffer, tar.byteOffset + from, end - from).toString('utf8');
    };
    let long: string | null = null;
    for (let at = 0; at + 512 <= tar.length;) {
        const name = text(at, 100);
        if (name === '') break;
        const size = parseInt(text(at + 124, 12).trim() || '0', 8);
        if (!Number.isFinite(size) || size < 0) throw new Error(`the archive is not a tar file: an entry at byte ${at} has no size`);
        const kind = String.fromCharCode(tar[at + 156]!);
        const body = at + 512;
        // A name too long for its header comes in an entry of its own before the file, or as a prefix kept apart in the header.
        const prefix = text(at + 345, 155);
        const path = long ?? (prefix ? `${prefix}/${name}` : name);
        long = null;
        if (kind === 'L') long = text(body, size);
        else if ((kind === '0' || kind === '\0') && keep(path)) yield { path, bytes: tar.subarray(body, body + size) };
        at = body + Math.ceil(size / 512) * 512;
    }
}

export interface FetchTemplateOptions {
    /** Told how far along it is: bytes received, and bytes in all where the server says. */
    onProgress?: (received: number, total: number | null) => void;
    /** Where to put it. Default {@link makeHumanCache}. */
    into?: string;
}

/**
 * Fetches MakeHuman's template into the machine's cache and answers where it is. Already there and whole, it is not fetched
 * again. Throws when the archive cannot be had, or is not the one this was written against: nothing is left behind then.
 */
export async function fetchMakeHumanData(options: FetchTemplateOptions = {}): Promise<string> {
    const into = options.into ?? makeHumanCache();
    if (nodeBuiltin('node:fs').existsSync(nodeBuiltin('node:path').join(into, '3dobjs', 'base.obj')) && makeHumanDigest(into) === MAKEHUMAN_DATA_DIGEST) return into;
    const answer = await fetch(MAKEHUMAN_DATA_URL);
    if (!answer.ok || !answer.body) throw new Error(`fetching MakeHuman's template: HTTP ${answer.status} from ${MAKEHUMAN_DATA_URL}`);
    const total = Number(answer.headers.get('content-length')) || null;
    const pieces: Uint8Array[] = [];
    let received = 0;
    const reader = answer.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pieces.push(value);
        received += value.length;
        options.onProgress?.(received, total);
    }
    const tar = nodeBuiltin('node:zlib').gunzipSync(Buffer.concat(pieces));
    // Unpacked beside where it will be, and moved there whole: a fetch cut short leaves nothing that looks like a template.
    const staging = `${into}.fetching`;
    nodeBuiltin('node:fs').rmSync(staging, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    let kept = 0;
    for (const entry of tarEntries(tar, (path) => { const at = path.indexOf(`/${DATA}`); return at >= 0 && keptTemplateFile(path.slice(at + 1 + DATA.length)); })) {
        const file = nodeBuiltin('node:path').join(staging, entry.path.slice(entry.path.indexOf(`/${DATA}`) + 1 + DATA.length));
        nodeBuiltin('node:fs').mkdirSync(nodeBuiltin('node:path').dirname(file), { recursive: true });
        nodeBuiltin('node:fs').writeFileSync(file, entry.bytes);
        kept++;
    }
    const digest = kept > 0 ? makeHumanDigest(staging) : '';
    if (digest !== MAKEHUMAN_DATA_DIGEST) {
        nodeBuiltin('node:fs').rmSync(staging, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        throw new Error(`what came from ${MAKEHUMAN_DATA_URL} is not MPFB ${MAKEHUMAN_DATA_VERSION}'s data (${kept} files, digest ${digest || 'none'}, wanted ${MAKEHUMAN_DATA_DIGEST}): not kept`);
    }
    nodeBuiltin('node:fs').rmSync(into, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    nodeBuiltin('node:fs').mkdirSync(nodeBuiltin('node:path').dirname(into), { recursive: true });
    nodeBuiltin('node:fs').renameSync(staging, into);
    return into;
}
