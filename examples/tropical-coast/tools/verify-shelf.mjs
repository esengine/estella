// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Check the exported asset, including its byte order, extent and height scale.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const { PNG } = createRequire(new URL('../../../pipeline/package.json', import.meta.url))('pngjs');
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const scene = JSON.parse(read('assets/scenes/main.esscene'));
const components = scene.entities.find(e => e.name === 'Beach and submarine shelf').components;
const data = name => components.find(c => c.type === name).data;
const terrain = data('Terrain');
const base = data('Transform').position.y;
const map = PNG.sync.read(read(terrain.heightmap));
assert.equal(terrain.heightmapFormat, 1);
function height(x, z) {
  const i = Math.round((.5 + x * 100 / terrain.sizeX) * (map.width - 1));
  const j = Math.round((.5 + z * 100 / terrain.sizeZ) * (map.height - 1));
  return (base + terrain.height * map.data.readUInt16BE(4 * (j * map.width + i)) / 65535) / 100;
}

// The back of the bay turns through two near-right angles. A width
// measured along X collapsed there, leaving deep water right at the cliff.
for (const [x, z] of [[-6, -68], [-10, -58], [-18, -53], [-24, -49], [-36, -42]]) {
  const h = height(x, z);
  assert.ok(h > -2 && h < 0, `Expected a submerged ledge at ${x}, ${z} m, got ${h} m`);
}
assert.ok(height(22, -53) < -25, 'The ledge must drop away to the open sea');
assert.ok(height(-36, 25) > 0 && height(-14, 25) < 0, 'The sandy beach must cross the waterline');
console.log('Submerged ledge, open sea and beach verified.');
