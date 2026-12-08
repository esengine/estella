// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  An authored single-level KTX2 leaves the cook with a mip chain under its
 *        own level 0, and a second cook reads the encode back.
 *
 * The encoder is the real one; sdk/tests/basis-mip-chain-wasm.test.ts reads a
 * spliced chain back through the side module the runtime loads.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
    readKtx2Layout, wantsMipChain, halveRgba, spliceMipChain, joinMipLevels, alphaCoverage, preserveAlphaCoverage, extractMipTail,
} from '../src/assets/ktx2Mips';
import { cookCached, encoderIdentity } from '../src/assets/cookCache';
import { cookAssets, type CookManifest } from '../src/assets/cookAssets';
import { contentHashHex } from '../../sdk/src/asset/contentHash';

const SIDE = 64;
const work = mkdtempSync(path.join(tmpdir(), 'ktx2-mips-'));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

type Encoder = typeof import('../../build-tools/basis/encoder.mjs');
let enc: Encoder;
let authored: Uint8Array;

beforeAll(async () => {
    enc = await import('../../build-tools/basis/encoder.mjs');
    const rgba = new Uint8Array(SIDE * SIDE * 4).map((_, i) => (i * 37) & 0xff);
    // What a KTX2 made elsewhere usually is: UASTC under zstd, one level.
    authored = await enc.encodeToKtx2({ type: enc.ImageType.RGBA, data: rgba, width: SIDE, height: SIDE },
        { mode: 'uastc', mipmaps: false, supercompress: true });
});

async function chainOf(source: Uint8Array): Promise<Uint8Array> {
    const layout = readKtx2Layout(source)!;
    const decoded = await enc.transcodeKtx2ToRgba(source);
    const half = halveRgba(decoded.pixels, decoded.width, decoded.height, layout.srgb);
    const below = await enc.encodeToKtx2({ type: enc.ImageType.RGBA, data: half.rgba, width: half.width, height: half.height },
        { mode: 'uastc', mipmaps: true, yFlip: false, uastcLevel: 0, supercompress: layout.scheme === 2 });
    return spliceMipChain(source, below);
}

describe('the chain under an authored level', () => {
    it('keeps level 0 byte for byte and adds every level down to 1x1', async () => {
        const src = readKtx2Layout(authored)!;
        expect(wantsMipChain(src)).toBe(true);
        const out = await chainOf(authored);
        const got = readKtx2Layout(out)!;
        expect(got.levels).toHaveLength(7);
        const bytesOf = (b: Uint8Array, l: { offset: number; length: number }) => b.subarray(l.offset, l.offset + l.length);
        expect(Buffer.from(bytesOf(out, got.levels[0])).equals(Buffer.from(bytesOf(authored, src.levels[0])))).toBe(true);
        expect(wantsMipChain(got)).toBe(false);
    });

    it('refuses levels whose supercompression differs from the base', async () => {
        const rgba = new Uint8Array(32 * 32 * 4).fill(128);
        const plain = await enc.encodeToKtx2({ type: enc.ImageType.RGBA, data: rgba, width: 32, height: 32 },
            { mode: 'uastc', mipmaps: true, supercompress: false });
        expect(() => spliceMipChain(authored, plain)).toThrow(/supercompression differs/);
    });
});

