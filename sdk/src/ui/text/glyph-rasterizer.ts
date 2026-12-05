// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/text/glyph-rasterizer.ts
 * @brief   Canvas2D glyph rasterizer → SDF, the real GlyphRasterizer for the
 *          dynamic atlas. Works on web AND WeChat (both expose
 *          a 2D canvas + getImageData; the legacy text path already relied on
 *          this). Any font / CJK / emoji, since glyphs are drawn on demand.
 *
 * Testability: the Canvas2D draw/measure is a platform stub under happy-dom, so
 * rasterize() is verified at render time. The pure pixel transforms
 * (extractAlpha, sdfToAtlasRgba) + the C++ sdfFromAlpha are unit-tested.
 */
import type { ESEngineModule } from '../../wasm';
import { platformCreateCanvas } from '../../platform';
import type { PlatformCanvas, PlatformCanvas2DContext } from '../../platform/types';
import { sdfFromAlpha } from './sdf';
import { TEXT_ASCENT_RATIO } from '../util/constants';
import { textStyleWeight } from './text-transform';
import { distanceRangeByte, type GlyphRasterizer, type RasterGlyph } from './glyph-atlas';

/** Style bit flags (match the atlas cache-key style argument). */
export const FONT_STYLE_BOLD = 1;
export const FONT_STYLE_ITALIC = 2;

/** Extract the alpha channel from an RGBA buffer into a tight width*height buffer. Pure. */
export function extractAlpha(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
    const n = width * height;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = rgba[i * 4 + 3];
    return out;
}

export function sdfToAtlasRgba(sdf: Uint8Array, width: number, height: number, range = 255): Uint8Array {
    const n = width * height;
    const out = new Uint8Array(n * 4);
    const red = distanceRangeByte(range);
    for (let i = 0; i < n; i++) {
        const o = i * 4;
        out[o] = red; out[o + 1] = 255; out[o + 2] = 255; out[o + 3] = sdf[i];
    }
    return out;
}

/**
 * Box-downsample a byte grid by an integer factor. Folds a supersampled SDF
 * back to the stored resolution; averaging the linearly encoded field keeps
 * the sub-texel edge accuracy. Pure.
 */
export function downsampleBytes(src: Uint8Array, width: number, height: number, factor: number): Uint8Array {
    if (factor <= 1) return src;
    const w = Math.floor(width / factor);
    const h = Math.floor(height / factor);
    const out = new Uint8Array(w * h);
    const area = factor * factor;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let sum = 0;
            const sy0 = y * factor;
            const sx0 = x * factor;
            for (let sy = 0; sy < factor; sy++) {
                const row = (sy0 + sy) * width + sx0;
                for (let sx = 0; sx < factor; sx++) sum += src[row + sx];
            }
            out[y * w + x] = Math.round(sum / area);
        }
    }
    return out;
}

export interface CanvasGlyphRasterizerOptions {
    /** Size glyphs are rasterized at (SDF is resolution-independent). Default 48. */
    renderSize?: number;
    /** SDF spread / padding around the glyph ink, in px. Default 6. */
    padding?: number;
    /** Produce an SDF (scalable) vs a plain-alpha bitmap (native AA). Default true. */
    sdf?: boolean;
    /** Maximum stored glyph dimensions, including padding. Default at least 1024. */
    maxGlyphSize?: number;
}

type Canvas2D = PlatformCanvas;
type Ctx2D = PlatformCanvas2DContext;

// SDF supersampling: rasterize + distance-transform at 2× the stored
// resolution, then box-downsample — magnified glyphs stop showing the source
// grid as edge wobble. One-time per glyph; atlas memory is unchanged. 2 and not
// more: at 12× magnification 2× and 4× look the same on the densest CJK glyph
// (1× loses its counters), and 4× costs 4 times the pixels to draw and transform,
// which a phone pays in the frame a new character appears. The native rasterizer
// uses the same number (native/host/media/glyph_raster.cpp).
const SDF_SUPERSAMPLE = 2;

export class CanvasGlyphRasterizer implements GlyphRasterizer {
    readonly renderSize: number;
    /** The SDF conversion runs in the engine's wasm heap; without a module there
     *  is none, and an SDF atlas simply has no glyphs (as when the build lacks
     *  the binding). A platform with no wasm core rasterizes elsewhere entirely —
     *  see {@link NativeGlyphRasterizer}. */
    private readonly module: ESEngineModule | null;
    private readonly pad: number;
    private readonly sdf: boolean;
    private readonly maxGlyphSize: number;
    private readonly canvas: Canvas2D;
    private readonly ctx: Ctx2D | null;

