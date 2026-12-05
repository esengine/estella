// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  water-shoaling.mjs — swell running up a beach stands taller as the water shallows, as linear wave theory says, until it breaks.
 *
 * The summed waves (waves.ts) are deep-water waves everywhere; the wavelet grid (sdk/src/water/waveletGrid.ts) carries each band at the
 * group velocity of the depth under it, and the energy a crest carries is held: its height grows by the shoaling coefficient
 * K = sqrt(c_g deep / c_g), c_g = (omega / k) (1 + 2kd / sinh 2kd) / 2 at the k that k tanh(kd) = k0 gives, until the crests stand 0.78
 * of the depth; on the way in it turns toward the beach (Snell), and its rays spread by sqrt(cos theta0 / cos theta). This draws an
 * ocean over a plane beach (a terrain from a heightmap this writes: 20 m deep at one edge, 4 m out of the water at the other) with the
 * waves heading up it, reads the drawn surface along slices at several depths (as water-surface-height.mjs does) at instants across a
 * period and at places along the shore, and sets each column's RMS over time against the summed waves' there, which Waters.sample gives with the wavelet grid left out (ESTELLA_VERIFY_WATER_PROBE_SUMMED):
 * the mean ratio must be within TOL of K relative to the zone's deep edge (where the swell enters the grid), the bands' coefficients
 * weighed by their heights. The breaking limit is not read here: near the shoreline the zone's own shore share flattens the summed waves.
 *
 *   node tools/water-shoaling.mjs --write     writes the scene and heightmap into fixtures/scenes/water-shoaling/
 *   node tools/water-shoaling.mjs [--backend webgpu] [--no-build] [--grid-off]   (--grid-off: the summed waves alone, which must fail)
 */
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { ROOT } from './lib/repo.mjs';
import { runElectron } from './lib/electronRun.mjs';
import { runTool } from './lib/runTool.mjs';
import { readPNG } from './lib/png.mjs';

const DIR = path.join(ROOT, 'fixtures', 'scenes', 'water-shoaling');
const W = 6000, H = 600, HALF = 150, EYE_Y = 100, DIST = 400, SLAB = 1;
const WAVE_HEIGHT = 10, WAVE_LENGTH = 8000;
/** The beach: SIZE square, its ground from BOTTOM (deep edge, -z) to BOTTOM + RISE (+z), linearly. */
const SIZE = 40000, BOTTOM = -2000, RISE = 2400;
/** The slices, by the depth of the water under them (world units), the ratio within TOL of the theory's. */
const DEPTHS = [800, 200, 100];
const TOL = 0.15;
/**
 * Each depth is read by cameras side by side along the shore (each sees 30 m of it, W / H times 2 HALF), and each camera at instants across
 * about one period of the longest wave. Neighbouring headings of one wave are drawn coherently, so they cross into a short-crested pattern
 * up to about 210 m long along the shore: the cameras cover 240 m of it, and the comparison is of the waves' energy over all of it (their
 * heights' variance), not of one place in the pattern.
 */
const CAMERAS = Array.from({ length: 8 }, (_, i) => (i - 3.5) * 3000);
const STEPS = Array.from({ length: 4 }, (_, i) => 600 + i * 108);
/** The wave set's rows (heading, length share, height share, speed share), as waves.ts builds them. */
const SET = (() => {
  const raw = [];
  for (let i = 0; i < 8; i++) {
    const length = 0.78 ** i, turn = i * 0.6180339887;
    raw.push([i === 0 ? 0 : 65 * ((turn - Math.floor(turn)) * 2 - 1), length, length ** 0.9, 1]);
  }
  const total = raw.reduce((s, w) => s + w[2], 0);
  return raw.map(([h, l, a, s]) => [h, l, (a * 2) / total, s]);
})();
const zAtDepth = (d) => ((-BOTTOM - d) / RISE - 0.5) * SIZE;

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