describe('halving an sRGB image', () => {
    it.each([[true, 188], [false, 128]] as const)('filters encoded mips in the source colour space (sRGB %s)', async (srgb, expected) => {
        const pixels = new Uint8Array(SIDE * SIDE * 4);
        for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
            const v = (x + y) % 2 ? 255 : 0;
            pixels.set([v, v, v, 255], 4 * (y * SIDE + x));
        }
        const encoded = await enc.encodeToKtx2({ type: enc.ImageType.RGBA, data: pixels, width: SIDE, height: SIDE }, { srgb });
        const tail = extractMipTail(encoded, readKtx2Layout(encoded)!, 1)!;
        const { pixels: average } = await enc.transcodeKtx2ToRgba(tail.bytes);
        expect(Math.abs(average[0]! - expected)).toBeLessThanOrEqual(3);
    });

    it('refreshes cached textures when encoder settings change in the wrapper', () => {
        const dir = path.join(work, 'encoder-identity');
        mkdirSync(dir, { recursive: true });
        const codec = path.join(dir, 'basis_encoder.wasm'), core = path.join(dir, 'encoderCore.mjs');
        writeFileSync(codec, 'same codec');
        writeFileSync(core, 'first settings');
        const previous = encoderIdentity(codec);
        writeFileSync(core, 'second settings');
        expect(encoderIdentity(codec)).not.toBe(previous);
    });

    it('averages light, not its encoding', () => {
        // Black and white side by side: half the light is 188 in sRGB, not 128.
        const px = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
        expect(halveRgba(px, 2, 2, true).rgba[0]).toBe(188);
        expect(halveRgba(px, 2, 2, false).rgba[0]).toBe(128);
    });

    it('includes the full source footprint when a mip level has odd dimensions', () => {
        const rgba = new Uint8Array(5 * 3 * 4);
        for (let y = 0; y < 3; y++) for (let x = 0; x < 5; x++) {
            rgba.set([x === 4 ? 255 : 0, y === 2 ? 255 : 0, 0, x === 4 ? 255 : 0], (y * 5 + x) * 4);
        }
        const linear = halveRgba(rgba, 5, 3, false);
        expect([linear.width, linear.height]).toEqual([2, 1]);
        expect([...linear.rgba]).toEqual([0, 85, 0, 0, 102, 85, 0, 102]);
        expect([...halveRgba(rgba, 5, 3, true).rgba]).toEqual([0, 156, 0, 0, 170, 156, 0, 102]);
    });
});

describe('the cook cache', () => {
    it('reads an encode back instead of redoing it', async () => {
        const root = mkdtempSync(path.join(work, 'cache-'));
        let made = 0;
        const produce = async () => { made++; return new Uint8Array([1, 2, 3]); };
        const first = await cookCached(root, [new Uint8Array([9]), 'k'], produce);
        const second = await cookCached(root, [new Uint8Array([9]), 'k'], produce);
        expect([first.hit, second.hit, made]).toEqual([false, true, 1]);
        expect([...second.bytes]).toEqual([1, 2, 3]);
        await cookCached(root, [new Uint8Array([9]), 'other'], produce);
        expect(made).toBe(2);
    });
});

describe('cooking an authored single-level KTX2', () => {
    it('ships it with a chain, and keeps the encode for the next cook', async () => {
        const r = mkdtempSync(path.join(work, 'project-'));
        const TEX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const SC = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        mkdirSync(path.join(r, 't'), { recursive: true });
        mkdirSync(path.join(r, 's'), { recursive: true });
        writeFileSync(path.join(r, 't', 'wall.ktx2'), authored);
        writeFileSync(path.join(r, 't', 'wall.ktx2.meta'), JSON.stringify({ uuid: TEX, version: '2.0', type: 'texture', importer: {} }));
        writeFileSync(path.join(r, 's', 'main.esscene'), JSON.stringify({ version: '1.0', name: 's', entities: [
            { id: 1, name: 'E', parent: null, children: [], components: [{ type: 'Sprite', data: { texture: `@uuid:${TEX}` } }] }] }));
        writeFileSync(path.join(r, 's', 'main.esscene.meta'), JSON.stringify({ uuid: SC, version: '2.0', type: 'scene', importer: {} }));

        const res = await cookAssets(r, { entryScenes: ['s/main.esscene'], outDir: 'out', compressTextures: true });
        expect(res.warnings.filter((w) => w.includes('wall.ktx2'))).toEqual([]);
        const m = JSON.parse(readFileSync(res.manifestPath!, 'utf8')) as { entries: Array<{ uuid: string; path: string }> };
        const shipped = new Uint8Array(readFileSync(path.join(res.outDir, m.entries.find((e) => e.uuid === TEX)!.path)));
        expect(readKtx2Layout(shipped)!.levels).toHaveLength(7);
        expect(readdirSync(path.join(r, '.esengine', 'cache', 'cook'))).toHaveLength(1);
    }, 60_000);
});

