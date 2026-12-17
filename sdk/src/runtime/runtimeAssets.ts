// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    runtimeAssets.ts
 * @brief   The runtime asset source interface and pixel-to-texture uploads.
 *
 * Its own module so the runtime loader and the Spine loader need not import each other.
 */
import { TextureContent, type ESEngineModule, type CppResourceManager } from '../wasm';
import { samplesAsSrgb } from '../ecs/env';
import type { Backend } from '../asset/Backend';
import type { AssetsOptions } from '../asset/Assets';
import type { ImageLoadResult } from '../platform/types';
import type { ParsedTextureImportSettings } from '../asset/textureImportSettings';
import { requireResourceManager } from '../wasm/resourceManager';
import { withMalloc } from '../wasm/wasmScratch';

/**
 * How a target supplies scene assets to `Assets`. `decodePixels` returns rows top-first and
 * ignores `flip`, which the upload applies. `resolveRef` (identity when omitted) must yield the
 * extension-bearing path before TextureLoader's KTX2 check, so uuid lookup lives here, not in the backend.
 */
export interface RuntimeAssetSource {
    backend: Backend;
    /** Refresh this source's derived lookups when a packaged manifest becomes active. */
    activateManifest?: AssetsOptions['activateManifest'];
    decodePixels(path: string, flip: boolean, maxEdge?: number): Promise<ImageLoadResult>;
    resolveRef?(ref: string): string;
    /**
     * The logical path a ref was authored at, even after a content-addressed build renamed
     * the file. Loaders that resolve siblings by name (a Spine atlas's pages) need it;
     * callers fall back to the resolved path.
     */
    resolveAddress?(ref: string): string | null;
    /** A texture as the host keeps it GPU-compressed; the editor's Play realm supplies it. */
    compressedTexture?(path: string): Promise<Uint8Array | 'pending' | null>;
    /**
     * Every logical asset path this realm ships, for discovering assets no scene references
     * (`.eslocale` tables, which Text binds by key). Without it such assets are not auto-loaded.
     */
    listAssetPaths?(): string[];
    /**
     * Per-texture import settings (filter, wrap, sRGB, 9-slice border). They belong to the
     * asset, so they come from the realm rather than a scene copy that would go stale when
     * the `.meta` changes. Without it the loader defaults apply.
     */
    textureImportSettings?(ref: string): ParsedTextureImportSettings | undefined;
    /** The rectangle no pose of this skeleton-atlas pair leaves, in skeleton space. Keyed by both
     *  refs: a different atlas inherits no bound. */
    spineCulling?(skeleton: string, atlas: string):
        { x: number; y: number; width: number; height: number } | undefined;
}

export interface TextureParams {
    filterMode?: string;
    wrapMode?: string;
    /** sRGB-encoded color image (default true); see TextureImportSettings.srgb. */
    srgb?: boolean;
    /** A mip chain, rebuilt whenever the pixels change. */
    mipmaps?: boolean;
}

const FILTER_MODE_MAP: Record<string, number> = { 'nearest': 0, 'linear': 1 };
/** Set on a filter code to ask `rm_createTextureEx` for a mip chain. */
const FILTER_MIPMAPPED = 2;

/** The `rm_createTextureEx` filter code: nearest or linear, and whether it has mips. */
export function textureFilterCode(params: TextureParams): number {
    return (FILTER_MODE_MAP[params.filterMode ?? 'linear'] ?? 1) | (params.mipmaps ? FILTER_MIPMAPPED : 0);
}
const WRAP_MODE_MAP: Record<string, number> = { 'repeat': 0, 'clamp': 1, 'mirror': 2 };

/** TextureWrap ordinal used by the resource manager and the renderer. */
export function textureWrapCode(mode?: string): number {
    return WRAP_MODE_MAP[mode ?? 'clamp'] ?? 1;
}

/** Create a texture from RGBA pixels, or allocate storage when pixels are null.
 *  `module` may be null on the native backend, whose ResourceManager takes bytes directly. */
