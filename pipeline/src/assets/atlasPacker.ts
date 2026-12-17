// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    atlasPacker.ts
 * @brief   Shelf-packs cook textures into atlas pages, spilling onto further pages.
 *
 * Deterministic: the same inputs produce byte-identical pages, which
 * content-addressed staging relies on.
 */
import { PNG } from 'pngjs';
import { ShelfPacker } from '../../../sdk/src/util/shelfPack';
import { nextPowerOf2 } from '../../../sdk/src/math/scalar';
import { downscaledSize } from './textureCookDecision';
import { encodeRgbaPng } from './png';
import { copyPaddedRgba, type RgbaImage, type TextureWrap } from './atlasPixels';

export interface AtlasInputImage extends RgbaImage {
    /** Stable identity (the project-relative texture path). */
    key: string;
    /** How a filter samples beyond this image's outermost texel. */
    wrap?: TextureWrap;
    /**
     * Pack only the part of the image that is not fully transparent (see {@link opaqueRect}). For an image every user of which
     * draws by {@link AtlasPlacement.trim}: one that does not would stretch what is left over the whole of its box.
     */
    trim?: boolean;
}

export interface AtlasPlacement {
    key: string;
    /** Y from the page top. */
    x: number;
    y: number;
    width: number;
    height: number;
    /**
     * Where the packed rect lay in the image it was cut from, and how large that image was: absent when the whole image was
     * packed. x and y are from the image's top-left, as the rect's own are.
     */
    trim?: { x: number; y: number; sourceWidth: number; sourceHeight: number };
}

/**
 * The rect of an image that holds every texel with any alpha, and a texel more on each side where the image has one: a filter
 * that samples just past the last opaque texel then reads the transparent one it read before the cut, so an edge drawn from
 * the cut image is the edge drawn from the whole. An image with nothing in it keeps one texel.
 */
export function opaqueRect(image: RgbaImage): { x: number; y: number; width: number; height: number } {
    const { width, height, rgba } = image;
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0; y < height; y++) {
        const row = y * width * 4 + 3;
        let first = -1, last = -1;
        for (let x = 0; x < width; x++) {
            if (rgba[row + x * 4] === 0) continue;
            if (first < 0) first = x;
            last = x;
        }
        if (first < 0) continue;
        if (first < x0) x0 = first;
        if (last > x1) x1 = last;
        if (y < y0) y0 = y;
        y1 = y;
    }
    if (x1 < 0) return { x: 0, y: 0, width: Math.min(width, 1), height: Math.min(height, 1) };
    x0 = Math.max(x0 - 1, 0); y0 = Math.max(y0 - 1, 0);
    x1 = Math.min(x1 + 1, width - 1); y1 = Math.min(y1 + 1, height - 1);
    return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

type Rect = { x: number; y: number; width: number; height: number };

export interface AtlasPage {
    width: number;
    height: number;
    placements: AtlasPlacement[];
    /** Row 0 is the top. */
    rgba: Uint8Array;
}

export interface PackOptions {
    /** Page dimension cap (default 2048). */
    maxSize?: number;
    /** Gutter filled from each image's edges for texture filtering (default 2). */
    padding?: number;
}

/** All-or-nothing: null when anything overflows, and the caller grows the page and asks again. */
function tryPackPage(
    sorted: AtlasInputImage[],
    rects: Map<string, Rect>,
    width: number,
    height: number,
    padding: number,
): AtlasPlacement[] | null {
    const packer = new ShelfPacker(width, height);
    const placements: AtlasPlacement[] = [];
    for (const img of sorted) {
        const rect = rects.get(img.key)!;
        const pos = packer.pack(rect.width + padding * 2, rect.height + padding * 2);
        if (!pos) return null;
        const whole = rect.width === img.width && rect.height === img.height;
        placements.push({
            key: img.key,
            x: pos.x + padding,
            y: pos.y + padding,
            width: rect.width,
            height: rect.height,
            ...(whole ? {} : { trim: { x: rect.x, y: rect.y, sourceWidth: img.width, sourceHeight: img.height } }),
        });
    }
    return placements;
}

function composePage(images: Map<string, AtlasInputImage>, placements: AtlasPlacement[], size: number, padding: number): AtlasPage {
    const page = { width: size, height: size, placements, rgba: new Uint8Array(size * size * 4) };
    for (const p of placements) {
        const img = images.get(p.key)!;
        // A cut image is clamped at the cut: past it lay transparent texels, which is what its own last texel is.
        copyPaddedRgba(img, { x: p.trim?.x ?? 0, y: p.trim?.y ?? 0, width: p.width, height: p.height }, page, p.x, p.y, padding, p.trim ? 'clamp' : img.wrap);
    }
    return page;
}