it('stages a streamed mesh preview for an authored KTX2 and keeps a sprite with the same bytes on its full texture', async () => {
    const root = mkdtempSync(path.join(work, 'stream-'));
    const meshTex = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', spriteTex = '99999999-9999-4999-8999-999999999999';
    const data = await enc.encodeToKtx2({ type: enc.ImageType.RGBA, data: new Uint8Array(1024 * 64 * 4).fill(128), width: 1024, height: 64 },
        { mode: 'uastc', mipmaps: true, supercompress: true });
    for (const [file, uuid] of [['wall.ktx2', meshTex], ['sprite.ktx2', spriteTex]]) {
        writeFileSync(path.join(root, file), data);
        writeFileSync(path.join(root, file + '.meta'), JSON.stringify({ version: '2.0', type: 'texture', uuid }));
    }
    writeFileSync(path.join(root, 'main.esscene'), JSON.stringify({ version: '1.0', entities: [
        { id: 1, components: [{ type: 'MeshRenderer', data: { texture: '@uuid:' + meshTex } }] },
        { id: 2, components: [{ type: 'Sprite', data: { texture: '@uuid:' + spriteTex } }] },
    ] }));
    writeFileSync(path.join(root, 'main.esscene.meta'), JSON.stringify({ version: '2.0', type: 'scene', uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }));
    const cook = await cookAssets(root, { entryScenes: ['main.esscene'], outDir: 'out', contentAddressed: true, streamTails: true, compressTextures: false });
    expect(cook.failed).toEqual([]);
    const manifest: CookManifest = JSON.parse(readFileSync(cook.manifestPath!, 'utf8'));
    const wall = manifest.entries.find(e => e.uuid === meshTex)!, sprite = manifest.entries.find(e => e.uuid === spriteTex)!;
    expect(sprite.path).toBe(wall.path);
    expect(sprite.streamTail).toBeUndefined();
    expect(wall.streamTail).toMatchObject({ width: 256, height: 16, fullWidth: 1024, fullHeight: 64 });
    const preview = readFileSync(path.join(cook.outDir, wall.streamTail!.path));
    expect(wall.streamTail!.contentHash).toBe(contentHashHex(preview));
    expect(readKtx2Layout(preview)!.width).toBe(256);
    expect(readFileSync(path.join(cook.outDir, wall.path))).toEqual(Buffer.from(data));
});

describe('a cutout\'s mips keep its coverage', () => {
    // Leaves: one texel in four solid, the rest clear.
    const leaves = (side: number) => {
        const rgba = new Uint8Array(side * side * 4);
        for (let i = 0; i < side * side; i++) {
            rgba.set([60, 140, 40, (i % 2 === 0 && Math.floor(i / side) % 2 === 0) ? 255 : 0], i * 4);
        }
        return rgba;
    };

    it('thins under averaging, and comes back to the full image\'s share once rescaled', () => {
        const full = leaves(16);
        const target = alphaCoverage(full, 0.5);
        const half = halveRgba(full, 16, 16, false);
        expect(target).toBe(0.25);
        expect(alphaCoverage(half.rgba, 0.5)).toBe(0);
        preserveAlphaCoverage(half.rgba, 0.5, target);
        expect(alphaCoverage(half.rgba, 0.5)).toBeGreaterThanOrEqual(0.25);
    });

    it('comes back down to the full image\'s share when averaging has closed it up', () => {
        // A dense, fine cut-out averages above its cutoff: three of four texels pass where the full image keeps half.
        const closed = new Uint8Array([60, 140, 40, 255, 60, 140, 40, 200, 60, 140, 40, 150, 60, 140, 40, 100]);
        expect(alphaCoverage(closed, 0.5)).toBe(0.75);
        preserveAlphaCoverage(closed, 0.5, 0.5);
        expect(alphaCoverage(closed, 0.5)).toBe(0.5);
        expect(closed[3]).toBeGreaterThan(closed[7]!);
    });

    it('leaves the alpha of a fully opaque image alone, so a cutout material on it still draws at every level', () => {
        const opaque = new Uint8Array(8 * 8 * 4).fill(255);
        const half = halveRgba(opaque, 8, 8, false);
        preserveAlphaCoverage(half.rgba, 0.45, alphaCoverage(opaque, 0.45));
        for (let i = 3; i < half.rgba.length; i += 4) expect(half.rgba[i]).toBe(255);
    });

    it('joins single levels into one chain, and refuses a level of the wrong size', async () => {
        const at = async (side: number) => enc.encodeToKtx2({ type: enc.ImageType.RGBA, data: leaves(side), width: side, height: side },
            { mode: 'uastc', mipmaps: false });
        const chainParts = [await at(8), await at(4), await at(2)];
        const chain = readKtx2Layout(joinMipLevels(chainParts))!;
        expect([chain.width, chain.height, chain.levels.length]).toEqual([8, 8, 3]);
        expect(() => joinMipLevels([chainParts[0]!, chainParts[2]!])).toThrow(/not the level under/);
    });
});
