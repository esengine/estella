// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    texture-params.test.ts
 * @brief   textureParams helpers delegate to Renderer.setTextureParams
 *          with the right min/mag/wrap combinations.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CppResourceManager } from '../src/wasm';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';

const rendererCalls: Array<{
    textureId: number;
    minFilter: number;
    magFilter: number;
    wrapS: number;
    wrapT: number;
}> = [];

vi.mock('../src/render/renderer', () => ({
    Renderer: {
        setTextureParams: vi.fn((
            textureId: number,
            minFilter: number,
            magFilter: number,
            wrapS: number,
            wrapT: number,
        ) => {
            rendererCalls.push({ textureId, minFilter, magFilter, wrapS, wrapT });
        }),
    },
}));

import {
    TextureFilter,
    TextureWrap,
    setTextureFilter,
    setTextureWrap,
    setTextureParams,
} from '../src/render/textureParams';

describe('textureParams enums', () => {
    it('maps Nearest/Linear to 0/1', () => {
        expect(TextureFilter.Nearest).toBe(0);
        expect(TextureFilter.Linear).toBe(1);
    });

    it('maps wrap modes: Repeat=0, ClampToEdge=1, MirroredRepeat=2', () => {
        expect(TextureWrap.Repeat).toBe(0);
        expect(TextureWrap.ClampToEdge).toBe(1);
        expect(TextureWrap.MirroredRepeat).toBe(2);
    });
});

describe('setTextureFilter', () => {
    it('uses the given filter for both min and mag and ClampToEdge for both wraps', () => {
        rendererCalls.length = 0;
        setTextureFilter(7, TextureFilter.Nearest);
        expect(rendererCalls).toEqual([{
            textureId: 7,
            minFilter: TextureFilter.Nearest,
            magFilter: TextureFilter.Nearest,
            wrapS: TextureWrap.ClampToEdge,
            wrapT: TextureWrap.ClampToEdge,
        }]);
    });
});

describe('setTextureWrap', () => {
    it('uses Linear for both filters and the given wrap for both axes', () => {
        rendererCalls.length = 0;
        setTextureWrap(11, TextureWrap.MirroredRepeat);
        expect(rendererCalls).toEqual([{
            textureId: 11,
            minFilter: TextureFilter.Linear,
            magFilter: TextureFilter.Linear,
            wrapS: TextureWrap.MirroredRepeat,
            wrapT: TextureWrap.MirroredRepeat,
        }]);
    });
});

describe('setTextureParams', () => {
    it('passes every argument through verbatim', () => {
        rendererCalls.length = 0;
        setTextureParams(99, TextureFilter.Nearest, TextureFilter.Linear,
            TextureWrap.Repeat, TextureWrap.MirroredRepeat);
        expect(rendererCalls).toEqual([{
            textureId: 99,
            minFilter: TextureFilter.Nearest,
            magFilter: TextureFilter.Linear,
            wrapS: TextureWrap.Repeat,
            wrapT: TextureWrap.MirroredRepeat,
        }]);
    });
});

describe('loaded texture sampling', () => {
    afterEach(shutdownResourceManager);

    it('resolves the current device ID for each setter, including after restoration', () => {
        rendererCalls.length = 0;
        const getTextureGLId = vi.fn().mockReturnValueOnce(31).mockReturnValue(77);
        initResourceManager({ getTextureGLId } as unknown as CppResourceManager);
        const texture = { handle: 12 };
        setTextureFilter(texture, TextureFilter.Nearest);
        setTextureWrap(texture, TextureWrap.MirroredRepeat);
        setTextureParams(texture, TextureFilter.Linear, TextureFilter.Nearest, TextureWrap.Repeat, TextureWrap.MirroredRepeat);
        expect(getTextureGLId.mock.calls).toEqual([[12], [12], [12]]);
        expect(rendererCalls).toEqual([
            { textureId: 31, minFilter: 0, magFilter: 0, wrapS: 1, wrapT: 1 },
            { textureId: 77, minFilter: 1, magFilter: 1, wrapS: 2, wrapT: 2 },
            { textureId: 77, minFilter: 1, magFilter: 0, wrapS: 0, wrapT: 2 },
        ]);
    });

    it('skips unavailable textures without using an asset handle as a device ID', () => {
        rendererCalls.length = 0;
        const getTextureGLId = vi.fn(() => 0);
        initResourceManager({ getTextureGLId } as unknown as CppResourceManager);
        setTextureWrap({ handle: 0 }, TextureWrap.Repeat);
        setTextureFilter({ handle: 12 }, TextureFilter.Nearest);
        shutdownResourceManager();
        setTextureParams({ handle: 12 }, TextureFilter.Linear, TextureFilter.Linear, TextureWrap.Repeat, TextureWrap.Repeat);
        expect(getTextureGLId.mock.calls).toEqual([[12]]);
        expect(rendererCalls).toEqual([]);
    });
});