function sceneFor(depth, camX) {
  nextId = 0;
  const z0 = zAtDepth(depth);
  return { version: 4, name: `water-shoaling-${depth}x${camX}`, entities: [
    ent('Camera', [tf([camX, EYE_Y, z0 + DIST]), { type: 'Camera', data: { projectionType: 0, fov: (2 * Math.atan(HALF / DIST) * 180) / Math.PI, nearPlane: DIST - SLAB, farPlane: 6000, isActive: true, priority: 0 } }]),
    ent('Sun', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 }, rotation: { x: -0.403, y: 0.2725, z: 0.1271, w: 0.8644 } } }, { type: 'Light', data: { type: 1, color: { r: 1, g: 1, b: 1, a: 1 }, intensity: 6, enabled: true } }]),
    ent('Wall', [tf([camX, 0, z0 - SLAB - 0.5], [4000, 2000, 0.01]), { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: { r: 1, g: 0, b: 0, a: 1 }, lit: false, opaque: true, enabled: true } }]),
    ent('Beach', [tf([0, BOTTOM, 0]), { type: 'Terrain', data: { extent: 0, heightmap: '/scenes/water-shoaling/beach.png', heightmapFormat: 0, sizeX: SIZE, sizeZ: SIZE, height: RISE, collision: false } }]),
    ent('Zone', [tf([0, 0, 0]), { type: 'WaterZone', data: { sizeX: SIZE, sizeZ: SIZE, resolution: 512, waveLength: WAVE_LENGTH, material: '/scenes/water-shoaling/hard.esmaterial', waveSpeed: 1, waveDirection: 0, surf: 0, ripples: 0, farDistance: false } }]),
    ent('Sea', [tf([0, 0, 0]), { type: 'WaterBody', data: { form: 0, waveHeight: WAVE_HEIGHT, affectsTerrain: false, underwaterEnabled: false } }]),
  ] };
}

/** Linear theory's height over the deep sea's at `depth` for a wave of deep wavenumber k0 heading `heading` degrees off the shore normal. */
function linear(k0, heading, depth) {
  const g = 9.81 * 100;
  let k = k0;
  if (k0 * depth < 4) {
    k = k0 / Math.sqrt(Math.max(Math.tanh(k0 * depth), 1e-4));
    for (let i = 0; i < 20; i++) { const t = Math.tanh(k * depth); k -= (k * t - k0) / (t + k * depth * (1 - t * t)); }
  }
  const omega = Math.sqrt(g * k0);
  const x = Math.min(2 * k * depth, 40);
  const group = (omega / k) * 0.5 * (1 + x / Math.sinh(x)), deep = (0.5 * omega) / k0;
  // Refraction on the way in (Snell: sin theta / c held): the rays spread, and the height falls by sqrt(cos theta0 / cos theta).
  const theta0 = (Math.abs(heading) * Math.PI) / 180;
  const theta = Math.asin(Math.min((Math.sin(theta0) * k0) / k, 1));
  return Math.sqrt(deep / group) * Math.sqrt(Math.cos(theta0) / Math.max(Math.cos(theta), 1e-3));
}

/** The zone's deep edge, where the ambient swell enters the wavelet grid. */
const EDGE_DEPTH = -BOTTOM;

/**
 * The coefficient the theory gives at `depth`, the bands weighed by their heights, each held to the breaking limit. The swell enters the
 * grid at the zone's deep edge with the summed waves' height, so each band's coefficient is taken relative to the one it has there.
 */
function theory(depth) {
  let num = 0, den = 0;
  for (const [heading, lengthShare, heightShare] of SET) {
    const k0 = (2 * Math.PI) / (WAVE_LENGTH * lengthShare);
    const K = Math.min(linear(k0, heading, depth) / linear(k0, heading, EDGE_DEPTH), (0.39 * depth) / WAVE_HEIGHT);
    num += (K * heightShare) ** 2;
    den += heightShare ** 2;
  }
  return Math.sqrt(num / den);
}

if (process.argv.includes('--write')) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path.join(DIR, 'beach.png'), png16(257, 257, (_x, y) => y / 256));
  writeFileSync(path.join(DIR, 'hard.esmaterial'), JSON.stringify({ version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: { u_edgeSoftness: 0 } }, null, 2) + '\n');
  for (const d of DEPTHS) for (const camX of CAMERAS) writeFileSync(path.join(DIR, `depth${d}x${camX}.esscene`), JSON.stringify(sceneFor(d, camX), null, 1) + '\n');
  console.log(`water-shoaling: wrote the beach and ${DEPTHS.length * CAMERAS.length} scenes into ${path.relative(ROOT, DIR)}`);
  process.exit(0);
}