export function createTextureFromPixels(
    module: ESEngineModule | null,
    result: { width: number; height: number; pixels: Uint8Array | null },
    content: TextureContent,
    flipY: boolean = true,
    params?: TextureParams,
    owner?: CppResourceManager,
): number {
    const rm = owner ?? requireResourceManager();
    // Format code 2 = sRGB-encoded color (linear pipeline); 1 = plain RGBA8.
    const format = samplesAsSrgb(params?.srgb) ? 2 : 1;
    const { width, height, pixels } = result;
    // Only the native ResourceManager has createTextureFromBytes; web takes the heap path.
    if (rm.createTextureFromBytes) {
        const filter = params ? textureFilterCode(params) : undefined;
        const wrap = params?.wrapMode ? textureWrapCode(params.wrapMode) : undefined;
        return rm.createTextureFromBytes(width, height, pixels ?? new Uint8Array(0), format, flipY, content, filter, wrap);
    }
    if (!pixels) {
        return rm.createTextureEx(width, height, 0, 0, format, flipY, textureFilterCode(params ?? {}), textureWrapCode(params?.wrapMode), content);
    }
    if (!module) {
        throw new Error('createTextureFromPixels: a wasm module is required for the heap upload path');
    }
    return withMalloc(module, pixels.length, ptr => {
        module.HEAPU8.set(pixels, ptr);

        if (params && (params.filterMode || params.wrapMode || params.mipmaps) && rm.createTextureEx) {
            const filter = textureFilterCode(params);
            const wrap = textureWrapCode(params.wrapMode);
            return rm.createTextureEx(width, height, ptr, pixels.length, format, flipY, filter, wrap, content);
        }
        return rm.createTexture(width, height, ptr, pixels.length, format, flipY, content);
    });
}

/**
 * A 2D texture array of same-size RGBA8 layers, for a `textureArray` material param (`Material.tex(handle)`).
 * Layers go up in the rows given, never flipped, and are fixed: there is no sub-rectangle update. Pass
 * `TextureContent.Retained` for an array that must survive a device loss. Returns 0 when the engine refuses it.
 */
export function createTextureArrayFromPixels(
    module: ESEngineModule | null,
    source: { width: number; height: number; layers: readonly Uint8Array[] },
    content: TextureContent,
    params?: TextureParams,
    owner?: CppResourceManager,
): number {
    const { width, height, layers } = source;
    const layerBytes = width * height * 4;
    if (layers.length === 0 || layers.some((layer) => layer.length !== layerBytes)) {
        throw new Error(`createTextureArrayFromPixels: every layer must be ${width}x${height} RGBA8 (${layerBytes} bytes)`);
    }
    const rm = owner ?? requireResourceManager();
    const format = samplesAsSrgb(params?.srgb) ? 2 : 1;
    const filter = params ? textureFilterCode(params) : -1;
    const wrap = textureWrapCode(params?.wrapMode);
    const total = layerBytes * layers.length;
    // The native upload takes a packed byte view, with the layers in source order.
    if (rm.createTextureArrayFromBytes) {
        const bytes = new Uint8Array(total);
        layers.forEach((layer, i) => bytes.set(layer, i * layerBytes));
        return rm.createTextureArrayFromBytes(width, height, layers.length, bytes, format, filter, wrap, content);
    }
    if (!rm.createTextureArray || !module) {
        throw new Error('createTextureArrayFromPixels: needs the wasm ResourceManager and its heap');
    }
    return withMalloc(module, total, ptr => {
        if (!ptr) return 0;
        layers.forEach((layer, i) => module.HEAPU8.set(layer, ptr + i * layerBytes));
        return rm.createTextureArray!(width, height, layers.length, ptr, total, format, filter, wrap, content);
    });
}

/**
 * Upload RGBA8 pixels into a sub-rectangle inside an existing texture. Throws when the
 * engine rejects the upload.
 */
export function updateTextureSubregion(
    module: ESEngineModule | null,
    handle: number,
    x: number,
    y: number,
    width: number,
    height: number,
    pixels: Uint8Array,
    owner?: CppResourceManager,
): void {
    if (width <= 0 || height <= 0) return;
    if (pixels.length === 0) throw new Error('A nonempty texture region needs pixel data');
    const rm = owner ?? requireResourceManager();
    // Native byte path (no wasm heap); web embind lacks it and takes the heap path.
    let accepted: boolean | void;
    if (rm.updateTextureSubregionFromBytes) {
        accepted = rm.updateTextureSubregionFromBytes(handle, x, y, width, height, pixels);
    } else if (rm.updateTextureSubregion && module) {
        accepted = withMalloc(module, pixels.length, ptr => {
            if (!ptr) return false;
            module.HEAPU8.set(pixels, ptr);
            return rm.updateTextureSubregion(handle, x, y, width, height, ptr, pixels.length);
        });
    } else {
        accepted = false;
    }
    // Some packaged hosts return no status; only an explicit false is a rejection.
    if (accepted === false) {
        throw new Error(`Texture ${handle} rejected a ${width}x${height} upload at (${x}, ${y})`);
    }
}
