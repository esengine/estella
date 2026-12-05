// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  water-cliff.mjs — a cliff gives the swell back: in front of it the sea stands √2 times as tall as the open sea, as incident and
 *        reflected waves of one height make.
 *
 * The summed waves (waves.ts) run on into whatever stands in the water; the wavelet grid (sdk/src/water/waveletGrid.ts) gives a wave traced
 * back into a shore the mirrored heading, as much as the shore is steep (the zone's steepness: 1 a cliff, 0 a beach). This draws an ocean
 * 20 m deep that meets a cliff (a terrain from a heightmap this writes, stepping from the sea bed to dry land within one texel) with the
 * waves heading square onto it, and reads the drawn surface along slices 6 to 20 m in front of it (as water-surface-height.mjs does) at
 * instants across a period, against the summed waves there, which Waters.sample gives with the wavelet grid left out
 * (ESTELLA_VERIFY_WATER_PROBE_SUMMED). A perfect reflector doubles the waves' energy, so
 * the drawn RMS over all slices is √2 that of the summed waves: the incident and reflected trains cross into a standing pattern whose nodes
 * and antinodes the slices, spread over more than half the longest wave, average out. The water is deep (k d over 4 for the longest wave),
 * so nothing shoals. With the grid off the ratio is 1, and this fails.
 *
 *   node tools/water-cliff.mjs --write     writes the scenes and the heightmap into fixtures/scenes/water-cliff/
 *   node tools/water-cliff.mjs [--backend webgpu] [--no-build] [--grid-off]   (--grid-off: the summed waves alone, which must fail)
 */
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { ROOT } from './lib/repo.mjs';
import { runElectron } from './lib/electronRun.mjs';
import { runTool } from './lib/runTool.mjs';
import { readPNG } from './lib/png.mjs';

const DIR = path.join(ROOT, 'fixtures', 'scenes', 'water-cliff');
const W = 6000, H = 600, HALF = 150, EYE_Y = 100, DIST = 400, SLAB = 1;
const WAVE_HEIGHT = 10, WAVE_LENGTH = 3000;
/** The sea: SIZE square, its bed BOTTOM deep; the cliff's face at z = CLIFF, land RISE above the bed on the -z side of it. */
const SIZE = 20000, BOTTOM = -2000, RISE = 2500, CLIFF = -6000;
/** The slices, by their distance from the cliff's face (world units); the drawn RMS over all of them within TOL of THEORY times the summed. */
const SLICES = Array.from({ length: 8 }, (_, i) => 600 + i * 200);
const THEORY = Math.SQRT2, TOL = 0.15;
/** Two cameras along the cliff for each slice, 30 m of it each; the instants across about one period of the longest wave. */
const CAMERAS = [-1500, 1500];
const STEPS = Array.from({ length: 4 }, (_, i) => 600 + i * 66);

/** A 16-bit greyscale PNG, rows of `fn(x, y)` in 0..1. */
function png16(w, h, fn) {
  const raw = Buffer.alloc((w * 2 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 2 + 1)] = 0;
    for (let x = 0; x < w; x++) raw.writeUInt16BE(Math.round(Math.min(Math.max(fn(x, y), 0), 1) * 65535), y * (w * 2 + 1) + 1 + x * 2);
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 16; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

let nextId = 0;
const ent = (name, components) => ({ id: nextId++, name, parent: null, children: [], visible: true, components });
const tf = (p, s) => ({ type: 'Transform', data: { position: { x: p[0], y: p[1], z: p[2] }, ...(s ? { scale: { x: s[0], y: s[1], z: s[2] } } : {}) } });

function sceneFor(d, camX) {
  nextId = 0;
  const z0 = CLIFF + d;
  return { version: 4, name: `water-cliff-${d}x${camX}`, entities: [
    // Looking toward the cliff (-z) from the open sea's side of the slice.
    ent('Camera', [tf([camX, EYE_Y, z0 + DIST]), { type: 'Camera', data: { projectionType: 0, fov: (2 * Math.atan(HALF / DIST) * 180) / Math.PI, nearPlane: DIST - SLAB, farPlane: 6000, isActive: true, priority: 0 } }]),
    ent('Sun', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 }, rotation: { x: -0.403, y: 0.2725, z: 0.1271, w: 0.8644 } } }, { type: 'Light', data: { type: 1, color: { r: 1, g: 1, b: 1, a: 1 }, intensity: 6, enabled: true } }]),
    // The red wall behind the slice (builtin:cube is 100 units a side): what is not wall in a column is the surface at z = z0.
    ent('Wall', [tf([camX, 0, z0 - SLAB - 0.5], [4000, 2000, 0.01]), { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: { r: 1, g: 0, b: 0, a: 1 }, lit: false, opaque: true, enabled: true } }]),
    ent('Cliff', [tf([0, BOTTOM, 0]), { type: 'Terrain', data: { extent: 0, heightmap: '/scenes/water-cliff/cliff.png', heightmapFormat: 0, sizeX: SIZE, sizeZ: SIZE, height: RISE, collision: false } }]),
    // Waves heading -z (direction 180), square onto the cliff.
    ent('Zone', [tf([0, 0, 0]), { type: 'WaterZone', data: { sizeX: SIZE, sizeZ: SIZE, resolution: 512, waveLength: WAVE_LENGTH, material: '/scenes/water-cliff/hard.esmaterial', waveSpeed: 1, waveDirection: 180, surf: 0, ripples: 0, farDistance: false } }]),
    ent('Sea', [tf([0, 0, 0]), { type: 'WaterBody', data: { form: 0, waveHeight: WAVE_HEIGHT, affectsTerrain: false, underwaterEnabled: false } }]),
  ] };
}

