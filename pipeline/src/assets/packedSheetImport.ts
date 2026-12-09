// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What a packed sprite sheet becomes: its sprites as images of their own, and a clip for each run of numbered names.
 *
 * TexturePacker, and the tools that write its JSON (Free Texture Packer, Aseprite's sheet export, Shoebox), describe one page:
 * where each sprite lies on it, whether it was turned to fit, and where it stood in the picture it was cut from. The engine
 * packs its own pages when it builds (cookAssets, atlasTrim.ts), from separate images, so a sheet comes in by being taken apart
 * again: each sprite is put back on a canvas of its source size, upright, and the build packs and cuts them its own way. A
 * sheet kept as a page would need every user of a sprite to know it may lie turned on its side.
 *
 * Pure: bytes in, bytes out. The files are importPackedSheetFile.ts's.
 */
import { PNG } from 'pngjs';
import type { AnimClipAssetData, AnimClipFrameData } from 'esengine';
import { ANIM_CLIP_FORMAT_VERSION } from '../../../sdk/src/animation/AnimClipLoader';

interface Rect { x: number; y: number; w: number; h: number }

export interface PackedSprite {
    /** The name the sheet gives it, as written: often a file name, sometimes with folders. */
    name: string;
    /** Where it lies on the page. For a turned sprite the page holds `h` across and `w` down. */
    frame: Rect;
    /** Turned a quarter clockwise to fit the page. */
    rotated: boolean;
    /** Where the packed part stood in its source picture, from the top-left. */
    placed: Rect;
    source: { w: number; h: number };
    /** The anchor the sheet's author set, from the top-left, as fractions of the source picture. */
    pivot?: { x: number; y: number };
}

export interface PackedSheet {
    sprites: PackedSprite[];
    /** The page's image, as the sheet names it (beside the sheet). */
    image?: string;
    /** The other sheets of a pack that ran over one page. */
    related: string[];
    /** Runs the sheet itself declares: a name, and the sprites it plays in order. */
    animations: Array<{ name: string; frames: string[] }>;
    /** Frames are still measured from the page's bottom; {@link settleSheet} turns them over. */
    fromBottom?: boolean;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function rectOf(v: unknown): Rect | null {
    if (!v || typeof v !== 'object') return null;
    const r = v as Record<string, unknown>;
    const x = num(r.x), y = num(r.y), w = num(r.w), h = num(r.h);
    return x === null || y === null || w === null || h === null || w < 0 || h < 0 ? null : { x, y, w, h };
}

/** A sheet's opening, as far as a file's head shows it: `frames` first (inside the first of `textures` for a sheet of several pages), and a sprite's `frame` rectangle inside. */
const SHEET_HEAD = /^﻿?\s*\{\s*(?:"textures"\s*:\s*\[\s*\{[\s\S]*?)?"frames"\s*:\s*[[{][\s\S]*?"frame"\s*:\s*\{\s*"[xywh]"\s*:/;

/**
 * Whether the start of a file is a packed sheet's. A `.json` or a `.plist` is many things and is one by what it says; a
 * `.tpsheet` is nothing else.
 */
export function isPackedSheetHead(head: string, fileName = '.json'): boolean {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.tpsheet')) return true;
    if (lower.endsWith('.plist')) return /<plist[\s>]/.test(head) && /<key>\s*frames\s*<\/key>\s*<dict/.test(head);
    return lower.endsWith('.json') && SHEET_HEAD.test(head);
}

/** Read a sheet description, the keyed form and the list form alike. Throws on a file that is not one. */
export function parsePackedSheet(text: string): PackedSheet {
    let doc: unknown;
    try { doc = JSON.parse(text.replace(/^﻿/, '')); } catch { throw new Error('The sprite sheet description is not valid JSON.'); }
    const root = doc as { frames?: unknown; meta?: Record<string, unknown>; animations?: unknown } | null;
    const frames = root?.frames;
    if (!frames || typeof frames !== 'object') throw new Error('The file has no "frames": it is not a sprite sheet description.');
    const rows: Array<[string, Record<string, unknown>]> = Array.isArray(frames)
        ? frames.map((row, i) => [String((row as Record<string, unknown>)?.filename ?? i), row as Record<string, unknown>])
        : Object.entries(frames as Record<string, Record<string, unknown>>);
    const sprites: PackedSprite[] = [];
    for (const [name, row] of rows) {
        const frame = rectOf(row?.frame);
        if (!frame) throw new Error(`Sprite "${name}" has no frame rectangle.`);
        const rotated = row.rotated === true;
        const sized = row.sourceSize as Record<string, unknown> | undefined;
        const source = { w: num(sized?.w) ?? frame.w, h: num(sized?.h) ?? frame.h };
        const placed = rectOf(row.spriteSourceSize) ?? { x: 0, y: 0, w: frame.w, h: frame.h };
        const p = row.pivot as Record<string, unknown> | undefined;
        const px = num(p?.x), py = num(p?.y);
        sprites.push({ name, frame, rotated, placed, source, ...(px !== null && py !== null ? { pivot: { x: px, y: py } } : {}) });
    }
    const meta = root?.meta ?? {};
    const declared = root?.animations && typeof root.animations === 'object' ? root.animations as Record<string, unknown> : {};
    return {
        sprites,
        ...(typeof meta.image === 'string' && meta.image ? { image: meta.image } : {}),
        related: Array.isArray(meta.related_multi_packs) ? meta.related_multi_packs.filter((n): n is string => typeof n === 'string') : [],
        animations: Object.entries(declared)
            .filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every(n => typeof n === 'string'))
            .map(([name, list]) => ({ name, frames: list })),
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// cocos2d's property list
// ---------------------------------------------------------------------------------------------------------------------

type Plist = string | number | boolean | Plist[] | { [key: string]: Plist };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (text: string) => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) =>
    code[0] !== '#' ? ENTITIES[code] ?? whole : String.fromCodePoint(code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1))));

/** The values of an XML property list, as far as a sprite sheet uses them: dictionaries, lists, text, numbers and yes or no. */
function parsePlist(text: string): Plist {
    const tokens = /<(\/?)(dict|array|key|string|integer|real|true|false|data|date)\s*(\/?)>|([^<]+)/g;
    const body = text.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\/?plist[^>]*>/g, '');
    const stack: Array<{ value: Plist[] | { [key: string]: Plist }; key?: string }> = [];
    let root: Plist | undefined, textOf = '', leaf: string | null = null;
    const put = (value: Plist) => {
        const top = stack[stack.length - 1];
        if (!top) { root ??= value; return; }
        if (Array.isArray(top.value)) top.value.push(value);
        else if (top.key !== undefined) { top.value[top.key] = value; top.key = undefined; }
    };
    for (let m = tokens.exec(body); m; m = tokens.exec(body)) {
        const [, closing, tag, empty, chars] = m;
        if (chars !== undefined) { if (leaf) textOf += chars; continue; }
        if (tag === 'dict' || tag === 'array') {
            if (closing) stack.pop();
            else {
                const value: Plist[] | { [key: string]: Plist } = tag === 'dict' ? {} : [];
                put(value);
                if (!empty) stack.push({ value });
            }
        } else if (tag === 'true' || tag === 'false') {
            put(tag === 'true');
        } else if (!closing && !empty) {
            leaf = tag;
            textOf = '';
        } else {
            const value = empty ? '' : unescapeXml(textOf);
            leaf = null;
            if (tag === 'key') { const top = stack[stack.length - 1]; if (top) top.key = value; }
            else put(tag === 'integer' || tag === 'real' ? Number(value) : value);
        }
    }
    if (root === undefined) throw new Error('The sprite sheet description is not a property list.');
    return root;
}

/** The numbers of cocos2d's `{{x,y},{w,h}}` and `{x,y}`, in the order written. */
const braced = (v: Plist | undefined): number[] => (typeof v === 'string' ? v.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/gi) ?? [] : []).map(Number);

/**
 * A cocos2d sheet, in any of the four shapes its `format` has had. Where a sprite stood in its source picture is told as how far
 * its centre moved from the picture's, with up as positive, except where the sheet also gives the rectangle itself.
 */
function parseCocosSheet(text: string): PackedSheet {
    const root = parsePlist(text) as { frames?: Record<string, Record<string, Plist>>; metadata?: Record<string, Plist>; texture?: Record<string, Plist> };
    if (!root || typeof root !== 'object' || !root.frames || typeof root.frames !== 'object') {
        throw new Error('The property list has no "frames": it is not a sprite sheet description.');
    }
    const sprites: PackedSprite[] = [];
    for (const [name, row] of Object.entries(root.frames)) {
        let frame: Rect, source: { w: number; h: number }, offset: number[], rotated = false, colour: number[] = [];
        if (row.textureRect !== undefined || row.spriteSize !== undefined) {
            const rect = braced(row.textureRect), size = braced(row.spriteSize), whole = braced(row.spriteSourceSize);
            frame = { x: rect[0], y: rect[1], w: size[0] ?? rect[2], h: size[1] ?? rect[3] };
            source = { w: whole[0] ?? frame.w, h: whole[1] ?? frame.h };
            offset = braced(row.spriteOffset);
            rotated = row.textureRotated === true;
        } else if (row.frame !== undefined) {
            const rect = braced(row.frame), whole = braced(row.sourceSize);
            frame = { x: rect[0], y: rect[1], w: rect[2], h: rect[3] };
            source = { w: whole[0] ?? frame.w, h: whole[1] ?? frame.h };
            offset = braced(row.offset);
            colour = braced(row.sourceColorRect);
            rotated = row.rotated === true;
        } else {
            frame = { x: Number(row.x), y: Number(row.y), w: Number(row.width), h: Number(row.height) };
            source = { w: Number(row.originalWidth ?? row.width), h: Number(row.originalHeight ?? row.height) };
            offset = [Number(row.offsetX ?? 0), Number(row.offsetY ?? 0)];
        }
        if (![frame.x, frame.y, frame.w, frame.h].every(n => Number.isFinite(n) && n >= 0)) throw new Error(`Sprite "${name}" has no frame rectangle.`);
        // Absolute values: an old exporter wrote the size of a turned sprite's source negative.
        source = { w: Math.abs(source.w) || frame.w, h: Math.abs(source.h) || frame.h };
        const placed = colour.length === 4
            ? { x: colour[0], y: colour[1], w: frame.w, h: frame.h }
            : { x: Math.round((source.w - frame.w) / 2 + (offset[0] ?? 0)), y: Math.round((source.h - frame.h) / 2 - (offset[1] ?? 0)), w: frame.w, h: frame.h };
        placed.x = Math.max(0, placed.x);
        placed.y = Math.max(0, placed.y);
        const anchor = braced(row.anchor);
        sprites.push({ name, frame, rotated, placed, source, ...(anchor.length === 2 ? { pivot: { x: anchor[0], y: 1 - anchor[1] } } : {}) });
    }
    const meta = root.metadata ?? {};
    const image = [meta.realTextureFileName, meta.textureFileName].find((v): v is string => typeof v === 'string' && v.length > 0);
    return { sprites, ...(image ? { image } : {}), related: [], animations: [] };
}

// ---------------------------------------------------------------------------------------------------------------------
// TexturePacker's text sheet
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A `.tpsheet`: a line per sprite, `name;x;y;w;h;pivotX;pivotY;…`, measured from the page's bottom-left with up as positive.
 * The form has no way to say a sprite is turned on its side, so none is.
 * It says nothing of the picture a sprite was cut from, so a sprite comes in at the size it was packed and its pivot, which
 * the sheet does keep, is what lines an animation's frames up.
 */
function parseTextSheet(text: string): PackedSheet {
    const header = new Map<string, string>(), rows: string[][] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const key = /^:(\w+)=(.*)$/.exec(line);
        if (key) header.set(key[1], key[2].trim());
        else rows.push(line.split(';').map(cell => cell.trim()));
    }
    const size = /^(\d+)x(\d+)$/.exec(header.get('size') ?? '');
    if (!rows.length) throw new Error('The .tpsheet lists no sprites.');
    const sprites: PackedSprite[] = [];
    for (const row of rows) {
        // The exporter writes the four characters its own lines are made of as codes.
        const name = row[0].replace(/%3B/gi, ';').replace(/%3A/gi, ':').replace(/%23/g, '#').replace(/%25/g, '%');
        const [x, y, w, h, px, py] = row.slice(1, 7).map(Number);
        if (![x, y, w, h].every(n => Number.isFinite(n) && n >= 0)) throw new Error(`Sprite "${name}" has no frame rectangle.`);
        sprites.push({
            name, rotated: false, source: { w, h }, placed: { x: 0, y: 0, w, h },
            // From the bottom here; the page's height turns it over once the page is read (see `pageHeight`).
            frame: { x, y: size ? Number(size[2]) - y - h : -1 - y, w, h },
            ...(Number.isFinite(px) && Number.isFinite(py) ? { pivot: { x: px, y: 1 - py } } : {}),
        });
    }
    const image = header.get('texture');
    return { sprites, ...(image ? { image } : {}), related: [], animations: [], ...(size ? {} : { fromBottom: true }) };
}

/** A sheet without its page's size measured its sprites from the bottom: turn them over now that the page is known. */
export function settleSheet(sheet: PackedSheet, pageHeight: number): PackedSheet {
    if (!sheet.fromBottom) return sheet;
    return { ...sheet, fromBottom: false, sprites: sheet.sprites.map(sprite => ({ ...sprite, frame: { ...sprite.frame, y: pageHeight - (-1 - sprite.frame.y) - sprite.frame.h } })) };
}

/** The extensions a packed sheet's description goes by, besides `.json`. */
export const PACKED_SHEET_EXTENSIONS = ['.json', '.plist', '.tpsheet'] as const;

/**
 * Every page a description holds. One, except for the form of several pages: its file lists each page of a pack under
 * `textures`, with the page's image and its sprites.
 */
export function parsePackedSheetPages(fileName: string, text: string): PackedSheet[] {
    if (fileName.toLowerCase().endsWith('.json')) {
        let doc: { textures?: unknown } | null = null;
        try { doc = JSON.parse(text.replace(/^﻿/, '')); } catch { /* parsePackedSheetFile says so */ }
        if (doc && Array.isArray(doc.textures) && doc.textures.length) {
            return doc.textures.map(page => parsePackedSheet(JSON.stringify({ frames: (page as { frames?: unknown })?.frames, meta: { image: (page as { image?: unknown })?.image } })));
        }
    }
    return [parsePackedSheetFile(fileName, text)];
}

/** Read a sheet's description in the form its file name says: JSON, cocos2d's property list or TexturePacker's text sheet. */
export function parsePackedSheetFile(fileName: string, text: string): PackedSheet {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.plist')) return parseCocosSheet(text);
    if (lower.endsWith('.tpsheet')) return parseTextSheet(text);
    return parsePackedSheet(text);
}

/**
 * One sprite back on a canvas of its source size, upright, as PNG bytes. A turned sprite lies a quarter clockwise on the page:
 * its top-left texel is the top-right of the region the page gives it.
 */
export function unpackSprite(page: { width: number; height: number; data: Uint8Array }, sprite: PackedSprite): Uint8Array {
    const { frame, rotated, placed } = sprite;
    const acrossPage = rotated ? frame.h : frame.w, downPage = rotated ? frame.w : frame.h;
    if (frame.x < 0 || frame.y < 0 || frame.x + acrossPage > page.width || frame.y + downPage > page.height) {
        throw new Error(`Sprite "${sprite.name}" lies outside the ${page.width}x${page.height} page.`);
    }
    const width = Math.max(1, Math.round(sprite.source.w), placed.x + frame.w);
    const height = Math.max(1, Math.round(sprite.source.h), placed.y + frame.h);
    const out = new PNG({ width, height });
    out.data.fill(0);
    for (let v = 0; v < frame.h; v++) {
        for (let u = 0; u < frame.w; u++) {
            const sx = rotated ? frame.x + (frame.h - 1 - v) : frame.x + u;
            const sy = rotated ? frame.y + u : frame.y + v;
            const from = (sy * page.width + sx) * 4, to = ((placed.y + v) * width + placed.x + u) * 4;
            out.data[to] = page.data[from];
            out.data[to + 1] = page.data[from + 1];
            out.data[to + 2] = page.data[from + 2];
            out.data[to + 3] = page.data[from + 3];
        }
    }
    return new Uint8Array(PNG.sync.write(out));
}

/** A sprite's file: its name without the extension it had, folders kept, and nothing a file system refuses. */
export function spriteFileName(name: string): string {
    const parts = name.replace(/\\/g, '/').split('/').filter(part => part && part !== '.' && part !== '..')
        .map(part => part.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || '_');
    if (!parts.length) parts.push('sprite');
    parts[parts.length - 1] = parts[parts.length - 1].replace(/\.(png|jpe?g|webp|gif|bmp|tga|psd|tiff?)$/i, '') || 'sprite';
    return parts.join('/') + '.png';
}

export interface SheetAnimation {
    /** The clip's file name without its extension, folders included. */
    name: string;
    /** Sprite names, in playing order. */
    frames: string[];
}

/**
 * The runs of a sheet: the ones it declares, and otherwise every two or more sprites whose names differ only in a number at
 * the end (`walk_01`, `walk_02`), in the number's order.
 */
export function sheetAnimations(sheet: PackedSheet): SheetAnimation[] {
    const known = new Set(sheet.sprites.map(sprite => sprite.name));
    const declared = sheet.animations
        .map(run => ({ name: spriteFileName(run.name).slice(0, -4), frames: run.frames.filter(name => known.has(name)) }))
        .filter(run => run.frames.length > 0);
    if (declared.length) return declared;
    const runs = new Map<string, Array<{ n: number; name: string }>>();
    for (const sprite of sheet.sprites) {
        const bare = spriteFileName(sprite.name).slice(0, -4);
        const m = /^(.*?)[ _\-.]*(\d+)$/.exec(bare);
        if (!m || !m[1] || m[1].endsWith('/')) continue;
        let run = runs.get(m[1]);
        if (!run) runs.set(m[1], (run = []));
        run.push({ n: Number(m[2]), name: sprite.name });
    }
    return [...runs].filter(([, run]) => run.length > 1)
        .map(([name, run]) => ({ name, frames: run.sort((a, b) => a.n - b.n).map(frame => frame.name) }));
}

/** A sheet's anchor in the engine's terms: from the bottom-left. Nothing for the centre, which is where a Sprite's already is. */
function clipPivot(sprite: PackedSprite): { x: number; y: number } | undefined {
    if (!sprite.pivot) return undefined;
    const pivot = { x: sprite.pivot.x, y: 1 - sprite.pivot.y };
    return pivot.x === 0.5 && pivot.y === 0.5 ? undefined : pivot;
}

/**
 * The clip of one run. An earlier import's clip keeps what was set on it since (its speed, looping, events, a frame's
 * duration); only which frames it plays follows the sheet.
 */
export function sheetClip(
    run: SheetAnimation, sprites: ReadonlyMap<string, PackedSprite>, textureOf: (name: string) => string, previous?: AnimClipAssetData | null,
): AnimClipAssetData {
    const earlier = new Map<string, AnimClipFrameData>();
    for (const frame of Array.isArray(previous?.frames) ? previous.frames : []) {
        if (typeof frame?.texture === 'string' && !earlier.has(frame.texture)) earlier.set(frame.texture, frame);
    }
    const frames = run.frames.map((name): AnimClipFrameData => {
        const texture = textureOf(name);
        const kept = earlier.get(texture);
        if (kept) return kept;
        const pivot = clipPivot(sprites.get(name)!);
        return { texture, ...(pivot ? { pivot } : {}) };
    });
    if (previous && typeof previous === 'object' && Array.isArray(previous.frames)) return { ...previous, frames };
    return { version: ANIM_CLIP_FORMAT_VERSION, type: 'animation-clip', fps: 12, loop: true, frameSizing: 'frame', frames };
}
