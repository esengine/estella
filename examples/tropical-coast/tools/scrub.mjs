// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Mesh, texture, hash, material, clamp } from './assets.mjs';

// Paint a branch spray in UV space. Pointed leaf pairs alternate along each twig.
// Keep the colour of the background close to the leaves for filtered silhouettes.
function foliageMap(name, narrow) {
  const size = 512;
  const normals = Array.from({ length: size * size }, () => [128, 128, 255, 255]);
  const pixels = Array.from({ length: size * size }, () => [106, 129, 49, 0]);
  function leaf(x, y, angle, length, width, colour) {
    const twig = width <= 2;
    length *= 2;
    x *= 2; y *= 2; width *= twig ? 2 : narrow * 2;
    const c = Math.cos(angle), s = Math.sin(angle);
    const extent = Math.ceil(Math.hypot(length, width));
    const left = Math.max(0, Math.floor(x) - extent), right = Math.min(size, Math.ceil(x) + extent);
    for (let j = Math.max(0, Math.floor(y) - extent); j < Math.min(size, y + extent); j++) {
      for (let i = left; i < right; i++) {
        const t = ((i - x) * c + (j - y) * s) / length;
        const u = ((i - x) * s - (j - y) * c) / width;
        if (t <= 0 || t >= 1 || Math.abs(u) > 4 * t * (1 - t)) continue;
        const vein = twig || Math.abs(u) < .055;
        const gain = colour * (u > 0 ? 1.23 : .73) * (.87 + .25 * t) * (vein ? .8 : 1);
        pixels[j * size + i] = [152 * gain, 171 * gain, 65 * gain, 255];
        const curl = u * .77 + .22 * Math.sign(u), arch = .84 * (t - .5);
        const scale = 127 / Math.hypot(curl, arch, 1);
        normals[j * size + i] = [128 + scale * (arch * c + curl * s),
          128 + scale * (arch * s - curl * c), 128 + scale, vein ? 24 : 155 + 96 * t];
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
        15 + 16 * hash(n, k, 4), 4 + 6 * hash(k, n, 8), .35 + 1.04 * hash(k, n, 12));
    }
  }
  return { albedo: texture(name, size, (_, __, i, j) => pixels[j * size + i]),
    surface: texture(name + '-surface', size, (_, __, i, j) => normals[j * size + i], 'data') };
}

// Several sloped sprays per bush: always present a leaf surface to a camera above
// the ridge as well as to a camera travelling along it.
function crown(name, count, breadth, height, lean) {
  const m = new Mesh();
  for (let i = 0; i < count; i++) {
    const a = i * 2.4, c = Math.cos(a), s = Math.sin(a);
    const t = (i + .5) / count;
    const r = breadth * (.45 + .44 * hash(i, 43)) * Math.sqrt(1 - t * t);
    const y = height * (.23 + .81 * t + .22 * hash(i, 72));
    const size = (count < 10 ? 1.08 : .83) * (.56 + .53 * hash(i, 62));
    const up = clamp(1.07 - (1.14 * t) + .33 * (hash(i, 84) - .5));
    const out = Math.sqrt(1 - up * up);
    const p = m.vertices.length;
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const d = r - out * v * size;
      const light = clamp(.42 + t * .4 + .16 * v + .15 * hash(i, u, 6));
      m.add(c * d + s * u * size + lean * y, y + up * v * size * height, s * d - c * u * size,
        (u + 1) / 2, (v + 1) / 2, [clamp((y + up * v * size * height) / (1.3 * height)), hash(i, 9), light]);
    }
    m.face(p, p + 1, p + 2);
    m.face(p, p + 2, p + 3);
  }
  return m.save(name);
}

