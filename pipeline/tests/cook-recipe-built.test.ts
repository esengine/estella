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

describe('the recordings a sound recipe is made from', () => {
  let sampled: string;
  const tone = (frames: number): Uint8Array => {
    const out = new Uint8Array(44 + frames * 2), view = new DataView(out.buffer);
    const text = (at: number, t: string): void => { for (let i = 0; i < t.length; i++) out[at + i] = t.charCodeAt(i); };
    text(0, 'RIFF'); view.setUint32(4, out.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 22050, true); view.setUint32(28, 44100, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, frames * 2, true);
    for (let n = 0; n < frames; n++) view.setInt16(44 + n * 2, Math.round(9000 * Math.sin((2 * Math.PI * 440 * n) / 22050)), true);
    return out;
  };
  const plays = (file: string): string => JSON.stringify({ version: 1, duration: 0.3, gain: 1, layers: [{ id: 'note', source: 'sample', file, gain: 1 }] });
  const put = (rel: string, type: string, uuid: string, body: string | Uint8Array, importer: Record<string, unknown> = {}): void => {
    const abs = path.join(sampled, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, body);
    writeFileSync(`${abs}.meta`, JSON.stringify({ uuid, version: '2.0', type, importer }));
  };

  beforeAll(() => {
    sampled = mkdtempSync(path.join(tmpdir(), 'estella-cook-sampled-'));
    put('assets/audio/notes/built-note.wav', 'audio', '55555555-5555-4555-8555-555555555555', tone(11025));
    put('assets/audio/notes/device-note.wav', 'audio', '66666666-6666-4666-8666-666666666666', tone(11025));
    put('assets/audio/built.essound', 'soundSource', BUILT, plays('assets/audio/notes/built-note.wav'), { bake: 'build' });
    put('assets/audio/device.essound', 'soundSource', ON_DEVICE, plays('assets/audio/notes/device-note.wav'));
    put('assets/scenes/main.esscene', 'scene', SCENE, JSON.stringify({ version: '1.0', name: 's', entities: [
      { id: 1, name: 'A', parent: null, children: [], components: [{ type: 'AudioSource', data: { clip: `@uuid:${BUILT}` } }] },
      { id: 2, name: 'B', parent: null, children: [], components: [{ type: 'AudioSource', data: { clip: `@uuid:${ON_DEVICE}` } }] },
    ] }));
  });
  afterAll(() => { if (sampled) rmSync(sampled, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

  it('stay behind when the build plays the recipe out, and ship with one the device plays out', async () => {
    const res = await cookAssets(sampled, { entryScenes: ['assets/scenes/main.esscene'], outDir: 'build' });
    expect(res.ok).toBe(true);
    expect(readdirSync(path.join(res.outDir, 'assets/audio')).sort()).toEqual(['built.wav', 'device.essound', 'notes']);
    // The device still has to play its recipe out, and needs the note for it; the build's needed its own only here.
    expect(readdirSync(path.join(res.outDir, 'assets/audio/notes'))).toEqual(['device-note.wav']);
    expect(readFileSync(path.join(res.outDir, 'assets/audio/built.wav')).byteLength).toBeGreaterThan(8000);
  });
});
