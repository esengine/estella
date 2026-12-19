// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    canvasTexture.ts
 * @brief   A texture re-taken from a live canvas, behind a handle that never changes.
 * @details Same upload conventions as TextureLoader (glTextureUpload.ts); clamped, mipmapped only when asked, `update()`.
 */
import { TextureContent, type ESEngineModule } from '../wasm';
import { withMalloc } from '../wasm/wasmScratch';
import { samplesAsSrgb } from '../ecs/env';
import {
    provideTextureContent, requireResourceManager, withdrawTextureContent,
} from '../wasm/resourceManager';
import type { App } from '../app/app';
import { textureFilterCode } from '../runtime/runtimeAssets';
import {
    uploadBoundTextureImage, applyBoundTextureSampling, findWebGL2Context, handOverNewTexture,
    writeDeviceTexture, readBitmapTexels, type GlImageSource,
} from './glTextureUpload';

/** A texture backed by a canvas someone else draws on. */
export interface CanvasTexture {
    /** The engine texture handle — stable across every {@link update}. */
    readonly handle: number;
    /** Size of the last upload. Follows the source when it is resized. */
    readonly width: number;
    readonly height: number;
    /** Re-take the source's current content. Cheap to call, not free: one
     *  `texImage2D` of the whole surface. Callers gate on visibility. */
    update(): void;
    /** End it: the device frees the texture and the handle is dead afterwards. */
    destroy(): void;
}

/** How a {@link createCanvasTexture} texture is sampled. */
export interface CanvasTextureOptions {
    /**
     * A mip chain, rebuilt at every {@link CanvasTexture.update}, with anisotropic filtering where the device has it. Ask for it when
     * the canvas is drawn smaller than its own size or at a slant, as a sign seen across a 3D scene is: without one, each screen pixel
     * reads a few texels of the full image, so lettering goes soft and crawls as the camera moves. Default false, for a panel drawn
     * at its own size and redrawn every frame, where a chain is never read and its rebuild is the cost.
     */
    mipmaps?: boolean;
}

/** Wrap `source` in an engine texture and take its content once. Null where there is no WebGL2 context. */
export function createCanvasTexture(
    app: App | null | undefined,
    source: GlImageSource,
    options?: CanvasTextureOptions,
): CanvasTexture | null {
    const module = app?.wasmModule;
    const gl = findWebGL2Context(module?.GL);
    if (!module || (!gl && !module.renderThread_enabled?.())) return null;
    const mipmaps = options?.mipmaps ?? false;
    let size = { width: source.width, height: source.height };
    const take = (ctx: WebGL2RenderingContext): void => {
        uploadBoundTextureImage(ctx, source, true);
        size = { width: source.width, height: source.height };
    };
    const handle = gl ? handOverNewTexture(module, gl, (ctx) => {
        take(ctx);
        // Builds the first chain when there is to be one.
        applyBoundTextureSampling(ctx, { filter: 'linear', wrap: 'clamp', mipmaps });
    }, { width: size.width, height: size.height, content: TextureContent.Canvas })
        : uploadCanvasBytes(module, source, 0, true, mipmaps);
    if (!handle) return null;
    const update = (restore: boolean): boolean => {
        if (gl) {
            return writeDeviceTexture(module, handle, (ctx) => {
                take(ctx);
                // A new level 0 under the old chain samples the old picture wherever the canvas is drawn small.
                if (mipmaps) ctx.generateMipmap(ctx.TEXTURE_2D);
            });
        }
        if (!uploadCanvasBytes(module, source, handle, restore || size.width !== source.width || size.height !== source.height, mipmaps)) return false;
        size = { width: source.width, height: source.height };
        return true;
    };

    // After a device loss the canvas itself is untouched, so the content comes
    // back by taking it again — into whatever texture the device rebuilt.
    provideTextureContent(handle, () => {
        if (!update(true)) return false;
        requireResourceManager().restoreTextureContent?.(handle);
        return true;
    });

    let alive = true;
    return {
        handle,
        get width() { return size.width; },
        get height() { return size.height; },
        update() {
            if (!alive) return;
            update(false);
        },
        destroy() {
            if (!alive) return;
            alive = false;
            withdrawTextureContent(handle);
            requireResourceManager().releaseTexture(handle);
        },
    };
}

// The source is a page object. Copy texels across the wasm boundary and keep
// the worker-owned texture handle stable through resize and device recovery. The device rebuilds a chain when the pixels change.
function uploadCanvasBytes(module: ESEngineModule, source: GlImageSource, handle: number, replace: boolean, mipmaps: boolean): number {
    const { width, height } = source;
    if (!width || !height) return 0;
    const pixels = readBitmapTexels(source, width, height, true);
    if (!pixels) return 0;
    const rm = requireResourceManager();
    return withMalloc(module, pixels.length, ptr => {
        module.HEAPU8.set(pixels, ptr);
        if (!replace) {
            rm.updateTextureSubregion(handle, 0, 0, width, height, ptr, pixels.length);
            return handle;
        }
        const fresh = rm.createTextureEx(width, height, ptr, pixels.length, samplesAsSrgb() ? 2 : 1,
            false, textureFilterCode({ filterMode: 'linear', mipmaps }), 1, TextureContent.Canvas);
        if (!handle || !fresh) return fresh;
        const moved = rm.adoptTextureContent?.(handle, fresh);
        rm.releaseTexture(fresh);
        return moved ? handle : 0;
    });
}
