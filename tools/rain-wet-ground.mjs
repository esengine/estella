// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  rain-wet-ground.mjs — the ground the rain wets takes time to get wet and to dry (sdk/src/postprocess/wetGround.ts).
 *
 * A grey floor (unlit, so the frame is the rain effect's darkening alone) seen from straight above, the rain's Wetness at 1 and its
 * Puddles at 0. The scene opens as wet as the weather says. Then, written into the running scene:
 *   - Wetness 0: half a second on the floor is still nearly as dark (it dries over Dry Time, 5 s here), and after 25 s it is dry.
 *   - Wetness 1 with rain falling: a second in, a little of it has darkened, in the drops' spots (many pixels dark, many not), and after
 *     25 s all of it is wet again (Soak Time 10 s).
 * Before both, a crate that stood on the floor the whole time is moved off it: the floor it kept dry is dry, while the rain goes on.
 * Each is measured as the floor's darkening over the darkening of fully wet ground. Without the map the floor follows Wetness the
 * frame it changes, and the crate's, the stopped rain's and the new shower's steps fail.
 *
 *   node tools/rain-wet-ground.mjs --write     writes the scene into fixtures/scenes/rain-wet-ground/
 *   node tools/rain-wet-ground.mjs [--backend webgpu] [--no-build]
 */
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ROOT } from './lib/repo.mjs';
import { runElectron } from './lib/electronRun.mjs';
import { runTool } from './lib/runTool.mjs';
import { readPNG } from './lib/png.mjs';

const DIR = path.join(ROOT, 'fixtures', 'scenes', 'rain-wet-ground');
const SIZE = 256, FLOOR = 0.8;
/** The pixels inside where the crate stood (the camera shows 200 units across, centred on the origin). */
const CRATE = [24, 24, 104, 104];
/** The pixels of floor the crate never stood on, which the other steps read. */
const FLOOR_AREA = [144, 32, 232, 224];
/** The rain effect's defaults this depends on: Wet Darkening 0.45, an unlit surface 0.6 porous, a water film's 2% face-on. */
const FULL = 1 - (1 - 0.45 * 0.6) * (1 - 0.02);
const rain = (wetness, intensity) => [{ type: 'rain', enabled: true, uniforms: {
  u_intensity: intensity, u_wetness: wetness, u_puddles: 0, u_dryTime: 5, u_soakTime: 10, u_streakBrightness: 0, u_splashSize: 0, u_ringStrength: 0,
} }];

function scene() {
  let id = 0;
  const ent = (name, components) => ({ id: id++, name, parent: null, children: [], visible: true, components });
  return { version: 4, name: 'rain-wet-ground', entities: [
    ent('Camera', [{ type: 'Transform', data: { position: { x: 0, y: 400, z: 0 }, rotation: { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 } } },
      { type: 'Camera', data: { projectionType: 1, orthoSize: 100, nearPlane: 1, farPlane: 2000, isActive: true, priority: 0 } }]),
    ent('Floor', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 }, scale: { x: 4, y: 0.1, z: 4 } } },
      { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: { r: FLOOR, g: FLOOR, b: FLOOR, a: 1 }, lit: false, opaque: true, enabled: true } }]),
    // A crate over the floor's (-50, -50), 100 units square (four of the map's cells and more), its top 45 units over the floor.
    ent('Crate', [{ type: 'Transform', data: { position: { x: -50, y: 30, z: -50 }, scale: { x: 1, y: 0.5, z: 1 } } },
      { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: { r: FLOOR, g: FLOOR, b: FLOOR, a: 1 }, lit: false, opaque: true, enabled: true } }]),
    ent('Look', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 } } },
      { type: 'PostProcessVolume', data: { isGlobal: true, priority: 0, weight: 1, effects: rain(1, 0) } }]),
  ] };
}

if (process.argv.includes('--write')) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path.join(DIR, 'ground.esscene'), JSON.stringify(scene(), null, 1) + '\n');
  console.log(`rain-wet-ground: wrote the scene into ${path.relative(ROOT, DIR)}`);
  process.exit(0);
}

const backend = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : 'webgl2';
if (!process.argv.includes('--no-build')) runTool('node', ['tools/render-host/build.mjs'], { cwd: ROOT, encoding: 'utf8' });
const decode = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const work = mkdtempSync(path.join(tmpdir(), 'rain-wet-ground-'));
const volume = (effects) => [{ entity: 3, component: 'PostProcessVolume', key: 'effects', value: effects }];
// [what is written, frames stepped, the share of full darkening wanted (low, high), the least share of pixels in spots (or 0)]
const SHOTS = [
  { name: 'opens wet', writes: [], steps: 2, want: [0.95, 1.05] },
  { name: 'where a crate stood, just moved off', writes: [{ entity: 2, component: 'Transform', key: 'position', value: { x: 5000, y: 30, z: 5000 } }],
    steps: 3, want: [0, 0.1], region: CRATE },
  { name: 'half a second after the rain stops', writes: volume(rain(0, 0)), steps: 30, want: [0.75, 1.0] },
  { name: '25 s after the rain stops', writes: [], steps: 1500, want: [0, 0.05] },
  { name: 'a second into a new shower', writes: volume(rain(1, 1)), steps: 60, want: [0.02, 0.6], spots: 0.05 },
  { name: '25 s into it', writes: [], steps: 1500, want: [0.95, 1.05] },
];
let failed = false;
try {
  const r = runElectron(['tools/render-host/run.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 300000, env: {
    ESTELLA_VERIFY_HOST: 'engine', ESTELLA_VERIFY_TIMEOUT_MS: '280000', ESTELLA_VERIFY_BACKEND: backend, ESTELLA_VERIFY_COLORSPACE: 'linear',
    ESTELLA_VERIFY_SCENE: '/scenes/rain-wet-ground/ground.esscene', ESTELLA_VERIFY_W: String(SIZE), ESTELLA_VERIFY_H: String(SIZE),
    ESTELLA_VERIFY_STEPS: '3', ESTELLA_VERIFY_WARM: '1',
    ESTELLA_VERIFY_SHOTS: JSON.stringify(SHOTS.map((s, i) => ({ writes: s.writes, steps: s.steps, out: path.join(work, `${i}.png`) }))) } });
  const text = `${r.stdout}${r.stderr}`;
  SHOTS.forEach((shot, i) => {
    let img;
    try { img = readPNG(readFileSync(path.join(work, `${i}.png`))); } catch { throw new Error(`rain-wet-ground: shot ${i} was not drawn:\n${text.slice(-2000)}`); }
    // The floor the crate never stood on, or the shot's own region.
    let sum = 0, n = 0, spotted = 0;
    const [x0, y0, x1, y1] = shot.region ?? FLOOR_AREA;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const dark = 1 - decode(img.px(x, y)[1]) / FLOOR;
      sum += dark; n++;
      if (dark > 0.5 * FULL) spotted++;
    }
    const share = sum / n / FULL, spots = spotted / n;
    const bad = !(share >= shot.want[0] && share <= shot.want[1]) || (shot.spots ? !(spots >= shot.spots && spots <= 1 - shot.spots) : false);
    failed ||= bad;
    console.log(`${bad ? '✗' : '✓'} rain-wet-ground (${backend}) ${shot.name}: ${(100 * share).toFixed(0)}% as dark as wet ground`
      + ` (wanted ${100 * shot.want[0]}–${100 * shot.want[1]}%)${shot.spots ? `, ${(100 * spots).toFixed(0)}% of it in spots (wanted ${100 * shot.spots}–${100 - 100 * shot.spots}%)` : ''}`);
  });
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(failed ? 1 : 0);
