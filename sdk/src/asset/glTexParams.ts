// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    glTexParams.ts
 * @brief   Shared WebGL texture-parameter mapping. The wrap-mode → GL enum was
 *          duplicated byte-for-byte in the RGBA (TextureLoader) and compressed
 *          (compressed.ts) upload paths; this is its single source.
 *
 *          Filter used to stay per-path, because only the RGBA path chose
 *          mipmap min-filters. It no longer does: whole sampler state is
 *          {@link ../glTextureUpload#applyBoundTextureSampling}, which takes
 *          "has mipmaps" as the one input the two paths actually differed on.
 */

export type TextureWrap = 'repeat' | 'clamp' | 'mirror';

/**
 * What an image does past its edge when its import settings do not say: it repeats. One answer for every way an image
 * reaches the GPU. The WebGL upload repeated and the engine's pixel upload clamped, so the same picture tiled on one
 * backend and smeared its last row of texels on another, and on WebGL itself turned from one to the other when a size
 * limit sent it down the pixel path. A texture the engine makes for itself (a lookup table, a shadow map) is not an
 * image and keeps its own default, which is to clamp.
 */
export const DEFAULT_IMAGE_WRAP: TextureWrap = 'repeat';

/** WebGL wrap-mode enum for a wrap string. Unknown / undefined → {@link DEFAULT_IMAGE_WRAP}. */
export function glWrapMode(gl: WebGL2RenderingContext, wrap: TextureWrap | undefined): number {
    const mode = wrap ?? DEFAULT_IMAGE_WRAP;
    return mode === 'clamp' ? gl.CLAMP_TO_EDGE
        : mode === 'mirror' ? gl.MIRRORED_REPEAT
        : gl.REPEAT;
}
