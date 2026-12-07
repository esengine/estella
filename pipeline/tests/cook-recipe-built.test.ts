// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A recipe the build makes ships as what it makes: a sound as its clip, a picture as its image.
 *
 * A recipe is a few hundred bytes and is played out where it is loaded, which is a fraction of a second for a click and
 * tens of seconds for a theme on a phone. Its import settings can have the build do it (`bake: 'build'`): the package
 * then holds the recording under the recipe's own id, compressed as any recording is, and a device has nothing to make.
 * Held here: that it does so for the recipe that asks and for no other.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cookAssets } from '../src/assets/cookAssets';

let root: string;
const SCENE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BUILT = '11111111-1111-4111-8111-111111111111';
const ON_DEVICE = '22222222-2222-4222-8222-222222222222';
const DRAWN = '33333333-3333-4333-8333-333333333333';
const SKETCHED = '44444444-4444-4444-8444-444444444444';
const DOT = JSON.stringify({ version: 1, size: 48, layers: [{ shape: 'circle', at: [24, 24], radius: 7, fill: '#ffffff' }] });
const CLICK = JSON.stringify({ version: 1, duration: 0.5, gain: 0.6, layers: [{ id: 'tone', source: 'sine', freq: [[0, 320], [0.05, 170]], attack: 0.002, decay: 0.2, gain: 1 }] });

function writeAsset(rel: string, type: string, uuid: string, body: string, importer: Record<string, unknown> = {}): void {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, body);
  writeFileSync(`${abs}.meta`, JSON.stringify({ uuid, version: '2.0', type, importer }));
}

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'estella-cook-recipe-'));
  writeAsset('assets/audio/built.essound', 'soundSource', BUILT, CLICK, { bake: 'build' });
  writeAsset('assets/audio/device.essound', 'soundSource', ON_DEVICE, CLICK);
  writeAsset('assets/ui/drawn.esimage', 'imageSource', DRAWN, DOT, { bake: 'build' });
  writeAsset('assets/ui/sketched.esimage', 'imageSource', SKETCHED, DOT);
  writeAsset('assets/scenes/main.esscene', 'scene', SCENE, JSON.stringify({ version: '1.0', name: 's', entities: [
    { id: 1, name: 'A', parent: null, children: [], components: [{ type: 'AudioSource', data: { clip: `@uuid:${BUILT}` } }] },
    { id: 2, name: 'B', parent: null, children: [], components: [{ type: 'AudioSource', data: { clip: `@uuid:${ON_DEVICE}` } }] },
    { id: 3, name: 'C', parent: null, children: [], components: [{ type: 'Sprite', data: { texture: `@uuid:${DRAWN}` } }] },
    { id: 4, name: 'D', parent: null, children: [], components: [{ type: 'Sprite', data: { texture: `@uuid:${SKETCHED}` } }] },
  ] }));
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

describe('a sound recipe the build plays out', () => {
  it('ships as a recording, and the recipe that did not ask ships as its source', async () => {
    const res = await cookAssets(root, { entryScenes: ['assets/scenes/main.esscene'], outDir: 'build' });
    expect(res.ok).toBe(true);
    const dir = path.join(res.outDir, 'assets/audio');
    expect(readdirSync(dir).sort()).toEqual(['built.wav', 'device.essound']);
    const wav = readFileSync(path.join(dir, 'built.wav'));
    expect(wav.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('latin1')).toBe('WAVE');
    // Half a second of sound, not a header alone.
    expect(wav.byteLength).toBeGreaterThan(8000);
    expect(readFileSync(path.join(dir, 'device.essound'), 'utf8')).toBe(CLICK);
  });

  it('is compressed with the recordings when the build compresses audio', async () => {
    const res = await cookAssets(root, { entryScenes: ['assets/scenes/main.esscene'], outDir: 'build-mp3', compressAudio: true });
    expect(res.ok).toBe(true);
    expect(readdirSync(path.join(res.outDir, 'assets/audio')).sort()).toEqual(['built.mp3', 'device.essound']);
    expect(Object.keys(res.audioEncoded)).toEqual(['assets/audio/built.essound']);
  });
});

describe('a picture recipe the build draws', () => {
  it('ships as a PNG of the size the recipe gives, and the recipe that did not ask ships as its source', async () => {
    const res = await cookAssets(root, { entryScenes: ['assets/scenes/main.esscene'], outDir: 'build-ui' });
    expect(res.ok).toBe(true);
    const dir = path.join(res.outDir, 'assets/ui');
    expect(readdirSync(dir).sort()).toEqual(['drawn.png', 'sketched.esimage']);
    const png = readFileSync(path.join(dir, 'drawn.png'));
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([48, 48]);
    expect(readFileSync(path.join(dir, 'sketched.esimage'), 'utf8')).toBe(DOT);
  });
});
