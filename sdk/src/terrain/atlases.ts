// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    atlases.ts
 * @brief   The atlases a ground's pages are drawn from (pages.ts): made blank, and refilled by forgetting the pages.
 */
import type { App } from '../app/app';
import { createTextureFromPixels } from '../runtime/runtimeAssets';
import { getResourceManager, provideTextureContent, withdrawTextureContent } from '../wasm/resourceManager';
import { TextureContent } from '../wasm';
import { Renderer, type RenderTargetHandle } from '../render/renderer';

/** A ground's atlases, and the render targets they are the pictures of when pages can be drawn into them (pageBake.ts). */
export interface PageAtlases {
    textures: number[];
    /** One per texture, or empty: the atlases are plain textures and take uploads only. */
    targets: RenderTargetHandle[];
}

export function releasePageAtlases(textures: readonly number[], targets: readonly RenderTargetHandle[] = []): void {
    const rm = getResourceManager();
    for (const handle of textures) {
        if (!handle) continue;
        withdrawTextureContent(handle);
        rm?.releaseTexture(handle);
    }
    for (const target of targets) Renderer.releaseRenderTarget(target);
}

/** Render target flags: linear filtering (2). */
const TARGET_FLAGS = 2;

/**
 * A complete set of blank atlases (heights, paint, and optionally paint2). A refused allocation releases the incomplete set.
 * The device keeps no copy: a page is made from the source whenever it is wanted, so after a loss `forget` drops them all and they are
 * made again. That leaves the atlases the blank storage they come back with, which is their content, and pays the device for them.
 *
 * `drawn` asks for atlases the GPU can draw pages into: render targets, which take uploads as well. A device that keeps a target
 * through a loss hands it back blank without telling its owner, so whoever draws into these watches the device's generation.
 */
export function createPageAtlases(app: App, count: number, size: number, forget: () => void, pairedPaint = false, drawn = false): PageAtlases {
    const heightOf = (i: number): number => pairedPaint && i === 1 ? 2 * size : size;
    const rm = getResourceManager();
    if (drawn) {
        const targets: RenderTargetHandle[] = [], textures: number[] = [];
        try {
            for (let i = 0; i < count && rm?.wrapDeviceTexture; i++) {
                const target = Renderer.createRenderTarget(size, heightOf(i), TARGET_FLAGS);
                if (target) targets.push(target);
                const id = target ? Renderer.getTargetTexture(target) : 0;
                const texture = id ? rm.wrapDeviceTexture(id, size, heightOf(i)) : 0;
                if (!texture) break;
                textures.push(texture);
            }
            if (textures.length === count) return { textures, targets };
        } finally {
            if (textures.length !== count) {
                for (const texture of textures) rm?.releaseTexture(texture);
                for (const target of targets) Renderer.releaseRenderTarget(target);
            }
        }
    }
    // With no render target set, allocate plain atlases for CPU-produced pages.
    const params = { filterMode: 'linear', wrapMode: 'clamp', srgb: false } as const;
    const textures: number[] = [];
    try {
        for (let i = 0; i < count; i++) {
            // Stock layered ground keeps both four-channel weight maps in one sampler.
            const handle = createTextureFromPixels(app.wasmModule, { width: size, height: heightOf(i), pixels: null }, TextureContent.Composed, false, params);
            if (!handle) return { textures: [], targets: [] };
            textures.push(handle);
        }
    } finally {
        if (textures.length !== count) for (const texture of textures) rm?.releaseTexture(texture);
    }
    for (const handle of textures) {
        provideTextureContent(handle, () => { forget(); getResourceManager()?.restoreTextureContent?.(handle); return true; });
    }
    return { textures, targets: [] };
}
