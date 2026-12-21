// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    glTextureUpload.ts
 * @brief   Uploads a JS image to the device with the engine's orientation, color-space and sampler conventions.
 * @details Acts on the bound TEXTURE_2D, so first upload and re-upload share it.
 */
import { samplesAsSrgb } from '../ecs/env';
import { glWrapMode, type TextureWrap } from './glTexParams';
import type { PlatformCanvas, PlatformImage } from '../platform/types';
import { requireResourceManager } from '../wasm/resourceManager';
import { platformCreateCanvas } from '../platform/base';
import type { CppResourceManager, ESEngineModule, TextureContent } from '../wasm';

/** Anything WebGL will take directly as texture content. */
export type GlImageSource = PlatformImage | PlatformCanvas | ImageBitmap;

/** How a source should be sampled once it is on the GPU. */
export interface TextureSampling {
    readonly filter?: 'linear' | 'nearest';
    readonly wrap?: TextureWrap;
    readonly mipmaps?: boolean;
    /** Levels already uploaded: more than one samples them as a mip chain and
     *  generates none — a compressed texture cannot generate one. */
    readonly levels?: number;
}

/**
 * Upload `source` into the bound texture. `flip` is for element and pixel sources; an ImageBitmap bakes its
 * orientation at decode. `srgb` is the authored flag; the internal format is decided here.
 */
export function uploadBoundTextureImage(
    gl: WebGL2RenderingContext,
    source: GlImageSource,
    flip: boolean,
    srgb?: boolean,
): void {
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip ? 1 : 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    // Linear pipeline: color textures store sRGB-encoded — the sampler
    // linearizes in hardware. Data textures (normal maps) opt out.
    const internalFormat = samplesAsSrgb(srgb) ? gl.SRGB8_ALPHA8 : gl.RGBA;
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
    // Left where every other upload expects it, not where this one wanted it.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
}

const MAX_ANISOTROPY = 16;
const anisotropyByContext = new WeakMap<object, { name: number; most: number } | null>();

function anisotropyOf(gl: WebGL2RenderingContext): { name: number; most: number } | null {
    let known = anisotropyByContext.get(gl);
    if (known === undefined) {
        const ext = typeof gl.getExtension === 'function' ? gl.getExtension('EXT_texture_filter_anisotropic') : null;
        const most = ext ? Math.min(MAX_ANISOTROPY, Number(gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1) : 1;
        known = ext && most > 1 ? { name: ext.TEXTURE_MAX_ANISOTROPY_EXT, most } : null;
        anisotropyByContext.set(gl, known);
    }
    return known;
}

/**
 * Give the bound texture its sampler state, generating mipmaps when it is to
 * have them — one call, because "has mipmaps" and "uses a mipmap min-filter"
 * are the same decision and a texture that disagrees with itself samples black.
 */
export function applyBoundTextureSampling(gl: WebGL2RenderingContext, sampling?: TextureSampling): void {
    const filter = sampling?.filter ?? 'linear';
    const uploaded = sampling?.levels ?? 1;
    const useMipmaps = uploaded > 1 || (sampling?.mipmaps ?? true);
    const glMinFilter = filter === 'nearest'
        ? (useMipmaps ? gl.NEAREST_MIPMAP_NEAREST : gl.NEAREST)
        : (useMipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, glMinFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === 'nearest' ? gl.NEAREST : gl.LINEAR);
    const glWrap = glWrapMode(gl, sampling?.wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, glWrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, glWrap);
    // A chain that stops before 1x1 is complete only when told where it ends.
    if (uploaded > 1) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, uploaded - 1);
    else if (useMipmaps) gl.generateMipmap(gl.TEXTURE_2D);
    const slant = anisotropyOf(gl);
    if (slant) gl.texParameterf(gl.TEXTURE_2D, slant.name, useMipmaps && filter !== 'nearest' ? slant.most : 1);
}

// =============================================================================
// The device's texture
// =============================================================================

function isWebGL2(ctx: unknown): ctx is WebGL2RenderingContext {
    return !!ctx && typeof (ctx as WebGL2RenderingContext).texStorage2D === 'function';
}

/**
 * The engine's WebGL2 context, looked up through emscripten's GL bookkeeping.
 * Duck-typed on `texStorage2D`: WeChat MiniGames have no `WebGL2RenderingContext`
 * global, where an `instanceof` check THREW and read as "no context", refusing
 * every KTX2 texture. Falls back to any registered context when none is current.
 */
export function findWebGL2Context(glObj: ESEngineModule['GL'] | undefined): WebGL2RenderingContext | null {
    try {
        const current = glObj?.currentContext?.GLctx;
        if (isWebGL2(current)) return current;
        for (const rec of glObj?.contexts ?? []) {
            if (rec && isWebGL2(rec.GLctx)) return rec.GLctx;
        }
    } catch {
        // fall through — treated as "no WebGL2 context"
    }
    return null;
}

/** Run `fn` with `texture` bound and restore the unit: the device skips binds it believes are current. */
function withBoundTexture<R>(gl: WebGL2RenderingContext, texture: WebGLTexture, fn: () => R): R {
    const previous = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    try {
        return fn();
    } finally {
        gl.bindTexture(gl.TEXTURE_2D, previous);
    }
}

