// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readTextInRoot } from '../project/readProject';
import { META_EXT } from './contentPolicy';

export async function readImportJson(file: string): Promise<Record<string, unknown> | null> {
    try { return JSON.parse(await readTextInRoot(file)); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

/** Publish generated metadata as a whole, preserving the UUID and any authored settings. An identical import leaves the sidecar alone. */
export async function setImportMeta(absFile: string, patch: (meta: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    const sidecar = absFile + META_EXT, before = await readImportJson(sidecar);
    if (!before) throw new Error('Missing asset sidecar: ' + sidecar);
    const after = patch(before);
    if (isDeepStrictEqual(before, after)) return;
    await writeImportFile(sidecar, JSON.stringify(after, null, 2) + '\n');
}

/** Readers and a retry after interruption must see one complete asset version. */
export async function writeImportFile(file: string, bytes: Uint8Array | string): Promise<void> {
    const temp = path.join(path.dirname(file), '.import-' + randomUUID() + '.tmp');
    try {
        await writeFile(temp, bytes, { flag: 'wx' });
        await rename(temp, file);
    } finally { await rm(temp, { force: true }); }
}
