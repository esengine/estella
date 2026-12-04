// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  water-wavelets.mjs — a breakwater casts the shadow of the swell, and leaves the open water beside it as it was.
 *
 * The summed waves (waves.ts) run through anything in the water; the wavelet grid (sdk/src/water/waveletGrid.ts) gives back what stands in
 * their way. This draws an ocean with a breakwater (an exclusion volume) across the waves' path and, as water-surface-height.mjs does, reads the drawn
 * surface along a slice a little behind it: one camera behind the island (in its shadow), one beside it (open water), and Waters.sample
 * at the same columns. Behind the island the drawn surface must stand far closer to still than beside it (its RMS under SHADOW_MOST of the
 * open water's), and so must Waters.sample, which reads the zone's settled grid back (a floating body rides what is drawn); behind it the
 * two agree within AGREE of the open water's RMS; beside it the drawn surface is within OPEN_TOL of Waters.sample.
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
const WAVE_HEIGHT = 40;
/** Behind the breakwater the drawn RMS is under this share of the summed waves'; beside it within this share of them. */
const SHADOW_MOST = 0.6, OPEN_TOL = 0.25, AGREE = 0.25;
/** Each camera is read at several instants after the shadow has had time to form. */
const STEPS = [600, 645, 690];
/**
 * Two breakwaters, across x from -wall[0] to 0, wall[1] thick about z = 0, each read along a slice z0 behind it with one camera behind it
 * and one beside it. The waves head up to 65 degrees either side of +z, so a place is in the open only as far beside the breakwater's end
 * as z0 times tan 65 (and in its full shadow as far inside it). NEAR: 4 m behind, inside the live grid about the eye. FAR: 120 m behind a
 * 600 m breakwater that lies past the live grid's window: its shadow comes from the zone's settled grid (with only the live grid, the swell
 * there would be the open sea's).
 */
const SCENARIOS = [
  { name: 'near', zone: 20000, wall: [1200, 400], z0: 400, cameras: [-600, 5000] },
  { name: 'far', zone: 160000, wall: [60000, 1500], z0: 12000, cameras: [-30000, 30000] },
];

let nextId = 0;
const ent = (name, components) => ({ id: nextId++, name, parent: null, children: [], visible: true, components });
const tf = (p, s) => ({ type: 'Transform', data: { position: { x: p[0], y: p[1], z: p[2] }, ...(s ? { scale: { x: s[0], y: s[1], z: s[2] } } : {}) } });

function sceneFor({ name, zone, wall, z0 }, camX) {
  nextId = 0;
  return { version: 4, name: `water-wavelets-${name}${camX}`, entities: [
    ent('Camera', [tf([camX, EYE_Y, z0 + DIST]), { type: 'Camera', data: { projectionType: 0, fov: (2 * Math.atan(HALF / DIST) * 180) / Math.PI, nearPlane: DIST - SLAB, farPlane: 6000, isActive: true, priority: 0 } }]),
    ent('Sun', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 }, rotation: { x: -0.403, y: 0.2725, z: 0.1271, w: 0.8644 } } }, { type: 'Light', data: { type: 1, color: { r: 1, g: 1, b: 1, a: 1 }, intensity: 6, enabled: true } }]),
    // The red wall behind the slice (builtin:cube is 100 units a side): what is not wall in a column is the surface at z = z0.
    ent('Wall', [tf([camX, 0, z0 - SLAB - 0.5], [4000, 2000, 0.01]), { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: { r: 1, g: 0, b: 0, a: 1 }, lit: false, opaque: true, enabled: true } }]),
    // Waves heading +z (direction 0), toward the breakwater and on past it to the slice.
    ent('Zone', [tf([0, 0, 0]), { type: 'WaterZone', data: { sizeX: zone, sizeZ: zone, resolution: 512, material: '/scenes/water-wavelets/hard.esmaterial', waveSpeed: 1, waveDirection: 0, surf: 0, ripples: 0, farDistance: false } }]),
    ent('Sea', [tf([0, 0, 0]), { type: 'WaterBody', data: { form: 0, waveHeight: WAVE_HEIGHT, affectsTerrain: false, underwaterEnabled: false } }]),
    // An exclusion volume keeps the water out of its box, as a wall standing in the sea would (an island needs a terrain to raise).
    ent('Breakwater', [tf([-wall[0] / 2, 0, 0]), { type: 'WaterBody', data: { form: 4, sizeX: wall[0], sizeZ: wall[1], sizeY: 4000, affectsTerrain: false, underwaterEnabled: false } }]),
  ] };
}