// Rosettes on the exposed shoulder of the cape. Sweep each strap leaf along
// an arch with two faces meeting at its midrib, then curl the tip sideways.
function pandanus(records) {
  const m = new Mesh();
  for (let i = 0; i < 46; i++) {
    const t = (i + .4) / 46, angle = i * 2.39996;
    const length = (1.64 - t * .6) * (.66 + .56 * hash(i, 12));
    const width = .041 + .052 * hash(i, 5);
    const lift = .68 + t * .62 + .26 * hash(i, 8);
    const curl = .9 * (hash(i, 6) - .5);
    for (let j = 0; j <= 7; j++) {
      const v = j / 7;
      const a = angle + curl * v;
      const r = length * v * (.32 + .83 * (1 - t) + .24 * v);
      const y = .57 + .76 * t + length * v * (lift - (1.43 - t) * v);
      const w = width * (.3 + .7 * Math.sin((.18 + .82 * v) * Math.PI)) * (1 - v ** 7 * .95);
      for (let k = -1; k <= 1; k++) {
        const id = m.add(r * Math.cos(a) - w * k * Math.sin(a), y + w * (.38 * Math.abs(k) + k * curl),
          r * Math.sin(a) + w * k * Math.cos(a), .5 * (k + 1), v,
          [v, hash(i, 33), (.32 + .44 * t + .23 * v) * (k === 0 ? .76 : 1)]);
        if (j > 0 && k > -1) {
          m.face(id - 4, id - 3, id);
          m.face(id - 4, id, id - 1);
        }
      }
    }
  }
  const mesh = m.save('pandanus');
  const mat = material('pandanus', 'foliage', {
    u_baseColor: { r: .037, g: .083, b: .014, a: 1 }, u_tipColor: { r: .185, g: .255, b: .048, a: 1 },
    u_groundNormal: .07, u_roughness: .45, u_specular: .42, u_translucency: .49,
    u_rootOcclusion: .53, u_windStrength: 2.4, u_flutter: 1.92, u_thickness: .39,
  });
  const roots = [[-38.53, 40.92, 91.46], [-34.46, 37.09, 88.38], [-32.91, 33.95, 86.32],
    [-30.59, 33.32, 86.83], [-25.78, 25.59, 82.21], [-22.29, 23.08, 81.69], [-21.96, 17.55, 78.1]];
  roots.forEach(([x, y, z], i) => {
    records.push(3, Math.round(x * 100), Math.round(y * 100), Math.round(z * 100), i * 1.2, 1.21 + hash(i, 15) * .86);
  });
  return { parts: [{ mesh, material: mat, tint: [1, 1, 1, 1], soft: .2, opaque: true }],
    lodDistance: 11000, drawDistance: 36000, shadowDistance: 22500, far: [], farDistance: 0 };
}

export function scrub(records) {
  const broad = foliageMap('leaves', 1.14), small = foliageMap('sprigs', .66);
  const kinds = [
    ['scrub', broad, .89, 1.18, -.28, [.48, .58, .66], 21, 9],
    ['heath', small, 1.34, .62, .3, [.53, .5, .53], 18, 8],
    ['myrtle', broad, 1.07, .85, .12, [.49, .54, .58], 23, 10],
  ].map(([name, map, breadth, height, lean, tint, count, farCount]) => {
    const near = crown(name, count, breadth, height, lean);
    const far = crown(name + '-far', farCount, breadth, height, lean);
    const color = scale => ({ r: tint[0] * scale, g: tint[1] * scale, b: tint[2] * scale, a: 1 });
    const leaf = material(name, 'foliage', {
      u_albedo: map.albedo, u_leafSurface: map.surface, u_leafRelief: 1.24, u_useTexture: 1,
      u_baseColor: color(.35), u_tipColor: color(1), u_groundNormal: .13,
      u_roughness: .68, u_specular: .26, u_alphaCutoff: .35, u_translucency: .53,
      u_translucencyColor: { r: .96, g: .91, b: .44, a: 1 }, u_rootOcclusion: .79,
      u_windStrength: 3.4, u_windDirection: 259, u_flutter: 1.25, u_thickness: .35,
    });
    return { parts: [{ mesh: near, lod1Mesh: far, material: leaf, texture: map.albedo,
      tint: [1, 1, 1, 1], soft: .15, opaque: true }],
      lodDistance: 9400, drawDistance: 36000, shadowDistance: 22500, far: [], farDistance: 0 };
  });
  kinds.push(pandanus(records));
  return kinds;
}
