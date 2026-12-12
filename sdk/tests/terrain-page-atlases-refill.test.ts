// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A ground's page atlases are owed after a device loss, so their refill runs: it forgets the pages, which are made again as they
 *        are wanted, and pays the device for the blank storage the atlases come back with.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../src/app/app';
import { TextureContent, type CppResourceManager } from '../src/wasm';
import { initResourceManager, shutdownResourceManager, textureRefill } from '../src/wasm/resourceManager';
import { createPageAtlases } from '../src/terrain/atlases';
import { Renderer, type RenderTargetHandle } from '../src/render/renderer';

function engine() {
    let next = 20;
    const content = new Map<number, number>();
    const rm = {
        createTextureFromBytes: vi.fn((_w: number, _h: number, _p: Uint8Array, _f: number, _flip: boolean, c: number) => {
            const handle = next++;
            content.set(handle, c);
            return handle;
        }),
        restoreTextureContent: vi.fn((_handle: number) => {}),
        releaseTexture: vi.fn((_handle: number) => {}),
    };
    initResourceManager(rm as unknown as CppResourceManager);
    return { rm, content, app: { wasmModule: null } as unknown as App };
}

afterEach(() => shutdownResourceManager());

describe('terrain page atlases after a device loss', () => {
    it('allocates a native paired atlas without staging zero pixels', () => {
        const { rm, app } = engine();
        createPageAtlases(app, 2, 2048, () => {}, true);
        expect(rm.createTextureFromBytes.mock.calls.map(([w, h, pixels]) => [w, h, pixels.byteLength])).toEqual([
            [2048, 2048, 0], [2048, 4096, 0],
        ]);
    });

    it('allocates the same wasm storage without touching the JS heap bridge', () => {
        const createTextureEx = vi.fn().mockReturnValueOnce(20).mockReturnValueOnce(21);
        initResourceManager({ createTextureEx } as unknown as CppResourceManager);
        const app = { wasmModule: null } as unknown as App;
        expect(createPageAtlases(app, 2, 2048, () => {}, true)).toEqual({ textures: [20, 21], targets: [] });
        expect(createTextureEx.mock.calls).toEqual([
            [2048, 2048, 0, 0, 1, false, 1, 1, TextureContent.Composed],
            [2048, 4096, 0, 0, 1, false, 1, 1, TextureContent.Composed],
        ]);
    });

    it('are content their creator composes, so a loss leaves them owed and their refill is asked', () => {
        const { content, app } = engine();
        const atlases = createPageAtlases(app, 3, 4, () => {}).textures;
        expect(atlases.map((h) => content.get(h))).toEqual([TextureContent.Composed, TextureContent.Composed, TextureContent.Composed]);
    });

    it('forget the pages and pay for the blank storage when refilled', async () => {
        const { rm, app } = engine();
        const forget = vi.fn();
        const atlases = createPageAtlases(app, 2, 4, forget).textures;
        for (const h of atlases) expect(await textureRefill(h)!()).toBe(true);
        expect(forget).toHaveBeenCalledTimes(2);
        expect(rm.restoreTextureContent.mock.calls.map(([h]) => h)).toEqual(atlases);
    });

    it('are plain textures where the renderer has no targets to draw pages into', () => {
        const { content, app } = engine();
        const atlases = createPageAtlases(app, 2, 4, () => {}, false, true);
        expect(atlases.targets).toEqual([]);
        expect(atlases.textures.map((h) => content.get(h))).toEqual([TextureContent.Composed, TextureContent.Composed]);
    });

    it.each([1, 2, 3])('releases the entire incomplete atlas set when allocation %i is refused', (attempt) => {
        const { rm, app } = engine();
        let next = 0;
        rm.createTextureFromBytes.mockImplementation(() => ++next === attempt ? 0 : 19 + next);
        expect(createPageAtlases(app, 3, 512, () => {})).toEqual({ textures: [], targets: [] });
        expect(rm.createTextureFromBytes).toHaveBeenCalledTimes(attempt);
        for (let handle = 20; handle < 19 + attempt; handle++) {
            expect(rm.releaseTexture).toHaveBeenCalledWith(handle);
            expect(textureRefill(handle)).toBeUndefined();
        }
        expect(rm.releaseTexture).toHaveBeenCalledTimes(attempt - 1);
    });

    it('releases every partial target before using CPU-produced pages', () => {
        const { rm, app } = engine();
        const wrapDeviceTexture = vi.fn().mockReturnValueOnce(90).mockReturnValueOnce(0);
        initResourceManager({ ...rm, wrapDeviceTexture } as unknown as CppResourceManager);
        const heightTarget = 1 as RenderTargetHandle, paintTarget = 2 as RenderTargetHandle;
        const createTarget = vi.spyOn(Renderer, 'createRenderTarget').mockReturnValueOnce(heightTarget).mockReturnValueOnce(paintTarget);
        const targetTexture = vi.spyOn(Renderer, 'getTargetTexture').mockReturnValue(80);
        const releaseTarget = vi.spyOn(Renderer, 'releaseRenderTarget').mockImplementation(() => {});
        try {
            expect(createPageAtlases(app, 2, 512, () => {}, false, true)).toEqual({ textures: [20, 21], targets: [] });
            expect(releaseTarget.mock.calls).toEqual([[heightTarget], [paintTarget]]);
            expect(rm.releaseTexture.mock.calls).toEqual([[90]]);
            expect(textureRefill(90)).toBeUndefined();
        } finally {
            createTarget.mockRestore();
            targetTexture.mockRestore();
            releaseTarget.mockRestore();
        }
    });
});
