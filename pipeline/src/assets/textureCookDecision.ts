// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  textureCookDecision.ts
 * @brief What a build does to one texture's compression request, and why.
 *
 * This is the cook-time half of compression; the device decides again at upload (sdk/src/asset/compressed.ts). The
 * cook and the inspector both call it, so what a build did and what the inspector predicts cannot differ.
 */
import type { TextureCompression } from '../project/importSettings';

/**
 * A source image's size under the import's `maxSize`, which every later decision uses. Kept out of the packer so
 * reading it does not pull a PNG decoder into the renderer, where its `require('util')` throws.
 */
export function downscaledSize(
    width: number, height: number, maxDim: number,
): { width: number; height: number } {
    const longest = Math.max(width, height);
    if (!(maxDim > 0) || longest <= maxDim) return { width, height };
    const scale = maxDim / longest;
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

/** The authored size (`sourceImageSize`, which a sprite clip sizes its frames by) of a texture shrunk to its Max Size. */
export function cappedSourceSize(capping: boolean, maxSize: number, size: { width: number; height: number } | null):
    { width: number; height: number } | undefined {
    return capping && size && maxSize > 0 && maxSize < Math.max(size.width, size.height) ? size : undefined;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** A PNG's width and height from its first 24 bytes (signature, then the IHDR); null for anything else. */
export function pngHeaderDimensions(bytes: Uint8Array): { width: number; height: number } | null {
    if (bytes.length < 24 || PNG_SIGNATURE.some((byte, i) => bytes[i] !== byte)
        || bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
}

export type TextureCookFormat = 'uastc' | 'etc1s';

/** A KTX2 in one of the modes, or the image itself. */
export type CookedTexturePayload = TextureCookFormat | 'raw';

/**
 * `compressed` is the only outcome that keeps a request; each other reason names a different thing to change (the
 * Build dialog, the Inspector row, the folder, the dimensions, the file format).
 */
export type TextureCookReason =
  | 'compressed'
  | 'build-skips-assets'
  | 'asset-opt-out'
  /** Compression is Auto and no mesh draws the texture, so it ships as its original file. */
  | 'auto-2d'
  | 'atlas-page'
  | 'not-block-aligned'
  | 'not-raster';

export interface TextureCookDecision {
  /** The mode this asset asked for, or `none` when it did not ask to be compressed. */
  readonly requested: TextureCookFormat | 'none';
  readonly selected: CookedTexturePayload;
  readonly reason: TextureCookReason;
}

export interface TextureCookInputs {
  /** The build applies texture Import Settings at all (packaging.compressTextures, a box in the Build dialog). */
  readonly compressTextures: boolean;
  /** The build packs `<name>.atlas/` folders. */
  readonly atlasTextures: boolean;
  readonly inAtlas: boolean;
  /** A page is compressed when any frame on it asks to be, since all its frames share it. */
  readonly atlasPageCompressed?: boolean;
  /** PNG; JPEG/WebP/SVG pass through as-is. */
  readonly raster: boolean;
  readonly compress: TextureCompression;
  /** A mesh draws this texture, directly or through its material; Auto resolves by it. */
  readonly drawnIn3D: boolean;
  readonly format: TextureCookFormat;
  /**
   * The dimensions to encode, after any Max Size downscale. Null when unreadable, refused like a misaligned size
   * since an encoder cannot take an image of unknown shape.
   */
  readonly size: { readonly width: number; readonly height: number } | null;
}

/** WebGPU refuses a block-compressed texture that is not whole 4x4 blocks, so a 70x70 sprite would draw nothing.
 *  Shipping it raw is the correct outcome, not a workaround. */
function wholeBlocks(size: TextureCookInputs['size']): boolean {
  return size !== null && size.width % 4 === 0 && size.height % 4 === 0;
}

export function decideTextureCook(input: TextureCookInputs): TextureCookDecision {
  const requested = textureAsksCompression(input.compress, input.drawnIn3D) ? input.format : 'none';
  // The page ships, not the frame, and its frames' settings disagree, so an encoded page is always UASTC.
  if (input.atlasTextures && input.inAtlas) {
    const encoded = input.compressTextures && input.atlasPageCompressed === true;
    return { requested, selected: encoded ? 'uastc' : 'raw', reason: 'atlas-page' };
  }
  if (!input.compressTextures) return { requested, selected: 'raw', reason: 'build-skips-assets' };
  if (!input.raster) return { requested, selected: 'raw', reason: 'not-raster' };
  if (input.compress === 'off') return { requested, selected: 'raw', reason: 'asset-opt-out' };
  if (requested === 'none') return { requested, selected: 'raw', reason: 'auto-2d' };
  if (!wholeBlocks(input.size)) return { requested, selected: 'raw', reason: 'not-block-aligned' };
  return { requested, selected: input.format, reason: 'compressed' };
}

/**
 * Auto asks for a KTX2 for a texture a mesh draws, where video memory is the cost, and not for sprites and UI, where
 * a flat PNG is often a tenth of the KTX2 to download.
 */
export function textureAsksCompression(compress: TextureCompression, drawnIn3D: boolean): boolean {
  return compress === 'on' || (compress === 'auto' && drawnIn3D);
}

/** No mesh draws a packed frame (packsIntoAtlas), so Auto never asks for one. */
export function atlasPageAsksCompression(frames: readonly TextureCompression[]): boolean {
  return frames.some((compress) => textureAsksCompression(compress, false));
}

/**
 * The asset asked for an encoding and lost it to the image itself or its folder. Opting out and a build that skips
 * assets are choices, not defeats.
 */
export function cookIntentDefeated(d: TextureCookDecision): boolean {
  if (d.requested === 'none') return false;
  if (d.reason === 'build-skips-assets') return false;
  return d.selected !== d.requested;
}

export function explainTextureCook(
  d: TextureCookDecision, size?: { width: number; height: number } | null,
): string {
  switch (d.reason) {
    case 'compressed':
      return `compressed to KTX2 (${d.selected})`;
    case 'build-skips-assets':
      return 'shipped raw — this build skips asset optimization';
    case 'asset-opt-out':
      return 'shipped raw — Compression is set to Original image on this asset';
    case 'auto-2d':
      return 'shipped raw — Compression is Auto and no mesh draws this texture';
    case 'atlas-page':
      return d.selected === 'raw'
        ? 'packed into an atlas page, which this build ships raw'
        : `packed into an atlas page, which is encoded ${d.selected} whatever a frame asks for`;
    case 'not-block-aligned':
      return `shipped raw — ${size ? `${size.width}x${size.height}` : 'its size'} `
        + 'is not a multiple of 4, which a block-compressed texture must be';
    case 'not-raster':
      return 'shipped raw — only PNG sources are encoded';
  }
}

/**
 * The Compress textures box applies Import Settings, and a playable asks for the cap on its own. Not whether an
 * encoder is loaded: the editor loads one for every project.
 */
export function appliesMaxSize(input: { compressTextures: boolean; resizeTextures?: boolean }): boolean {
  return input.compressTextures || input.resizeTextures === true;
}

/**
 * Whether the packer takes a texture in an atlas folder: a PNG no mesh draws (its UVs address the whole image), no
 * document reads sample by sample, and whose Use is not Data. The export and the inspector both decide by it.
 */
export function packsIntoAtlas(input: { path: string; drawnIn3D: boolean; preserved: boolean; use?: unknown }): boolean {
  return /\.png$/i.test(input.path) && !input.drawnIn3D && !input.preserved && input.use !== 'data';
}
