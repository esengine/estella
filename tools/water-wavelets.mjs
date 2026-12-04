// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  water-wavelets.mjs — a breakwater casts the shadow of the swell, and leaves the open water beside it as it was.
 *
 * The summed waves (waves.ts) run through anything in the water; the wavelet grid (sdk/src/water/waveletGrid.ts) gives back what stands in
 * their way. This draws an ocean with a long thin breakwater (an exclusion volume) across the waves' path and, as water-surface-height.mjs does, reads the drawn
 * surface along a slice a little behind it: one camera behind the island (in its shadow), one beside it (open water). Waters.sample, which
 * knows nothing of the island's effect, is the summed waves there. Behind the island the drawn surface must stand far closer to still than
 * the summed waves (its RMS under SHADOW_MOST of theirs); beside it, within OPEN_TOL of them.
 *
 *   node tools/water-wavelets.mjs --write     writes the scenes into fixtures/scenes/water-wavelets/
 *   node tools/water-wavelets.mjs [--backend webgpu] [--no-build]
 */
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ROOT } from './lib/repo.mjs';
import { runElectron } from './lib/electronRun.mjs';
import { runTool } from './lib/runTool.mjs';
import { readPNG } from './lib/png.mjs';

const DIR = path.join(ROOT, 'fixtures', 'scenes', 'water-wavelets');
const W = 1200, H = 600, HALF = 150, EYE_Y = 100, DIST = 400, SLAB = 1;
/** The slice, this far behind the island's back. */
const Z0 = 400;
const WAVE_HEIGHT = 40;
/** The breakwater: across x from -ISLAND_X to 0, ISLAND_Z thick, its middle at z = 0. */
const ISLAND_X = 1200, ISLAND_Z = 400;
/** Behind the island the drawn RMS is under this share of the summed waves'; beside it within this share of them. */
const SHADOW_MOST = 0.6, OPEN_TOL = 0.25;
/** Camera x (behind the island, beside it), each read at several instants after the shadow has had time to form. */
const CAMERAS = [-600, 600];
const STEPS = [600, 645, 690];

let nextId = 0;
const ent = (name, components) => ({ id: nextId++, name, parent: null, children: [], visible: true, components });
const tf = (p, s) => ({ type: 'Transform', data: { position: { x: p[0], y: p[1], z: p[2] }, ...(s ? { scale: { x: s[0], y: s[1], z: s[2] } } : {}) } });

function sceneFor(camX) {
  nextId = 0;
  return { version: 4, name: `water-wavelets-${camX}`, entities: [
    ent('Camera', [tf([camX, EYE_Y, Z0 + DIST]), { type: 'Camera', data: { projectionType: 0, fov: (2 * Math.atan(HALF / DIST) * 180) / Math.PI, nearPlane: DIST - SLAB, farPlane: 6000, isActive: true, priority: 0 } }]),
    ent('Sun', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 }, rotation: { x: -0.403, y: 0.2725, z: 0.1271, w: 0.8644 } } }, { type: 'Light', data: { type: 1, color: { r: 1, g: 1, b: 1, a: 1 }, intensity: 6, enabled: true } }]),
    // The red wall behind the slice (builtin:cube is 100 units a side): what is not wall in a column is the surface at z = Z0.
    ent('Wall', [tf([camX, 0, Z0 - SLAB - 0.5], [4000, 2000, 0.01]), { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: { r: 1, g: 0, b: 0, a: 1 }, lit: false, opaque: true, enabled: true } }]),
    // Waves heading +z (direction 0), toward the island and on past it to the slice.
    ent('Zone', [tf([0, 0, 0]), { type: 'WaterZone', data: { sizeX: 6000, sizeZ: 6000, resolution: 512, material: '/scenes/water-wavelets/hard.esmaterial', waveSpeed: 1, waveDirection: 0, surf: 0, ripples: 0, farDistance: false } }]),
    ent('Sea', [tf([0, 0, 0]), { type: 'WaterBody', data: { form: 0, waveHeight: WAVE_HEIGHT, affectsTerrain: false, underwaterEnabled: false } }]),
    // A breakwater: an exclusion volume keeps the water out of its box, as a wall standing in the sea would (an island needs a terrain to raise).
    ent('Breakwater', [tf([-ISLAND_X / 2, 0, 0]), { type: 'WaterBody', data: { form: 4, sizeX: ISLAND_X, sizeZ: ISLAND_Z, sizeY: 4000, affectsTerrain: false, underwaterEnabled: false } }]),
  ] };
}

