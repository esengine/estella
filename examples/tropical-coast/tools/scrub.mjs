// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Mesh, texture, hash, material, clamp } from './assets.mjs';

// Paint a branch spray in UV space. Pointed leaf pairs alternate along each twig.
// Keep the colour of the background close to the leaves for filtered silhouettes.
function foliageMap() {
  const size = 256;
  const pixels = Array.from({ length: size * size }, () => [106, 129, 49, 0]);
  function leaf(x, y, angle, length, width, colour) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const extent = Math.ceil(Math.hypot(length, width));
    const left = Math.max(0, Math.floor(x) - extent), right = Math.min(size, Math.ceil(x) + extent);
    for (let j = Math.max(0, Math.floor(y) - extent); j < Math.min(size, y + extent); j++) {
      for (let i = left; i < right; i++) {
        const t = ((i - x) * c + (j - y) * s) / length;
        const u = ((i - x) * s - (j - y) * c) / width;
        if (t <= 0 || t >= 1 || Math.abs(u) > 4 * t * (1 - t)) continue;
        const gain = colour * (u > 0 ? 1.09 : .93) * (.9 + .2 * t);
        pixels[j * size + i] = [142 * gain, 163 * gain, 53 * gain, 255];
      }
    }
  }
  for (let k = 0; k < 34; k++) {
    const a = k * 2.4;
    const x = 128 + Math.cos(a) * 47 * hash(k, 14), y = 128 + Math.sin(a) * 44 * hash(k, 5);
    const extent = 34 + 38 * hash(k, 1);
    leaf(x, y, a, extent, 2, .55);
    for (let n = 0; n < 10; n++) {
      const r = extent * n * .095;
      const turn = a + (n % 2 ? .92 : -.92) * (.68 + .43 * hash(k, n, 41));
      leaf(x + r * Math.cos(a), y + r * Math.sin(a), turn,
        15 + 16 * hash(n, k, 4), 4 + 6 * hash(k, n, 8), .58 + .64 * hash(k, n, 12));
    }
  }
  return texture('leaves', size, (_, __, i, j) => pixels[j * size + i]);
}

// Several sloped sprays per bush: always present a leaf surface to a camera above
// the ridge as well as to a camera travelling along it.
function crown(name, count) {
  const m = new Mesh();
  for (let i = 0; i < count; i++) {
    const a = i * 2.4, c = Math.cos(a), s = Math.sin(a);
    const t = (i + .5) / count;
    const r = .63 * Math.sqrt(1 - t * t);
    const y = .23 + .81 * t + .12 * hash(i, 72);
    const size = (count < 10 ? 1.08 : .83) * (.64 + .47 * hash(i, 62));
    const up = .95 - .9 * t;
    const out = Math.sqrt(1 - up * up);
    const p = m.vertices.length;
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const d = r - out * v * size;
      const light = clamp(.42 + t * .4 + .16 * v + .15 * hash(i, u, 6));
      m.add(c * d + s * u * size, y + up * v * size, s * d - c * u * size,
        (u + 1) / 2, (v + 1) / 2, [light, light, light]);
    }
    m.face(p, p + 1, p + 2);
    m.face(p, p + 2, p + 3);
  }
  return m.save(name);
}

export function scrub() {
  const near = crown('scrub', 19), far = crown('scrub-far', 8);
  const leaves = foliageMap();
  const leaf = material('scrub', 'model', { u_roughness: .92, u_metallic: 0, u_alphaCutoff: .38 });
  return [[.38, .54, .52, 1], [.92, .86, .69, 1], [.57, .69, .54, 1]].map(tint => ({
    parts: [{ mesh: near, lod1Mesh: far, material: leaf, texture: leaves, tint, soft: .15, opaque: true }],
    lodDistance: 9000, drawDistance: 34000, shadowDistance: 20500, far: [], farDistance: 0,
  }));
}
