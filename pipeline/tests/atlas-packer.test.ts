// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Atlas packer — deterministic shelf packing + page composition.
 */
import { describe, it, expect } from 'vitest';
import { packAtlas, opaqueRect, decodePngImage, encodePagePng, downscaleRgba, type AtlasInputImage } from '../src/assets/atlasPacker';
import { encodeRgbaPng } from '../src/assets/png';

function solid(key: string, width: number, height: number, rgba: [number, number, number, number]): AtlasInputImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(rgba, i * 4);
  return { key, width, height, rgba: data };
}

describe('packAtlas', () => {
  it('packs everything onto the smallest power-of-two page that fits', () => {
    const pages = packAtlas([
      solid('a', 16, 16, [255, 0, 0, 255]),
      solid('b', 16, 16, [0, 255, 0, 255]),
      solid('c', 16, 16, [0, 0, 255, 255]),
    ]);
    expect(pages).toHaveLength(1);
    expect(pages[0].width).toBe(64);   // three 20px padded boxes need one 60px shelf
    expect(pages[0].height).toBe(64);
    expect(pages[0].placements).toHaveLength(3);
  });

  it('is deterministic regardless of input order', () => {
    const images = [
      solid('tall', 8, 32, [1, 2, 3, 255]),
      solid('wide', 32, 8, [4, 5, 6, 255]),
      solid('mid', 16, 16, [7, 8, 9, 255]),
    ];
    const a = packAtlas(images);
    const b = packAtlas([...images].reverse());
    expect(b).toEqual(a);
  });

  it('keeps placements padded and non-overlapping', () => {
    const pages = packAtlas([
      solid('a', 30, 10, [1, 0, 0, 255]),
      solid('b', 10, 30, [0, 1, 0, 255]),
      solid('c', 20, 20, [0, 0, 1, 255]),
    ], { padding: 2 });
    for (const page of pages) {
      for (const p of page.placements) {
        expect(p.x).toBeGreaterThanOrEqual(2);
        expect(p.y).toBeGreaterThanOrEqual(2);
        expect(p.x + p.width).toBeLessThanOrEqual(page.width - 2);
        expect(p.y + p.height).toBeLessThanOrEqual(page.height - 2);
      }
      for (const p of page.placements) {
        for (const q of page.placements) {
          if (p === q) continue;
          const overlap = p.x < q.x + q.width && q.x < p.x + p.width
            && p.y < q.y + q.height && q.y < p.y + p.height;
          expect(overlap).toBe(false);
        }
      }
    }
  });

  it('spills onto extra pages when the cap cannot hold everything', () => {
    const images = Array.from({ length: 5 }, (_, i) => solid(`i${i}`, 40, 40, [i, i, i, 255]));
    const pages = packAtlas(images, { maxSize: 64 });
    expect(pages.length).toBe(5); // one padded 44px box per 64px page
    expect(pages.flatMap((p) => p.placements)).toHaveLength(5);
  });

  it('rejects an image larger than the page cap', () => {
    expect(() => packAtlas([solid('huge', 3000, 8, [0, 0, 0, 255])])).toThrow(/exceeds/);
  });

  it('composes page pixels at the placements', () => {
    const pages = packAtlas([
      solid('red', 2, 2, [255, 0, 0, 255]),
      solid('blue', 2, 2, [0, 0, 255, 255]),
    ], { padding: 1 });
    expect(pages).toHaveLength(1);
    const page = pages[0];
    for (const p of page.placements) {
      const px = (p.y * page.width + p.x) * 4;
      const want = p.key === 'red' ? [255, 0, 0, 255] : [0, 0, 255, 255];
      expect([...page.rgba.subarray(px, px + 4)]).toEqual(want);
    }
    // The first image's corner fills its own one-texel gutter.
    expect([...page.rgba.subarray(0, 4)]).toEqual([0, 0, 255, 255]);
  });

  it.each([
    ['clamp', [0, 0, 0, 1, 1, 1]],
    ['repeat', [0, 1, 0, 1, 0, 1]],
    ['mirror', [1, 0, 0, 1, 1, 0]],
  ] as const)('copies the RGBA samples for %s along every edge and corner', (wrap, axis) => {
    const pixels = [[18, 19, 20, 0], [200, 10, 13, 81], [7, 195, 9, 143], [8, 10, 222, 255]];
    const [page] = packAtlas([{ key: 'quad', width: 2, height: 2, rgba: Uint8Array.from(pixels.flat()), wrap }], { padding: 2 });
    const get = (x: number, y: number) => [...page.rgba.subarray((y * page.width + x) * 4, (y * page.width + x + 1) * 4)];
    for (const [y, sy] of axis.entries()) for (const [x, sx] of axis.entries()) {
      expect(get(x, y)).toEqual(pixels[sy * 2 + sx]);
    }
    expect(get(7, 7)).toEqual([0, 0, 0, 0]);
  });

  it('round-trips through PNG encode/decode', () => {
    const pages = packAtlas([solid('x', 3, 5, [10, 20, 30, 255])]);
    const png = encodePagePng(pages[0]);
    const back = decodePngImage('page', png);
    expect(back.width).toBe(pages[0].width);
    expect(back.height).toBe(pages[0].height);
    expect([...back.rgba]).toEqual([...pages[0].rgba]);
  });
});