if (process.argv.includes('--write')) {
  mkdirSync(DIR, { recursive: true });
  // Rows run along +z: the land (1) below the cliff's row, the sea bed (0) past it.
  const cliffRow = ((CLIFF + SIZE / 2) / SIZE) * 256;
  writeFileSync(path.join(DIR, 'cliff.png'), png16(257, 257, (_x, y) => (y <= cliffRow ? 1 : 0)));
  writeFileSync(path.join(DIR, 'hard.esmaterial'), JSON.stringify({ version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: { u_edgeSoftness: 0 } }, null, 2) + '\n');
  for (const d of SLICES) for (const camX of CAMERAS) writeFileSync(path.join(DIR, `d${d}x${camX}.esscene`), JSON.stringify(sceneFor(d, camX), null, 1) + '\n');
  console.log(`water-cliff: wrote the cliff and ${SLICES.length * CAMERAS.length} scenes into ${path.relative(ROOT, DIR)}`);
  process.exit(0);
}

const backend = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : 'webgl2';
if (!process.argv.includes('--no-build')) runTool('node', ['tools/render-host/build.mjs'], { cwd: ROOT, encoding: 'utf8' });
const work = mkdtempSync(path.join(tmpdir(), 'water-cliff-'));
const rms = (v) => { const m = v.reduce((s, x) => s + x, 0) / v.length; return Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / v.length); };
let failed = false;
try {
  // Each column's heights over the instants, drawn and as Waters.sample gives them, pooled by energy over every slice and camera.
  const drawn = new Map(), sampled = new Map();
  // One run: the first slice's scene settled for STEPS[0] frames, then every slice and camera in turn, the camera and the red wall moved to
  // it (entities 0 and 2 of every scene this writes), read at the instants STEPS apart. The engine starts, compiles and bakes once.
  const columns = [];
  for (let c = 10; c < W; c += 20) columns.push(c);
  const shots = [];
  for (const d of SLICES) for (const camX of CAMERAS) STEPS.forEach((steps, i) => {
    const z0 = CLIFF + d;
    shots.push({
      key: `${d}:${camX}`, camX, d,
      writes: i > 0 ? [] : [
        { entity: 0, component: 'Transform', key: 'position', value: { x: camX, y: EYE_Y, z: z0 + DIST } },
        { entity: 2, component: 'Transform', key: 'position', value: { x: camX, y: 0, z: z0 - SLAB - 0.5 } },
      ],
      steps: i > 0 ? steps - STEPS[i - 1] : 2,
      out: path.join(work, `d${d}x${camX}-${i}.png`),
      probe: columns.map((c) => [camX + ((c + 0.5) / W * 2 - 1) * HALF * (W / H), z0]),
    });
  });
  const r = runElectron(['tools/render-host/run.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 900000, env: {
    ESTELLA_VERIFY_HOST: 'engine', ESTELLA_VERIFY_TIMEOUT_MS: '880000', ESTELLA_VERIFY_BACKEND: backend,
    ESTELLA_VERIFY_SCENE: `/scenes/water-cliff/d${SLICES[0]}x${CAMERAS[0]}.esscene`, ESTELLA_VERIFY_W: String(W), ESTELLA_VERIFY_H: String(H),
    ESTELLA_VERIFY_STEPS: String(STEPS[0]), ESTELLA_VERIFY_WARM: '1',
    ESTELLA_VERIFY_WATER_WAVELETS: process.argv.includes('--grid-off') ? '0' : '1', ESTELLA_VERIFY_WATER_PROBE_SUMMED: '1',
    ESTELLA_VERIFY_SHOTS: JSON.stringify(shots.map(({ writes, steps, out, probe }) => ({ writes, steps, out, probe }))) } });
  const text = `${r.stdout}${r.stderr}`;
  const waters = new Map();
  for (const m of text.matchAll(/\[verify:water-shot\] (.*)/g)) { const w = JSON.parse(m[1]); waters.set(w.shot, w); }
  if (waters.size !== shots.length) throw new Error(`water-cliff: ${waters.size} of ${shots.length} shots read back:
${text.slice(-2000)}`);
  shots.forEach((shot, n) => {
    const water = waters.get(n);
    const img = readPNG(readFileSync(shot.out));
    columns.forEach((c, i) => {
      let top = -1;
      for (let y = 0; y < H && top < 0; y++) { const [red, g, b] = img.px(c, y); if (!(red >= 253 && g <= 2 && b <= 2)) top = y; }
      if (top >= 0 && water.heights[i] != null) {
        const key = `${shot.key}:${c}`;
        if (!drawn.has(key)) { drawn.set(key, []); sampled.set(key, []); }
        drawn.get(key).push(EYE_Y + (0.5 - (top + 0.5) / H) * 2 * HALF);
        sampled.get(key).push(water.heights[i]);
      }
    });
  });
  const full = [...drawn.keys()].filter((key) => drawn.get(key).length === STEPS.length);
  const pooled = (keys, map) => Math.sqrt(keys.reduce((t, key) => t + rms(map.get(key)) ** 2, 0) / Math.max(keys.length, 1));
  for (const d of SLICES) {
    const mine = full.filter((key) => key.startsWith(`${d}:`));
    console.log(`  ${d / 100} m from the cliff: ${(pooled(mine, drawn) / Math.max(pooled(mine, sampled), 1e-6)).toFixed(2)}`);
  }
  const drawnRms = pooled(full, drawn), sampledRms = pooled(full, sampled);
  const ratio = drawnRms / Math.max(sampledRms, 1e-6);
  const bad = !(full.length > 200 * SLICES.length * CAMERAS.length) || !(Math.abs(ratio / THEORY - 1) < TOL);
  failed ||= bad;
  console.log(`${bad ? '✗' : '✓'} water-cliff (${backend}): in front of the cliff the surface moves ${ratio.toFixed(2)}× the summed waves, a perfect reflector ${THEORY.toFixed(2)}×`
    + ` (within ${100 * TOL}%; ${full.length} columns, drawn RMS ${drawnRms.toFixed(2)}, summed ${sampledRms.toFixed(2)})`);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(failed ? 1 : 0);