/** Files a JS-made object as emscripten's own `glGen*` does: a binding query answers with `name`. */
function nameInPool<T extends object>(pool: Record<number, T | null>, id: number, object: T): void {
    (object as T & { name?: number }).name = id;
    pool[id] = object;
}

/** What a texture handed to the device is, beyond its pixels. */
export interface HandOverDesc {
    width: number;
    height: number;
    /** Who refills it after a device loss (see {@link TextureContent}). */
    content: TextureContent;
    /** On-GPU bytes for the residency budget, when they are not width*height*4. */
    gpuBytes?: number;
}

/**
 * Create a GL texture, let `write` fill the bound texture, and hand it to the
 * device; returns the engine handle. The device owns it from here — it deletes the
 * object with the handle and builds a replacement after a loss, so nothing outside
 * this file may keep the WebGLTexture.
 */
export function handOverNewTexture(
    module: ESEngineModule,
    gl: WebGL2RenderingContext,
    write: (gl: WebGL2RenderingContext) => void,
    desc: HandOverDesc,
    owner?: CppResourceManager,
): number {
    const texture = gl.createTexture();
    if (!texture) throw new Error('the GL context gave no texture (is it lost?)');
    let id: number | undefined;
    let handle = 0;
    try {
        withBoundTexture(gl, texture, () => write(gl));
        const rm = owner ?? requireResourceManager();
        const glObj = module.GL;
        id = glObj.getNewId(glObj.textures);
        nameInPool(glObj.textures, id, texture);
        handle = desc.gpuBytes !== undefined && rm.registerExternalTextureSized
            ? rm.registerExternalTextureSized(id, desc.width, desc.height, desc.gpuBytes, desc.content)
            : rm.registerExternalTexture(id, desc.width, desc.height, desc.content);
        return handle;
    } finally {
        if (!handle) {
            if (id !== undefined && module.GL.textures[id] === texture) delete module.GL.textures[id];
            gl.deleteTexture(texture);
        }
    }
}

/**
 * Write into the texture the device has behind `handle` RIGHT NOW.
 *
 * After a device loss that is a different native object, so a caller that kept
 * its own would be uploading into a dead one — which is exactly how a video came
 * back blank. False when there is no context or the handle has no texture yet.
 */
export function writeDeviceTexture(
    module: ESEngineModule | null | undefined,
    handle: number,
    write: (gl: WebGL2RenderingContext) => void,
): boolean {
    const gl = findWebGL2Context(module?.GL);
    if (!gl || !module || !handle) return false;
    // The backend's own name, asked for at every write: the id a handle resolves
    // to is a different object after every device loss.
    const id = requireResourceManager().getTextureNativeId?.(handle) ?? 0;
    const texture = id ? module.GL.textures[id] : null;
    if (!texture) return false;
    withBoundTexture(gl, texture, () => write(gl));
    requireResourceManager().noteTextureWritten?.(handle);
    return true;
}

/** The GL context pixels are read through, made once; null where there is none (a host without WebGL2, a test). */
// A context of its own, never the device's: nothing it makes is a texture the device can lose.
let readbackGl: WebGL2RenderingContext | null | undefined;
function readbackContext(): WebGL2RenderingContext | null {
    if (readbackGl !== undefined) return readbackGl;
    readbackGl = null;
    try {
        const canvas = platformCreateCanvas(1, 1);
        // A platform canvas is typed for 2D alone; on the hosts that have WebGL it is a DOM or offscreen canvas and answers for it too.
        const gl = (canvas as unknown as { getContext(kind: string, options?: object): unknown })
            .getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false }) as WebGL2RenderingContext | null;
        if (gl && typeof gl.texImage2D === 'function' && typeof gl.readPixels === 'function') readbackGl = gl;
    } catch {
        readbackGl = null;
    }
    return readbackGl;
}

/**
 * The texels of a decoded bitmap exactly as the file has them, through a texture rather than a canvas. A 2D canvas keeps its pixels premultiplied, so
 * the colour of a texel that is clear is gone by the time it is read back, and a texture that carries data in its colour under a clear alpha (a weight map
 * the ground is mixed by) comes out black. A texture keeps what it is given.
 */
export function readBitmapTexels(image: GlImageSource, width: number, height: number, flip = false): Uint8Array | null {
    const gl = readbackContext();
    if (!gl || width > gl.getParameter(gl.MAX_TEXTURE_SIZE) || height > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    try {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image as TexImageSource);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return gl.getError() === gl.NO_ERROR ? pixels : null;
    } catch {
        return null;
    } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(texture);
    }
}

/**
 * Names a framebuffer the platform owns (an immersive XR session's layer) in the module's GL object pool, so the device can
 * bind it by that name (`Renderer.setScreenTarget`). Here, beside the textures, because this file is the one place the SDK
 * reaches into that pool. Answers 0 when the module has no framebuffer pool to name it in. The device never deletes it.
 */
export function nameExternalFramebuffer(module: ESEngineModule, framebuffer: WebGLFramebuffer): number {
    const pool = module.GL?.framebuffers;
    if (!pool) return 0;
    const id = module.GL.getNewId(pool);
    nameInPool(pool, id, framebuffer);
    return id;
}

/** Takes back a name {@link nameExternalFramebuffer} gave, when the platform's framebuffer is gone. */
export function forgetExternalFramebuffer(module: ESEngineModule, id: number): void {
    const pool = module.GL?.framebuffers;
    if (pool && id) delete pool[id];
}
