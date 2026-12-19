// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A texture made from pixels (Assets.createTexture) takes a mip chain when asked: the plain texture, linear and clamped,
 *        with the chain added, on the heap path and on the native byte path; without the ask it is the plain call as before.
 */
import { describe, expect, it, vi } from 'vitest';
import { TextureLoader } from '../src/asset/loaders/TextureLoader';
import { textureFilterCode, textureWrapCode } from '../src/runtime/runtimeAssets';
import { TextureContent, type ESEngineModule } from '../src/wasm';
import type { TextureUploadTarget } from '../src/asset/textureUploadTarget';

const pixels = new Uint8Array(4 * 4 * 4);

function heapModule(): ESEngineModule {
    const heap = new Uint8Array(1 << 16);
    return { HEAPU8: heap, _malloc: vi.fn(() => 64), _free: vi.fn() } as unknown as ESEngineModule;
}

function target(rm: object): TextureUploadTarget {
    return { content: TextureContent.Retained, resourceManager: () => rm as never };
}

describe('a texture uploaded from pixels', () => {
    it('is the plain texture when no chain is asked for', () => {
        const rm = { createTexture: vi.fn(() => 5), createTextureEx: vi.fn(() => 6) };
        const loader = new TextureLoader(heapModule(), target(rm));
        const { handle } = loader.uploadPixels(4, 4, pixels, true, TextureContent.Retained, true);
        expect(handle).toBe(5);
        expect(rm.createTextureEx).not.toHaveBeenCalled();
    });

    it('asks the engine for a linear, clamped texture with a chain when one is asked for', () => {
        const rm = { createTexture: vi.fn(() => 5), createTextureEx: vi.fn(() => 6) };
        const loader = new TextureLoader(heapModule(), target(rm));
        const { handle } = loader.uploadPixels(4, 4, pixels, true, TextureContent.Retained, true, true);
        expect(handle).toBe(6);
        expect(rm.createTexture).not.toHaveBeenCalled();
        const call = rm.createTextureEx.mock.calls[0] as unknown as unknown[];
        expect(call[6]).toBe(textureFilterCode({ filterMode: 'linear', mipmaps: true }));
        expect(call[7]).toBe(textureWrapCode('clamp'));
        expect(call[8]).toBe(TextureContent.Retained);
    });

    it('passes the same codes on the native byte path', () => {
        const rm = { createTextureFromBytes: vi.fn(() => 9) };
        const loader = new TextureLoader(null, target(rm));
        loader.uploadPixels(4, 4, pixels, false, TextureContent.Retained, true, true);
        const call = rm.createTextureFromBytes.mock.calls[0] as unknown as unknown[];
        expect(call[6]).toBe(textureFilterCode({ filterMode: 'linear', mipmaps: true }));
        expect(call[7]).toBe(textureWrapCode('clamp'));
        loader.uploadPixels(4, 4, pixels, false, TextureContent.Retained, true);
        expect(rm.createTextureFromBytes.mock.calls[1]).toHaveLength(6);
    });
});