if (process.argv.includes('--write')) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path.join(DIR, 'hard.esmaterial'), JSON.stringify({ version: '1.0', type: 'material', shader: 'builtin:water', blendMode: 0, depthTest: true, depthWrite: true, cull: 0, properties: { u_edgeSoftness: 0 } }, null, 2) + '\n');
  for (const sc of SCENARIOS) for (const camX of sc.cameras) writeFileSync(path.join(DIR, `${sc.name}${camX}.esscene`), JSON.stringify(sceneFor(sc, camX), null, 1) + '\n');
  console.log(`water-wavelets: wrote ${SCENARIOS.length * 2} scenes into ${path.relative(ROOT, DIR)}`);
  process.exit(0);
}

const backend = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : 'webgl2';
if (!process.argv.includes('--no-build')) runTool('node', ['tools/render-host/build.mjs'], { cwd: ROOT, encoding: 'utf8' });
const work = mkdtempSync(path.join(tmpdir(), 'water-wavelets-'));
let failed = false;
const rms = (v) => { const m = v.reduce((s, x) => s + x, 0) / v.length; return Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / v.length); };
try {
  for (const sc of SCENARIOS) {
    const drawnAt = {}, sampledAt = {};
    for (const camX of sc.cameras) {
      const drawn = [], sampled = [];
      for (const steps of STEPS) {
        const columns = [];
        for (let c = 10; c < W; c += 20) columns.push(c);
        const worldX = (c) => camX + ((c + 0.5) / W * 2 - 1) * HALF * (W / H);
        const out = path.join(work, `${sc.name}${camX}-${steps}.png`);
        const r = runElectron(['tools/render-host/run.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 300000, env: {
          ESTELLA_VERIFY_HOST: 'engine', ESTELLA_VERIFY_TIMEOUT_MS: '280000', ESTELLA_VERIFY_BACKEND: backend,
          ESTELLA_VERIFY_SCENE: `/scenes/water-wavelets/${sc.name}${camX}.esscene`, ESTELLA_VERIFY_W: String(W), ESTELLA_VERIFY_H: String(H),
          ESTELLA_VERIFY_STEPS: String(steps), ESTELLA_VERIFY_WARM: '1', ESTELLA_VERIFY_OUT: out,
          ESTELLA_VERIFY_WATER_WAVELETS: '1',
          ESTELLA_VERIFY_WATER_PROBE: JSON.stringify(columns.map((c) => [worldX(c), sc.z0])) } });
        const text = `${r.stdout}${r.stderr}`;
        const probe = text.match(/\[verify:water\] (.*)/);
        if (!probe) throw new Error(`${sc.name}${camX} did not render:\n${text.slice(-2000)}`);
        const water = JSON.parse(probe[1]);
        if (!water.wavelets) throw new Error(`${sc.name}${camX}: Waters.sample had not read the zone's settled grid back by step ${steps}`);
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
      drawnAt[camX] = drawn;
      sampledAt[camX] = sampled;
      console.log(`  ${sc.name}, camera x ${camX}: drawn RMS ${rms(drawn).toFixed(2)}, Waters.sample ${rms(sampled).toFixed(2)} (${drawn.length} columns)`);
    }
    const [behind, beside] = sc.cameras;
    const openRms = Math.max(rms(drawnAt[beside]), 1e-6);
    const shadow = rms(drawnAt[behind]) / openRms;
    const sampledShadow = rms(sampledAt[behind]) / Math.max(rms(sampledAt[beside]), 1e-6);
    const open = rms(drawnAt[beside]) / Math.max(rms(sampledAt[beside]), 1e-6);
    // How far apart the drawn surface and Waters.sample stand behind it, column by column, as a share of the open water's swell.
    const gap = Math.sqrt(drawnAt[behind].reduce((t, d, i) => t + (d - sampledAt[behind][i]) ** 2, 0) / Math.max(drawnAt[behind].length, 1)) / openRms;
    const bad = !(shadow < SHADOW_MOST) || !(sampledShadow < SHADOW_MOST) || !(gap < AGREE) || !(Math.abs(open - 1) < OPEN_TOL);
    failed ||= bad;
    console.log(`${bad ? '✗' : '✓'} water-wavelets ${sc.name} (${backend}): ${sc.z0 / 100} m behind the breakwater the surface moves ${(100 * shadow).toFixed(0)}%`
      + ` as much as beside it and Waters.sample ${(100 * sampledShadow).toFixed(0)}% (each at most ${100 * SHADOW_MOST}%), the two ${(100 * gap).toFixed(0)}% apart`
      + ` (at most ${100 * AGREE}%); beside it drawn over sampled ${(100 * open).toFixed(0)}% (within ${100 * OPEN_TOL}% of all)`);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(failed ? 1 : 0);