    get spread(): number { return this.sdf ? this.pad : 0; }

    constructor(module: ESEngineModule | null, opts: CanvasGlyphRasterizerOptions = {}) {
        this.module = module;
        this.renderSize = opts.renderSize ?? 48;
        this.pad = opts.padding ?? 6;
        this.sdf = opts.sdf ?? true;
        const requestedMax = opts.maxGlyphSize;
        this.maxGlyphSize = requestedMax !== undefined && Number.isFinite(requestedMax)
            ? Math.max(0, Math.floor(requestedMax))
            : Math.max(1024, Math.ceil(this.renderSize * 2 + this.pad * 2));
        // Scratch canvas sized for the largest glyph (em + ascenders + padding),
        // at supersampled resolution on the SDF path.
        const ss = this.sdf ? SDF_SUPERSAMPLE : 1;
        const dim = Math.max(1, Math.min(Math.ceil(this.renderSize * 2 + this.pad * 2), this.maxGlyphSize)) * ss;
        this.canvas = platformCreateCanvas(dim, dim);
        this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    }

    rasterize(codepoint: number, fontFamily: string, style: number, pixelSize = this.renderSize): RasterGlyph | null {
        const ctx = this.ctx;
        if (!ctx) return null;
        const ch = String.fromCodePoint(codepoint);

        // All drawing happens at ss× the requested size; metrics divide back
        // down, gaining sub-px accuracy from the larger measurement.
        const ss = this.sdf ? SDF_SUPERSAMPLE : 1;
        // Regular and bold keep the words every font stack reads; a weight between or past them is its number.
        const heavy = textStyleWeight(style);
        const weight = heavy === 400 ? '' : heavy === 700 ? 'bold ' : `${heavy} `;
        const italic = (style & FONT_STYLE_ITALIC) ? 'italic ' : '';
        const font = `${italic}${weight}${pixelSize * ss}px ${fontFamily}`;
        ctx.font = font;
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';

        const m = ctx.measureText(ch);
        const advanceSS = m.width;
        const leftSS = m.actualBoundingBoxLeft ?? 0;
        const rightSS = m.actualBoundingBoxRight ?? advanceSS;
        const ascentSS = m.actualBoundingBoxAscent ?? pixelSize * ss * TEXT_ASCENT_RATIO;
        const descentSS = m.actualBoundingBoxDescent ?? pixelSize * ss * 0.2;

        // Ink box in *stored* texels (rounded up so the ss grid tiles exactly).
        const inkW = Math.ceil((leftSS + rightSS) / ss);
        const inkH = Math.ceil((ascentSS + descentSS) / ss);
        if (inkW <= 0 || inkH <= 0) {
            // Whitespace: advance only, no atlas cell.
            return { pixels: new Uint8Array(0), width: 0, height: 0, advance: advanceSS / ss, bearingX: 0, bearingY: 0 };
        }

        const pad = this.pad;
        const w = inkW + pad * 2;
        const h = inkH + pad * 2;
        const wSS = w * ss;
        const hSS = h * ss;
        if (w > this.maxGlyphSize || h > this.maxGlyphSize) return null;
        if (wSS > this.canvas.width || hSS > this.canvas.height) {
            if (wSS > this.canvas.width) this.canvas.width = wSS;
            if (hSS > this.canvas.height) this.canvas.height = hSS;
            // Canvas resizing resets drawing state, even when the context survives.
            ctx.font = font;
            ctx.textBaseline = 'alphabetic';
            ctx.textAlign = 'left';
        }

        ctx.clearRect(0, 0, wSS, hSS);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(ch, pad * ss + leftSS, pad * ss + ascentSS);

        const img = ctx.getImageData(0, 0, wSS, hSS);
        const alpha = extractAlpha(img.data, wSS, hSS);
        // SDF: distance-transform at ss× (spread scales with ss, so the folded
        // encoding matches spread = pad exactly). Bitmap: native-AA coverage as-is.
        let coverage = alpha;
        if (this.sdf) {
            const sdf = this.module ? sdfFromAlpha(this.module, alpha, wSS, hSS, pad * ss) : null;
            if (!sdf) return null;
            coverage = downsampleBytes(sdf, wSS, hSS, ss);
        }

        return {
            pixels: sdfToAtlasRgba(coverage, w, h, this.sdf ? pad * 2 : 255),
            width: w,
            height: h,
            advance: advanceSS / ss,
            // Drawn at pen x = (pad + left) (ink lands at tile x = pad), so the
            // pen origin maps back to tile x = 0 at -(left + pad).
            bearingX: -(leftSS / ss + pad),
            bearingY: ascentSS / ss + pad,
        };
    }
}
