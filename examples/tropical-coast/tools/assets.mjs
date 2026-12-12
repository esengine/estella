// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeMesh, packChannels, MeshChannel, MeshChannelType } from '../../../sdk/dist/index.node.js';

const { PNG } = createRequire(new URL('../../../pipeline/package.json', import.meta.url))('pngjs');
export const clamp = x => Math.min(Math.max(x, 0), 1);
export const mix = (a, b, t) => a + (b - a) * t;
export function smooth(a, b, t) {
  const u = clamp((t - a) / (b - a));
  return u * u * (3 - 2 * u);
}
export function hash(x, y, seed = 0) {
  let k = Math.imul(x, 1103515245) ^ Math.imul(y, 374761393) ^ Math.imul(seed, 1597334677);
  k = Math.imul(k ^ k >>> 16, 0x7feb352d);
  k = Math.imul(k ^ k >>> 15, 0x846ca68b);
  return ((k ^ k >>> 16) >>> 0) / 4294967296;
}

// Smooth value noise. Pass integer periods for maps that wrap.
export function noise(x, y, seed = 0, w = 0, h = w) {
  const i = Math.floor(x), j = Math.floor(y);
  const a = smooth(0, 1, x - i), b = smooth(0, 1, y - j);
  const x0 = w ? (i % w + w) % w : i, x1 = w ? (x0 + 1) % w : i + 1;
  const y0 = h ? (j % h + h) % h : j, y1 = h ? (y0 + 1) % h : j + 1;
  return mix(mix(hash(x0, y0, seed), hash(x1, y0, seed), a),
    mix(hash(x0, y1, seed), hash(x1, y1, seed), a), b) * 2 - 1;
}

export function asset(rel, type, data, importer = {}) {
  const path = fileURLToPath(new URL('../assets/' + rel, import.meta.url));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  if (!existsSync(path + '.meta')) {
    const meta = { uuid: randomUUID(), version: '2.0', type, importer };
    writeFileSync(path + '.meta', JSON.stringify(meta, null, 2) + '\n');
  }
  return 'assets/' + rel;
}

export function material(name, shader, properties, cull = 0) {
  return asset('materials/' + name + '.esmaterial', 'material', JSON.stringify({
    version: '1.0', type: 'material', shader: 'builtin:' + shader,
    blendMode: 0, depthTest: true, depthWrite: true, cull, properties,
  }, null, 2) + '\n');
}

export function texture(name, size, pixel, use = 'colour') {
  const png = new PNG({ width: size, height: size });
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const sample = pixel(i / size, j / size, i, j);
    for (let k = 0; k < 4; k++) {
      png.data[(j * size + i) * 4 + k] = Math.max(0, Math.min(255, Math.round(sample[k] ?? 255)));
    }
  }
  const settings = use === 'field' ? { use: 'data' } :
    { maxSize: size, compress: 'none', mipmaps: true, filterMode: 'linear', wrapMode: 'repeat', sRGB: use === 'colour' };
  return asset('textures/' + name + '.png', 'texture', PNG.sync.write(png), settings);
}

// Differentiate the periodic relief in metres, including across the seam.
export function normalMap(name, size, heights, metres) {
  const scale = size / (2 * metres);
  const at = (x, y) => heights[((y + size) % size) * size + (x + size) % size];
  return texture(name, size, (_, __, x, y) => {
    const dx = (at(x - 1, y) - at(x + 1, y)) * scale;
    const dy = (at(x, y - 1) - at(x, y + 1)) * scale;
    const gain = 127 / Math.hypot(dx, dy, 1);
    return [128 + dx * gain, 128 + dy * gain, 128 + gain];
  }, 'data');
}

// Positions in the recipe are metres. All saved geometry and scene transforms are centimetres.
export class Mesh {
  vertices = [];
  indices = [];
  add(x, y, z, u, v, colour) {
    return this.vertices.push({ p: [x * 100, y * 100, z * 100], uv: [u, v], colour, n: [0, 0, 0] }) - 1;
  }
  face(a, b, c) {
    const [p, q, r] = [a, b, c].map(i => this.vertices[i].p);
    const [x, y, z] = q.map((v, i) => v - p[i]), [s, t, u] = r.map((v, i) => v - p[i]);
    const normal = [y * u - z * t, z * s - x * u, x * t - y * s];
    for (const j of [a, b, c]) for (let k = 0; k < 3; k++) this.vertices[j].n[k] += normal[k];
    this.indices.push(a, b, c);
  }
  save(name) {
    const { channels, vertexStride } = packChannels([
      { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
      { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
      { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
      { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
    ]);
    const vertexCount = this.vertices.length;
    const vertices = new Uint8Array(vertexCount * vertexStride);
    const view = new DataView(vertices.buffer);
    const aabbMin = [Infinity, Infinity, Infinity], aabbMax = [-Infinity, -Infinity, -Infinity];
    this.vertices.forEach(({ p, uv, n, colour }, i) => {
      const at = i * vertexStride;
      const length = Math.hypot(...n) || 1;
      for (let k = 0; k < 3; k++) {
        view.setFloat32(at + channels[0].offset + k * 4, p[k], true);
        view.setFloat32(at + channels[3].offset + k * 4, n[k] / length, true);
        aabbMin[k] = Math.min(aabbMin[k], p[k]);
        aabbMax[k] = Math.max(aabbMax[k], p[k]);
      }
      uv.forEach((value, k) => view.setFloat32(at + channels[1].offset + k * 4, value, true));
      for (let k = 0; k < 4; k++) vertices[at + channels[2].offset + k] = Math.round(255 * clamp(colour[k] ?? 1));
    });
    return asset('models/' + name + '.esmesh', 'mesh', Buffer.from(encodeMesh({
      channels, vertexStride, vertexCount, vertices, indices: new Uint32Array(this.indices), aabbMin, aabbMax,
    })));
  }
}
