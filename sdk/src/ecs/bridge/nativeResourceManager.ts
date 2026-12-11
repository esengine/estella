// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
//
// The native ResourceManager — the embedded-Dawn sibling of the embind-bound C++
// ResourceManager. It presents the CppResourceManager surface the SDK's asset
// pipeline consumes (createTexture / releaseTexture / getTextureDimensions), so
// the real Assets channel + TextureLoader run on the native core unchanged.
//
// The one wasm-specific op in the texture path — marshal RGBA into the wasm heap,
// then call embind createTexture(ptr) — becomes createTextureFromBytes here: the
// native host can upload directly from the JS-owned bytes through the shared
// texture creation implementation. This mirrors how createNativeRegistry composes
// the ECS over es_* host globals; the same single generated/marshalling
// philosophy, one more backend. The upload helpers (runtimeAssets, TextureLoader)
// prefer this byte method when present, so web (embind, no such method) stays
// byte-identical.

import { TextureContent, type CppResourceManager } from '../../wasm';
import { RESOURCE_BINDINGS, TEXT_BINDINGS } from './nativeBindings';

/** `rm_createTextureEx` filter/wrap codes, for the case with no import settings.
 *  They spell out what the plain `rm_createTexture` path does, so the two agree. */
const FILTER_LINEAR = 1;
const WRAP_CLAMP_TO_EDGE = 1;

/** Invoke a host-provided global by name; throws if the host did not bind it
 *  (these are part of the native ResourceManager contract). */
function hostCall(scope: Record<string, unknown>, name: string, args: unknown[]): unknown {
    const fn = scope[name];
    if (typeof fn !== 'function') {
        throw new Error(`native host binding "${name}" is missing`);
    }
    return (fn as (...a: unknown[]) => unknown)(...args);
}

/** Optional host global — returns undefined (and does nothing) when unbound, for
 *  the residency/budget hooks a minimal host may not provide yet. */
function hostCallOpt(scope: Record<string, unknown>, name: string, args: unknown[]): unknown {
    const fn = scope[name];
    if (typeof fn !== 'function') return undefined;
    return (fn as (...a: unknown[]) => unknown)(...args);
}

/**
 * The host's QuickJS globals supply the texture operations in {@link RESOURCE_BINDINGS}.
 * Hosts with both path lookup and invalidation can revive a released texture after a scene change.
 */
