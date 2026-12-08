// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** MakeHuman's template fetched for a machine that has none: which files are kept, how an archive is read, and how a folder is checked. */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { MAKEHUMAN_DATA_DIGEST, MAKEHUMAN_DATA_URL, MAKEHUMAN_DATA_VERSION, keptTemplateFile, makeHumanCache, makeHumanDigest, tarEntries } from '../src/people/makehumanFetch';
import { findMakeHumanData } from '../src/people/makehumanData';

/** A tar archive of files, as the format lays them out: a header of 512 bytes, the bytes, and padding to the next 512. */
function tar(files: [string, string][]): Uint8Array {
    const blocks: Buffer[] = [];
    const header = (name: string, size: number, kind: string): Buffer => {
        const h = Buffer.alloc(512);
        h.write(name, 0, 100, 'utf8');
        h.write(size.toString(8).padStart(11, '0'), 124, 12, 'utf8');
        h.write(kind, 156, 1, 'utf8');
        return h;
    };
    const body = (text: string): Buffer => { const b = Buffer.from(text, 'utf8'); return Buffer.concat([b, Buffer.alloc((512 - b.length % 512) % 512)]); };
    for (const [name, text] of files) {
        // A name over a hundred bytes goes in an entry of its own before the file.
        if (Buffer.byteLength(name) > 100) blocks.push(header('././@LongLink', Buffer.byteLength(name) + 1, 'L'), body(`${name}\0`));
        blocks.push(header(name.slice(0, 100), Buffer.byteLength(text), '0'), body(text));
    }
    blocks.push(Buffer.alloc(1024));
    return Buffer.concat(blocks);
}

describe('fetching MakeHuman\'s template', () => {
    it('keeps the base mesh, the targets and the game rig, and nothing else of the data', () => {
        for (const path of ['3dobjs/base.obj', 'targets/target.json', 'targets/nose/nose-hump-incr.target.gz', 'targets/macrodetails/universal-female-young.target', 'rigs/standard/rig.game_engine.json', 'rigs/standard/weights.game_engine.json']) expect(keptTemplateFile(path)).toBe(true);
        for (const path of ['targets/_images/nose.png', 'rigs/standard/rig.mixamo.json', 'rigs/rigify/rig.human.json', 'textures/skin.png', 'node_trees/a.json', 'targets']) expect(keptTemplateFile(path)).toBe(false);
    });

    it('reads the files it is asked for out of an archive, long names and all', () => {
        const long = `mpfb2-2.0.17/src/mpfb/data/targets/${'a'.repeat(90)}/deep.target.gz`;
        const archive = tar([['mpfb2-2.0.17/README.md', 'read me'], ['mpfb2-2.0.17/src/mpfb/data/3dobjs/base.obj', 'v 0 0 0\n'], [long, 'x'.repeat(700)], ['mpfb2-2.0.17/src/mpfb/__init__.py', 'code']]);
        const got = [...tarEntries(archive, (path) => path.includes('/src/mpfb/data/'))].map((e) => [e.path, Buffer.from(e.bytes).toString('utf8')]);
        expect(got).toEqual([['mpfb2-2.0.17/src/mpfb/data/3dobjs/base.obj', 'v 0 0 0\n'], [long, 'x'.repeat(700)]]);
        expect([...tarEntries(archive, () => false)]).toEqual([]);
    });

    it('gives a folder one digest of the kept files, which any change to one of them changes', () => {
        const root = mkdtempSync(join(tmpdir(), 'estella-template-'));
        try {
            const put = (path: string, text: string): void => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
            put('3dobjs/base.obj', 'v 0 0 0\n');
            put('targets/nose/a.target.gz', 'one');
            const first = makeHumanDigest(root);
            expect(first).toMatch(/^[0-9a-f]{64}$/);
            // A file that is not kept does not count.
            put('targets/_images/a.png', 'picture');
            expect(makeHumanDigest(root)).toBe(first);
            put('targets/nose/a.target.gz', 'two');
            expect(makeHumanDigest(root)).not.toBe(first);
            put('targets/nose/a.target.gz', 'one');
            put('targets/nose/b.target.gz', 'one');
            expect(makeHumanDigest(root)).not.toBe(first);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });

    it('names one version, where it comes from and what it must be, and looks in the cache for it', () => {
        expect(MAKEHUMAN_DATA_URL).toBe(`https://codeload.github.com/makehumancommunity/mpfb2/tar.gz/refs/tags/v${MAKEHUMAN_DATA_VERSION}`);
        expect(MAKEHUMAN_DATA_DIGEST).toMatch(/^[0-9a-f]{64}$/);
        expect(makeHumanCache().split(sep).join('/').endsWith(`estella/makehuman/mpfb-${MAKEHUMAN_DATA_VERSION}`)).toBe(true);
        // A folder named outright is used before any other.
        const root = mkdtempSync(join(tmpdir(), 'estella-template-'));
        try {
            mkdirSync(join(root, '3dobjs'), { recursive: true });
            writeFileSync(join(root, '3dobjs', 'base.obj'), 'v 0 0 0\n');
            expect(findMakeHumanData(root)).toBe(root);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });
});
