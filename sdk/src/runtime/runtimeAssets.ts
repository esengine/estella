// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    runtimeAssets.ts
 * @brief   Shared runtime asset primitives — the pluggable asset-fetch provider
 *          interface and the decoded-pixels → GL texture upload — used by the
 *          builder runtime loader and the spine scene loader (and any editor that
 *          drives the same load path). Kept in its own module so neither the
 *          runtime loader nor the spine loader has to import the other.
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
 * How a target supplies scene assets to the single `Assets` channel, built from
 * canonical parts instead of a bespoke provider:
 *   - `backend`  — canonical fetch (text/binary, incl. KTX2 containers)
 *   - `decodePixels` — platform image → RGBA (URL `<img>` can't reach `estella://`
 *     / WeChat package files / inlined data-URLs); `flip` is applied on upload via
 *     `createTextureFromPixels`, so decoders return top-first and ignore it
 *   - `resolveRef` — ref → resolved (extension-bearing) path; must run before the
 *     `TextureLoader` KTX2 extension check, so uuid/manifest lookup lives HERE, not
 *     in `backend.resolveUrl`. Omit for identity.
 * (Signature declared locally, not imported from TextureLoader — that module
 * imports from this one, so importing back would cycle.)
 */
export interface RuntimeAssetSource {
    backend: Backend;
    /** Refresh this source's derived lookups when a packaged manifest becomes active. */
    activateManifest?: AssetsOptions['activateManifest'];
    decodePixels(path: string, flip: boolean, maxEdge?: number): Promise<ImageLoadResult>;
    resolveRef?(ref: string): string;
    /**
     * The LOGICAL source path a ref was authored at (e.g. `assets/spine/hero.atlas`),
     * even after a content-addressed build renamed the physical file to a hash. A
     * loader that resolves a SIBLING by name — a Spine atlas naming its page PNG
     * relative to itself — needs the logical directory, which `resolveRef` (a build
     * path) has lost. Optional: a realm that stages under logical paths has nothing
     * to recover, and a caller falls back to the resolved path.
     */
    resolveAddress?(ref: string): string | null;
    /**
     * A texture as its host keeps it GPU-compressed (TextureLoader's
     * `TextureCompressedSource`). The editor's play realm supplies it, so the
     * running game holds the art compressed as the edit viewport does.
     */
    compressedTexture?(path: string): Promise<Uint8Array | 'pending' | null>;
    /**
     * Every asset path this realm ships (logical, extension-bearing). Powers
     * content-driven discovery of assets NO scene references — locale string
     * tables (`.eslocale`), which Text binds by KEY, not path. Optional: a
     * realm without it simply can't auto-load such assets (the runtime loader
     * warns when a scene needs them).
     */
    listAssetPaths?(): string[];
    /**
     * Per-texture import settings (filter/wrap/sRGB and the 9-slice border) for a
     * ref. These belong to the ASSET, not to any scene that uses it, which is why
     * they arrive through the realm's source alongside `resolveRef` rather than
     * being copied into every scene that references the texture — a copy in the
     * scene goes stale the moment the `.meta` changes.
     *
     * Optional: a realm without it renders with loader defaults. Each realm has
     * the data already — the editor from its asset database, a cooked build from
     * the `importer` block the cook copies into the ship manifest.
     */
    textureImportSettings?(ref: string): ParsedTextureImportSettings | undefined;
    /** The rectangle no pose of this spine PAIR leaves, in the skeleton's own
     *  space. Both refs, since an atlas the promise was not recorded against
     *  inherits nothing; a realm without this certifies nothing. */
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
 *  `module` is the wasm-heap marshalling vehicle; it may be null on the native
 *  (embedded-Dawn) backend, whose ResourceManager takes the bytes directly. */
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
    // Native path: the ResourceManager accepts bytes without a wasm offset.
    // The wasm embind object has no createTextureFromBytes, so web falls through
    // to the heap path below unchanged.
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
 * Upload pixels into a sub-rectangle of an existing texture. Lets the dynamic
 * glyph atlas pack glyphs individually instead of re-uploading
 * the whole atlas. `pixels` must match the texture's format (RGBA8) and the
 * rect must lie inside the texture. Throws when the engine rejects the upload.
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
    // Older packaged hosts completed the call without a status.
    if (accepted === false) {
        throw new Error(`Texture ${handle} rejected a ${width}x${height} upload at (${x}, ${y})`);
    }
}