const backend = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : 'webgl2';
if (!process.argv.includes('--no-build')) runTool('node', ['tools/render-host/build.mjs'], { cwd: ROOT, encoding: 'utf8' });
const work = mkdtempSync(path.join(tmpdir(), 'water-shoaling-'));
let failed = false;
const rms = (v) => { const m = v.reduce((s, x) => s + x, 0) / v.length; return Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / v.length); };
try {
  // One run: the first depth's scene settled for STEPS[0] frames, then every depth and camera in turn, the camera and the red wall moved to
  // it (entities 0 and 2 of every scene this writes), read at the instants STEPS apart. The engine starts, compiles and bakes once.
  const columns = [];
  for (let c = 10; c < W; c += 20) columns.push(c);
  const shots = [];
  for (const depth of DEPTHS) for (const camX of CAMERAS) STEPS.forEach((steps, i) => {
    const z0 = zAtDepth(depth);
    shots.push({
      key: `${depth}:${camX}`,
      writes: i > 0 ? [] : [
        { entity: 0, component: 'Transform', key: 'position', value: { x: camX, y: EYE_Y, z: z0 + DIST } },
        { entity: 2, component: 'Transform', key: 'position', value: { x: camX, y: 0, z: z0 - SLAB - 0.5 } },
      ],
      steps: i > 0 ? steps - STEPS[i - 1] : 2,
      out: path.join(work, `depth${depth}x${camX}-${i}.png`),
      probe: columns.map((c) => [camX + ((c + 0.5) / W * 2 - 1) * HALF * (W / H), z0]),
    });
  });
  const r = runElectron(['tools/render-host/run.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 900000, env: {
    ESTELLA_VERIFY_HOST: 'engine', ESTELLA_VERIFY_TIMEOUT_MS: '880000', ESTELLA_VERIFY_BACKEND: backend,
    ESTELLA_VERIFY_SCENE: `/scenes/water-shoaling/depth${DEPTHS[0]}x${CAMERAS[0]}.esscene`, ESTELLA_VERIFY_W: String(W), ESTELLA_VERIFY_H: String(H),
    ESTELLA_VERIFY_STEPS: String(STEPS[0]), ESTELLA_VERIFY_WARM: '1',
    ESTELLA_VERIFY_WATER_WAVELETS: process.argv.includes('--grid-off') ? '0' : '1', ESTELLA_VERIFY_WATER_PROBE_SUMMED: '1',
    ESTELLA_VERIFY_SHOTS: JSON.stringify(shots.map(({ writes, steps, out, probe }) => ({ writes, steps, out, probe }))) } });
  const text = `${r.stdout}${r.stderr}`;
  const waters = new Map();
  for (const m of text.matchAll(/\[verify:water-shot\] (.*)/g)) { const w = JSON.parse(m[1]); waters.set(w.shot, w); }
  if (waters.size !== shots.length) throw new Error(`water-shoaling: ${waters.size} of ${shots.length} shots read back:
${text.slice(-2000)}`);
  // Each column's heights over the instants, drawn and as Waters.sample gives them: a column's RMS over time is how tall its waves stand,
  // whichever way they head (across the slice, a crest square to the beach is one height; refraction turns them so).
  const drawn = new Map(), sampled = new Map();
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
  for (const depth of DEPTHS) {
    const mine = full.filter((key) => key.startsWith(`${depth}:`));
    const drawnRms = pooled(mine, drawn), sampledRms = pooled(mine, sampled);
    const ratio = drawnRms / Math.max(sampledRms, 1e-6), want = theory(depth);
    const each = CAMERAS.map((camX) => {
      const here = mine.filter((key) => key.startsWith(`${depth}:${camX}:`));
      return (pooled(here, drawn) / Math.max(pooled(here, sampled), 1e-6)).toFixed(2);
    });
    console.log(`  ${depth / 100} m, each place along the shore: ${each.join(' ')}`);
    const bad = !(mine.length > 200 * CAMERAS.length) || !(Math.abs(ratio / want - 1) < TOL);
    failed ||= bad;
    console.log(`${bad ? '✗' : '✓'} water-shoaling (${backend}) ${depth / 100} m deep: the surface moves ${ratio.toFixed(2)}× the summed waves, theory ${want.toFixed(2)}×`
      + ` (within ${100 * TOL}%; ${mine.length} columns, drawn RMS ${drawnRms.toFixed(2)}, summed ${sampledRms.toFixed(2)})`);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(failed ? 1 : 0);