// A frame of a character drawn on a canvas far larger than the character: the empty part is most of the image, and of the page.
describe('packAtlas, an image cut to what is drawn in it', () => {
  /** `width` x `height` of nothing with an opaque block from (x, y), `w` x `h`. */
  function framed(key: string, width: number, height: number, x: number, y: number, w: number, h: number): AtlasInputImage {
    const data = new Uint8Array(width * height * 4);
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) data.set([200, 90, 40, 255], (row * width + col) * 4);
    return { key, width, height, rgba: data, trim: true };
  }

  it('finds the rect that holds every texel with any alpha, and one texel more each side', () => {
    expect(opaqueRect(framed('a', 64, 64, 20, 10, 8, 30))).toEqual({ x: 19, y: 9, width: 10, height: 32 });
    // At the image's own edge there is no texel more to keep.
    expect(opaqueRect(framed('b', 64, 64, 0, 40, 8, 24))).toEqual({ x: 0, y: 39, width: 9, height: 25 });
    // One texel of the faintest alpha is drawn, and is kept.
    const faint = framed('c', 32, 32, 4, 4, 2, 2);
    faint.rgba[(30 * 32 + 28) * 4 + 3] = 1;
    expect(opaqueRect(faint)).toEqual({ x: 3, y: 3, width: 27, height: 29 });
    // Nothing drawn at all: a texel, so it still has a place.
    expect(opaqueRect({ width: 16, height: 16, rgba: new Uint8Array(16 * 16 * 4) })).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  it('packs the cut rect and says where it lay, so a drawer can put it back', () => {
    const image = framed('hero', 256, 256, 100, 60, 40, 120);
    const [page] = packAtlas([image]);
    const [placed] = page.placements;
    expect([placed.width, placed.height]).toEqual([42, 122]);
    expect(placed.trim).toEqual({ x: 99, y: 59, sourceWidth: 256, sourceHeight: 256 });
    // 256 across whole, 128 cut: a quarter of the page.
    expect(page.width).toBe(128);
    expect(packAtlas([{ ...image, trim: false }])[0].width).toBe(512);
    // The page holds the image's own texels at the rect: the ring of nothing, then the block.
    const at = (x: number, y: number) => [...page.rgba.subarray((y * page.width + x) * 4, (y * page.width + x) * 4 + 4)];
    expect(at(placed.x, placed.y)).toEqual([0, 0, 0, 0]);
    expect(at(placed.x + 1, placed.y + 1)).toEqual([200, 90, 40, 255]);
    expect(at(placed.x + 40, placed.y + 120)).toEqual([200, 90, 40, 255]);
    expect(at(placed.x + 41, placed.y + 121)).toEqual([0, 0, 0, 0]);
    // And past the rect, in the gutter a filter reads, the nothing that lay past it in the image.
    expect(at(placed.x - 1, placed.y + 60)).toEqual([0, 0, 0, 0]);
    expect(at(placed.x + 42, placed.y + 60)).toEqual([0, 0, 0, 0]);
  });

  it('leaves alone an image that is not asked to be cut, and one that is full to its edges', () => {
    const untouched = framed('plain', 64, 64, 20, 20, 8, 8);
    untouched.trim = undefined;
    const full = solid('full', 32, 32, [10, 20, 30, 255]);
    full.trim = true;
    const placements = packAtlas([untouched, full]).flatMap((page) => page.placements);
    const byKey = Object.fromEntries(placements.map((p) => [p.key, p]));
    expect([byKey.plain.width, byKey.plain.height, byKey.plain.trim]).toEqual([64, 64, undefined]);
    expect([byKey.full.width, byKey.full.height, byKey.full.trim]).toEqual([32, 32, undefined]);
  });

  it('fits by the cut sizes: frames whose canvases would not share a page do', () => {
    const frames = Array.from({ length: 12 }, (_, i) => framed(`attack_${String(i + 1).padStart(2, '0')}`, 512, 512, 180 + i * 4, 120, 140, 300));
    const cut = packAtlas(frames, { maxSize: 2048 });
    const whole = packAtlas(frames.map((f) => ({ ...f, trim: false })), { maxSize: 2048 });
    const area = (pages: typeof cut) => pages.reduce((sum, page) => sum + page.width * page.height, 0);
    expect(cut).toHaveLength(1);
    expect(whole.length).toBeGreaterThan(1);
    expect(area(cut)).toBeLessThan(area(whole) / 4);
  });
});

describe('downscaleRgba (Max Size cook cap)', () => {
  it('returns the input untouched when within the cap', () => {
    const img = solid('a', 64, 64, [1, 2, 3, 255]);
    expect(downscaleRgba(img, 2048)).toBe(img);       // same reference — no work
    expect(downscaleRgba(img, 64)).toBe(img);          // exactly at cap
  });

  it('shrinks so the longest side ≤ cap, keeping aspect + solid color', () => {
    const out = downscaleRgba(solid('a', 128, 32, [200, 100, 50, 255]), 32);
    expect(out.width).toBe(32);   // 128 → 32
    expect(out.height).toBe(8);   // 32 → 8 (aspect preserved)
    expect(out.rgba).toHaveLength(32 * 8 * 4);
    // A solid image downscales to the same solid color everywhere.
    for (let i = 0; i < out.width * out.height; i++) {
      expect([...out.rgba.subarray(i * 4, i * 4 + 4)]).toEqual([200, 100, 50, 255]);
    }
  });

  it('averages color in premultiplied space (transparent pixels do not bleed)', () => {
    // 2×1: opaque red + fully-transparent — the shrunk pixel keeps red's hue,
    // with alpha averaged to half. (Naive averaging would darken toward black.)
    const img: AtlasInputImage = { key: 'k', width: 2, height: 1, rgba: new Uint8Array([255, 0, 0, 255, 0, 0, 0, 0]) };
    const out = downscaleRgba(img, 1);
    expect(out.width).toBe(1);
    expect(out.height).toBe(1);
    expect([...out.rgba]).toEqual([255, 0, 0, 128]);
  });

  it('keeps the colour of a footprint that is clear all through (a weight map holds its numbers there)', () => {
    // 2×1: a red texel and a blue one, both with alpha 0: the shrunk pixel is their mean, not black
    const img: AtlasInputImage = { key: 'k', width: 2, height: 1, rgba: new Uint8Array([255, 0, 0, 0, 0, 0, 255, 0]) };
    const out = downscaleRgba(img, 1);
    expect([...out.rgba]).toEqual([128, 0, 128, 0]);
  });

  it('encodeRgbaPng round-trips raw pixels', () => {
    const rgba = new Uint8Array([9, 8, 7, 255, 6, 5, 4, 255]);
    const back = decodePngImage('p', encodeRgbaPng(2, 1, rgba));
    expect(back.width).toBe(2);
    expect([...back.rgba]).toEqual([...rgba]);
  });
});
