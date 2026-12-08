// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateTerrain, terrainDigest, tiledMap } from '../src/terrain.ts';

const seed = Number(process.argv[2]);
assert(Number.isInteger(seed) && seed > 0 && seed <= 2147483647 && process.argv[3],
    'Usage: node examples/last-basin/tools/export-map.mjs <positive seed> <output.tmj>');
const out = path.resolve(process.argv[3]);
assert.equal(path.extname(out), '.tmj');
const atlas = fileURLToPath(new URL('../assets/art/terrain.png', import.meta.url));
const source = path.relative(path.dirname(out), atlas).split(path.sep).join('/');
const terrain = generateTerrain(seed);
await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(tiledMap(seed, terrain, source)) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ seed, terrainDigest: terrainDigest(terrain), out }));
