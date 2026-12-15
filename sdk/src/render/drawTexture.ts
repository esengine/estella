// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { getResourceManager } from '../wasm/resourceManager';

export type DrawTexture = number | { readonly handle: number };

export function resolveTextureId(texture: DrawTexture): number | null {
    if (typeof texture === 'number') return texture;
    if (!texture.handle) return null;
    // Device restoration can reassign the ID while the asset handle stays valid.
    return getResourceManager()?.getTextureGLId(texture.handle) || null;
}
