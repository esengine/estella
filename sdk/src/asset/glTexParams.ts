// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    glTexParams.ts
 * @brief   Wrap-mode to GL enum, shared by the RGBA and compressed upload paths.
 */

export type TextureWrap = 'repeat' | 'clamp' | 'mirror';

/**
 * How an image wraps when its import settings do not say: it repeats, on every upload path. Engine-made
 * textures (lookup tables, shadow maps) clamp.
 */
export const DEFAULT_IMAGE_WRAP: TextureWrap = 'repeat';

/** WebGL wrap-mode enum for a wrap string. Unknown / undefined → {@link DEFAULT_IMAGE_WRAP}. */
export function glWrapMode(gl: WebGL2RenderingContext, wrap: TextureWrap | undefined): number {
    const mode = wrap ?? DEFAULT_IMAGE_WRAP;
    return mode === 'clamp' ? gl.CLAMP_TO_EDGE
        : mode === 'mirror' ? gl.MIRRORED_REPEAT
        : gl.REPEAT;
}