/**
 * Pages are square powers of two: the smallest that fits everything remaining,
 * capped at maxSize, past which the rest spill onto the next page. Input order
 * does not matter; images are sorted by height then key.
 */
export function packAtlas(images: AtlasInputImage[], options: PackOptions = {}): AtlasPage[] {
    const maxSize = options.maxSize ?? 2048;
    const padding = options.padding ?? 2;
    const byKey = new Map(images.map((i) => [i.key, i]));
    if (byKey.size !== images.length) throw new Error('packAtlas: duplicate image keys');

    const rects = new Map<string, Rect>(images.map((i) => [i.key, i.trim ? opaqueRect(i) : { x: 0, y: 0, width: i.width, height: i.height }]));
    const high = (i: AtlasInputImage) => rects.get(i.key)!.height, wide = (i: AtlasInputImage) => rects.get(i.key)!.width;
    let remaining = [...images].sort((a, b) => (high(b) - high(a)) || a.key.localeCompare(b.key));
    for (const img of remaining) {
        const needed = Math.max(wide(img), high(img)) + padding * 2;
        if (needed > maxSize) {
            throw new Error(`packAtlas: '${img.key}' (${img.width}x${img.height}) exceeds the ${maxSize} page cap`);
        }
    }

    const pages: AtlasPage[] = [];
    while (remaining.length > 0) {
        let size = nextPowerOf2(Math.max(
            high(remaining[0]) + padding * 2,
            Math.max(...remaining.map(wide)) + padding * 2,
        ));
        let placements: AtlasPlacement[] | null = null;
        while (size <= maxSize) {
            placements = tryPackPage(remaining, rects, size, size, padding);
            if (placements) break;
            size *= 2;
        }
        if (placements) {
            pages.push(composePage(byKey, placements, size, padding));
            remaining = [];
            break;
        }
        const taken: AtlasInputImage[] = [];
        const spill: AtlasInputImage[] = [];
        for (const img of remaining) {
            const attempt = tryPackPage([...taken, img], rects, maxSize, maxSize, padding);
            if (attempt) taken.push(img);
            else spill.push(img);
        }
        pages.push(composePage(byKey, tryPackPage(taken, rects, maxSize, maxSize, padding)!, maxSize, padding));
        remaining = spill;
    }
    return pages;
}

export function decodePngImage(key: string, png: Uint8Array): AtlasInputImage {
    const decoded = PNG.sync.read(Buffer.from(png));
    return { key, width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.data) };
}

export function encodePagePng(page: AtlasPage): Uint8Array {
    return encodeRgbaPng(page.width, page.height, page.rgba);
}

/** Box-filter downscale so max(width, height) ≤ `maxDim`; the input itself when already within the cap. */
export function downscaleRgba(img: AtlasInputImage, maxDim: number): AtlasInputImage {
    const longest = Math.max(img.width, img.height);
    if (!(maxDim > 0) || longest <= maxDim) return img;
    const { width: nw, height: nh } = downscaledSize(img.width, img.height, maxDim);
    const out = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
        const sy0 = Math.floor((y * img.height) / nh);
        const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * img.height) / nh));
        for (let x = 0; x < nw; x++) {
            const sx0 = Math.floor((x * img.width) / nw);
            const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * img.width) / nw));
            let r = 0, g = 0, b = 0, a = 0, n = 0;
            let r0 = 0, g0 = 0, b0 = 0;
            for (let sy = sy0; sy < sy1; sy++) {
                for (let sx = sx0; sx < sx1; sx++) {
                    const i = (sy * img.width + sx) * 4;
                    const al = img.rgba[i + 3];
                    r += img.rgba[i] * al; g += img.rgba[i + 1] * al; b += img.rgba[i + 2] * al;
                    r0 += img.rgba[i]; g0 += img.rgba[i + 1]; b0 += img.rgba[i + 2];
                    a += al; n++;
                }
            }
            const o = (y * nw + x) * 4;
            // Weighted by coverage so clear texels do not dull their neighbours. An all-clear footprint takes the
            // plain mean rather than black: a weight map holds numbers in its colour under a clear alpha.
            out[o] = Math.round(a > 0 ? r / a : r0 / n);
            out[o + 1] = Math.round(a > 0 ? g / a : g0 / n);
            out[o + 2] = Math.round(a > 0 ? b / a : b0 / n);
            out[o + 3] = Math.round(a / n);
        }
    }
    return { ...img, width: nw, height: nh, rgba: out };
}