export function createNativeResourceManager(
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): CppResourceManager {
    const rm: Partial<CppResourceManager> = {
        // Prefer the host's direct byte upload. Older hosts use the generated
        // wrapper around the heap-based entry point.
        // Absent import settings mean the defaults the plain `rm_createTexture`
        // path applies — Linear filtering, ClampToEdge wrap (Texture::create's
        // pixel overload) — so a texture with no settings uploads identically.
        createTextureFromBytes: (
            width, height, pixels, format, flipY, content, filterMode, wrapMode,
        ): number => {
            const filter = filterMode ?? FILTER_LINEAR;
            const wrap = wrapMode ?? WRAP_CLAMP_TO_EDGE;
            if (typeof scope[RESOURCE_BINDINGS.createTextureBytes] === 'function') {
                return hostCall(scope, RESOURCE_BINDINGS.createTextureBytes,
                    [width, height, pixels, format, flipY, filter, wrap, content]) as number;
            }
            return hostCall(scope, RESOURCE_BINDINGS.createTexture,
                [width, height, pixels, pixels.length, format, flipY, filter, wrap, content]) as number;
        },

        createTextureArrayFromBytes: (width, height, layers, pixels, format, filterMode, wrapMode, content): number => {
            if (typeof scope[RESOURCE_BINDINGS.createTextureArrayBytes] === 'function') {
                return hostCall(scope, RESOURCE_BINDINGS.createTextureArrayBytes,
                    [width, height, layers, pixels, format, filterMode, wrapMode, content]) as number;
            }
            return hostCall(scope, RESOURCE_BINDINGS.createTextureArray,
                [width, height, layers, pixels, pixels.length, format, filterMode, wrapMode, content]) as number;
        },

        // The host transcodes KTX2 (basis) and uploads the blocks:
        // { id, width, height, format, blockRefused } → { handle, ... }. A host
        // without the last two leaves them undefined, never a compressed answer.
        createTextureFromKTX2: (bytes, srgb, mipmaps = true, maxEdge = 0, content = TextureContent.Asset) => {
            const r = hostCall(scope, RESOURCE_BINDINGS.createTextureKTX2, [bytes, srgb, mipmaps, maxEdge, content]) as
                { id: number; width: number; height: number;
                  format?: number; blockRefused?: boolean } | null;
            return r
                ? { handle: r.id, width: r.width, height: r.height,
                    format: r.format, blockRefused: r.blockRefused }
                : null;
        },

        updateTextureSubregionFromBytes: (handle, x, y, width, height, pixels): boolean => {
            if (typeof scope[TEXT_BINDINGS.updateTextureSubregionBytes] === 'function') {
                return hostCall(scope, TEXT_BINDINGS.updateTextureSubregionBytes, [handle, x, y, width, height, pixels]) !== false;
            }
            if (typeof scope[TEXT_BINDINGS.updateTextureSubregion] !== 'function') return false;
            return hostCall(scope, TEXT_BINDINGS.updateTextureSubregion,
                [handle, x, y, width, height, pixels, pixels.length]) !== false;
        },

        // The id a draw command binds a texture by. Named for GL because that is
        // where it started, but the engine returns `Texture::getId()` on every
        // backend — the glyph atlas passes it straight to the text batch. The
        // host reads it off the same ResourceManager it created the texture in.
        getTextureGLId: (handle): number =>
            hostCall(scope, TEXT_BINDINGS.getTextureRenderId, [handle]) as number,

        getTextureRevision: (handle): number =>
            (hostCallOpt(scope, RESOURCE_BINDINGS.getTextureRevision, [handle]) as number | undefined) ?? 0,
        getTextureWrap: (handle): number =>
            (hostCallOpt(scope, RESOURCE_BINDINGS.getTextureWrap, [handle]) as number | undefined) ?? -1,

        releaseTexture: (handle): void => {
            hostCallOpt(scope, RESOURCE_BINDINGS.releaseTexture, [handle]);
        },

        releaseShader: (handle): void => {
            hostCall(scope, 'es_rm_releaseShader', [handle]);
        },

        wrapDeviceTexture: (textureId, width, height): number =>
            (hostCallOpt(scope, RESOURCE_BINDINGS.wrapDeviceTexture, [textureId, width, height]) as number | undefined) ?? 0,

        // Publish the residency key chosen by the texture loader on hosts with a native cache.
        registerTextureWithPath: (handle, path): void => {
            hostCallOpt(scope, RESOURCE_BINDINGS.registerTextureWithPath, [handle, path]);
        },

        // A texture's nine-slice border, from its import settings. Without it a
        // UIVisual that takes its border from the texture draws as one stretched
        // quad on a device — the corners of a rounded panel come out square.
        setTextureOutlinePoint: (handle, index, count, u, v): void => {
            hostCallOpt(scope, RESOURCE_BINDINGS.setTextureOutlinePoint, [handle, index, count, u, v]);
        },
        setTextureMetadata: (handle, left, right, top, bottom): void => {
            hostCallOpt(scope, RESOURCE_BINDINGS.setTextureMetadata, [handle, left, right, top, bottom]);
        },

        getTextureDimensions: (handle): { width: number; height: number } | null =>
            (hostCallOpt(scope, RESOURCE_BINDINGS.getTextureDimensions, [handle]) as
                { width: number; height: number } | null | undefined) ?? null,

        // The engine applies RuntimeConfig.textureCacheBudget at startup; forward it
        // to the native pool when the host wires it, else no-op (eviction off).
        setTextureBudget: (bytes): void => {
            const binding = typeof scope.es_rm_setTextureBudget === 'function' ? 'es_rm_setTextureBudget' : 'es_setTextureBudget';
            hostCallOpt(scope, binding, [bytes]);
        },
    };

    // A warm hit is valid only on hosts that can sever the same key after an edit.
    const acquire = scope.es_rm_acquireTextureByPath;
    const invalidate = scope.es_rm_invalidateTexturePath;
    if (typeof acquire === 'function' && typeof invalidate === 'function') {
        rm.acquireTextureByPath = path => acquire(path) as number;
        rm.invalidateTexturePath = path => invalidate(path) as boolean;
    }
    const adopt = scope.es_rm_adoptTextureContent;
    if (typeof adopt === 'function') rm.adoptTextureContent = (target, source) => adopt(target, source) as boolean;
    const trim = scope.es_rm_trimTextureCache;
    if (typeof trim === 'function') rm.trimTextureCache = () => trim() as number;
    const setRetained = scope.es_rm_setRetainedBudget;
    if (typeof setRetained === 'function') rm.setRetainedBudget = bytes => { setRetained(bytes); };

    // The heap-pointer / GL / bitmap-font surface is not reachable on native (the
    // asset path takes the byte upload above); fail loud rather than silently
    // corrupt if some path ever calls one.
    const unsupported = (name: string) => (): never => {
        throw new Error(`native ResourceManager: ${name} is not supported (no wasm heap / GL on the embedded-Dawn core)`);
    };
    rm.createTexture = unsupported('createTexture(ptr)');
    rm.createTextureEx = unsupported('createTextureEx(ptr)');
    rm.registerExternalTexture = unsupported('registerExternalTexture');
    rm.registerExternalTextureSized = unsupported('registerExternalTextureSized');

    return rm as CppResourceManager;
}
