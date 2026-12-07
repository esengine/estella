// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * An image whose import settings do not say what it does past its edge does one thing, whichever way it reaches the GPU.
 * The WebGL upload repeated it and the engine's pixel upload clamped it, so a tiling picture drew as stripes on WebGPU and on
 * a native host, and on WebGL too once a size limit sent it down the pixel path.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_IMAGE_WRAP, glWrapMode } from '../src/asset/glTexParams';
import { textureWrapCode } from '../src/runtime/runtimeAssets';
import { TextureWrap } from '../src/render/textureParams';

const gl = { REPEAT: 0x2901, CLAMP_TO_EDGE: 0x812f, MIRRORED_REPEAT: 0x8370 } as unknown as WebGL2RenderingContext;

describe('an image with no wrap setting', () => {
    it('repeats on the WebGL upload and is given the same word for the engine upload', () => {
        expect(DEFAULT_IMAGE_WRAP).toBe('repeat');
        expect(glWrapMode(gl, undefined)).toBe(gl.REPEAT);
        expect(textureWrapCode(DEFAULT_IMAGE_WRAP)).toBe(TextureWrap.Repeat);
    });

    it('still does what its settings say', () => {
        expect(glWrapMode(gl, 'clamp')).toBe(gl.CLAMP_TO_EDGE);
        expect(glWrapMode(gl, 'mirror')).toBe(gl.MIRRORED_REPEAT);
        expect(textureWrapCode('clamp')).toBe(TextureWrap.ClampToEdge);
    });

    it('leaves a texture the engine makes for itself clamped: a lookup table is not an image', () => {
        expect(textureWrapCode(undefined)).toBe(TextureWrap.ClampToEdge);
    });

    it('is decided in one place: the loader names the default on every path it uploads by', () => {
        const loader = readFileSync(resolve(__dirname, '../src/asset/loaders/TextureLoader.ts'), 'utf8');
        // The pixel upload and the compressed upload both fall back to it, and nowhere does the loader hand on a bare `settings?.wrap`
        // for an upload to default as it likes.
        expect(loader).toContain('wrapMode: settings?.wrap ?? DEFAULT_IMAGE_WRAP');
        expect(loader).toContain('textureWrapCode(settings?.wrap ?? DEFAULT_IMAGE_WRAP)');
        expect(loader).not.toMatch(/wrapMode: settings\?\.wrap\s*[,}]/);
        expect(loader).not.toMatch(/textureWrapCode\(settings\??\.wrap\)/);
    });
});