if (process.argv.includes('--write')) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path.join(DIR, 'hard.esmaterial'), JSON.stringify({ version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: { u_edgeSoftness: 0 } }, null, 2) + '\n');
  for (const camX of CAMERAS) writeFileSync(path.join(DIR, `slice${camX}.esscene`), JSON.stringify(sceneFor(camX), null, 1) + '\n');
  console.log(`water-wavelets: wrote ${CAMERAS.length} scenes into ${path.relative(ROOT, DIR)}`);
  process.exit(0);
}

const backend = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : 'webgl2';
if (!process.argv.includes('--no-build')) runTool('node', ['tools/render-host/build.mjs'], { cwd: ROOT, encoding: 'utf8' });
const work = mkdtempSync(path.join(tmpdir(), 'water-wavelets-'));
let failed = false;
const rms = (v) => { const m = v.reduce((s, x) => s + x, 0) / v.length; return Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / v.length); };
try {
  const ratios = {};
  for (const camX of CAMERAS) {
    const drawn = [], sampled = [];
    for (const steps of STEPS) {
      const columns = [];
      for (let c = 10; c < W; c += 20) columns.push(c);
      const worldX = (c) => camX + ((c + 0.5) / W * 2 - 1) * HALF * (W / H);
      const out = path.join(work, `slice${camX}-${steps}.png`);
      const r = runElectron(['tools/render-host/run.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 300000, env: {
        ESTELLA_VERIFY_HOST: 'engine', ESTELLA_VERIFY_TIMEOUT_MS: '280000', ESTELLA_VERIFY_BACKEND: backend,
        ESTELLA_VERIFY_SCENE: `/scenes/water-wavelets/slice${camX}.esscene`, ESTELLA_VERIFY_W: String(W), ESTELLA_VERIFY_H: String(H),
        ESTELLA_VERIFY_STEPS: String(steps), ESTELLA_VERIFY_WARM: '1', ESTELLA_VERIFY_OUT: out,
        ESTELLA_VERIFY_WATER_PROBE: JSON.stringify(columns.map((c) => [worldX(c), Z0])) } });
      const text = `${r.stdout}${r.stderr}`;
      const probe = text.match(/\[verify:water\] (.*)/);
      if (!probe) throw new Error(`slice${camX} did not render:\n${text.slice(-2000)}`);
      const water = JSON.parse(probe[1]);
      const img = readPNG(readFileSync(out));
      columns.forEach((c, i) => {
        let top = -1;
        for (let y = 0; y < H && top < 0; y++) { const [red, g, b] = img.px(c, y); if (!(red >= 253 && g <= 2 && b <= 2)) top = y; }
        if (top >= 0 && water.heights[i] != null) {
          drawn.push(EYE_Y + (0.5 - (top + 0.5) / H) * 2 * HALF);
          sampled.push(water.heights[i]);
        }
      });
    }
    ratios[camX] = rms(drawn) / Math.max(rms(sampled), 1e-6);
    console.log(`  camera x ${camX}: drawn RMS ${rms(drawn).toFixed(2)}, summed waves ${rms(sampled).toFixed(2)} (${drawn.length} columns)`);
  }
  const shadow = ratios[CAMERAS[0]], open = ratios[CAMERAS[1]];
  failed = !(shadow < SHADOW_MOST) || !(Math.abs(open - 1) < OPEN_TOL);
  console.log(`${failed ? '✗' : '✓'} water-wavelets (${backend}): behind the island the surface moves ${(100 * shadow).toFixed(0)}% as much as the summed waves`
    + ` (at most ${100 * SHADOW_MOST}%), beside it ${(100 * open).toFixed(0)}% (within ${100 * OPEN_TOL}% of all)`);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(failed ? 1 : 0);
