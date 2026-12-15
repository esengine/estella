// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { resolveTextureId, type DrawTexture } from './drawTexture';
import { Renderer } from './renderer';
import { getResourceManager, requireResourceManager } from '../wasm/resourceManager';

export const TextureFilter = {
    Nearest: 0,
    Linear: 1,
} as const;

export type TextureFilter = (typeof TextureFilter)[keyof typeof TextureFilter];

export const TextureWrap = {
    Repeat: 0,
    ClampToEdge: 1,
    MirroredRepeat: 2,
} as const;

export type TextureWrap = (typeof TextureWrap)[keyof typeof TextureWrap];

/** @internal Samplers can change independently of materials. Share lookups only within one projection pass. */
export function projectionTextureWrap(): (id: number) => number {
    const resources = getResourceManager();
    let wraps: Map<number, number> | undefined;
    return id => {
        if (!id) return -1;
        const known = wraps?.get(id);
        if (known !== undefined) return known;
        const wrap = resources?.getTextureWrap?.(id) ?? -1;
        (wraps ??= new Map()).set(id, wrap);
        return wrap;
    };
}

/** @internal The world length after which a tiled sampler returns to the same orientation. */
export function textureRepeatPeriod(tile: number, wrap: number): number {
    if (!(tile > 0) || !Number.isFinite(tile)) return 0;
    if (wrap === TextureWrap.Repeat) return tile;
    return wrap === TextureWrap.MirroredRepeat ? tile * 2 : 0;
}

/** @internal One axis of a world texture, with clamped axes still reaching the authored edge. */
export function textureProjectionPhase(coordinate: number, tile: number, wrap: number): number {
    const period = textureRepeatPeriod(tile, wrap);
    return (period ? coordinate % period : coordinate) / tile;
}

/** Set both filters and clamp both axes. Pass a loaded texture object or a numeric device ID. */
export function setTextureFilter(texture: DrawTexture, filter: TextureFilter): void {
    setTextureParams(texture, filter, filter, TextureWrap.ClampToEdge, TextureWrap.ClampToEdge);
}

/** Set both wrap axes with linear filtering. Pass a loaded texture object or a numeric device ID. */
export function setTextureWrap(texture: DrawTexture, wrap: TextureWrap): void {
    setTextureParams(texture, TextureFilter.Linear, TextureFilter.Linear, wrap, wrap);
}

/** Pass the loaded texture object (skipped while unavailable) or a device ID. A bare asset handle is not a device ID. */
export function setTextureParams(
    texture: DrawTexture,
    minFilter: TextureFilter,
    magFilter: TextureFilter,
    wrapS: TextureWrap,
    wrapT: TextureWrap,
): void {
    const id = resolveTextureId(texture);
    if (id !== null) Renderer.setTextureParams(id, minFilter, magFilter, wrapS, wrapT);
}

/** The texture's 9-slice border in texels, shared by every NineSlice `UIVisual`. Set at load; call to re-slice. */
export function setTextureSliceBorder(
    textureId: number,
    left: number,
    right: number,
    top: number,
    bottom: number,
): void {
    requireResourceManager().setTextureMetadata(textureId, left, right, top, bottom);
}
