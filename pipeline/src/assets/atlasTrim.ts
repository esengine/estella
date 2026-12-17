// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    atlasTrim.ts
 * @brief   Decides which images an atlas may pack without their empty borders.
 *
 * Only a `Sprite` that draws the whole image restores a cut one (`imageOffset` / `imageScale`); every other user addresses it
 * by UVs and would stretch it. So an image is cut only when every shipped use is a whole-image Sprite texture or whole-image
 * animation frame; an unrecognised use, an unnamed image, a nine-sliced one or `"trim": false` keeps it whole.
 */
import path from 'node:path';

export interface TrimTexture {
    uuid: string;
    /** Project-relative, forward slashes. */
    path: string;
    importer?: Record<string, unknown>;
    labels?: readonly string[];
}

/** A shipped document that depends on the image: where it is, what it is, and its text (null where it could not be read). */
export interface TrimUser {
    path: string;
    type: string;
    text: string | null;
}

const zero = (v: unknown, of = 0): boolean => {
    if (v === undefined || v === null) return true;
    if (typeof v !== 'object') return false;
    const o = v as Record<string, unknown>;
    return (o.x ?? of) === of && (o.y ?? of) === of;
};

/** A Sprite row that draws the whole of its image, once: no crop, no tiling, no slicing, no image rect of its own. */
function drawsWhole(data: Record<string, unknown>): boolean {
    const mode = data.drawMode;
    return zero(data.uvOffset) && zero(data.uvScale, 1) && zero(data.tileSize) && zero(data.imageOffset) && zero(data.imageScale, 1)
        && (mode === undefined || mode === 0 || mode === 1 || mode === 'Auto' || mode === 'Simple');
}

/** Whether every use of `texture` in `users` is one that draws a cut image where the whole one stood. */
export function textureTrimmable(texture: TrimTexture, users: readonly TrimUser[]): boolean {
    const importer = texture.importer ?? {};
    if (importer.trim === false) return false;
    // Not its wrap mode: an image wraps by default, and a Sprite that draws it whole, once, never reaches past its edge.
    const border = importer.sliceBorder as Record<string, unknown> | undefined;
    if (border && ['left', 'right', 'top', 'bottom'].some((k) => Number(border[k] ?? 0) !== 0)) return false;
    // By a label a script loads it and puts it where it likes.
    if (texture.labels?.length || users.length === 0) return false;

    const file = texture.path.split('/').pop()!;
    for (const user of users) {
        if (user.text === null) return false;
        let doc: unknown;
        try { doc = JSON.parse(user.text); } catch { return false; }
        // A sprite animation clip; one imported before the type had its own name is an `animation` ending in .esanim.
        const clip = user.type === 'animclip' || user.path.endsWith('.esanim');
        const dir = path.posix.dirname(user.path);
        // Any spelling of the image a document could use: its id, its path, a path beside the document, or its bare file name.
        const names = (value: unknown): boolean => {
            if (typeof value !== 'string' || value.length === 0) return false;
            if (value.includes(texture.uuid) || value === texture.path) return true;
            if (!value.endsWith(file)) return false;
            return value === file || path.posix.normalize(path.posix.join(dir, value)) === texture.path || value.endsWith('/' + file);
        };
        let all = 0, known = 0;
        const walk = (node: unknown): void => {
            if (typeof node === 'string') { if (names(node)) all++; return; }
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) { for (const item of node) walk(item); return; }
            const row = node as Record<string, unknown>;
            if (!clip && row.type === 'Sprite' && row.data && typeof row.data === 'object') {
                const data = row.data as Record<string, unknown>;
                if (names(data.texture) && drawsWhole(data)) known++;
            }
            for (const value of Object.values(row)) walk(value);
        };
        walk(doc);
        if (clip) {
            const frames = (doc as { frames?: unknown }).frames;
            // A frame that is the whole image: its own texture, no window into it, no cell of a sheet.
            if (Array.isArray(frames)) {
                for (const frame of frames as Array<Record<string, unknown>>) {
                    if (frame && names(frame.texture) && frame.atlasFrame === undefined && frame.cell === undefined) known++;
                }
            }
        } else if (user.type !== 'scene' && user.type !== 'prefab') {
            return false;
        }
        if (all === 0 || all !== known) return false;
    }
    return true;
}
