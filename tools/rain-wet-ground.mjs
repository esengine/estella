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
 * And a grey wall seen face-on in the rain: it is wet (a wall is not sheltered by its own top), and water runs down it in rivulets,
 * dark threads that take a share of it and change across the wall more than down it; with Rivulets at 0 there are none.
 * And a gentle slope (6 degrees) running down onto flat floor: 30 s of rain with Runoff Speed 0, then 30 s more at 0.5 m/s. Once the
 * water runs, the floor below the slope gathers the slope's water: its pools spread. Then 30 s at 2 m/s: running faster, less of it
 * stands on the slope.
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

/** A wall 4 m square facing the camera (+z), half a metre of it across the frame, in rain. */
function wallScene() {
  let id = 0;
  const ent = (name, components) => ({ id: id++, name, parent: null, children: [], visible: true, components });
  return { version: 4, name: 'rain-wet-wall', entities: [
    ent('Camera', [{ type: 'Transform', data: { position: { x: 0, y: 150, z: 400 } } },
      { type: 'Camera', data: { projectionType: 1, orthoSize: 25, nearPlane: 1, farPlane: 2000, isActive: true, priority: 0 } }]),
    ent('Wall', [{ type: 'Transform', data: { position: { x: 0, y: 200, z: 0 }, scale: { x: 4, y: 4, z: 0.2 } } },
      { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: { r: FLOOR, g: FLOOR, b: FLOOR, a: 1 }, lit: false, opaque: true, enabled: true } }]),
    ent('Look', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 } } },
      { type: 'PostProcessVolume', data: { isGlobal: true, priority: 0, weight: 1, effects: rain(1, 1) } }]),
  ] };
}

/** The slope's rain: pools a fifth of a metre across, filling in 5 s, over a map of 20 m; standing water running at `runoff` m/s. */
const slopeRain = (runoff) => [{ type: 'rain', enabled: true, uniforms: {
  u_intensity: 1, u_wetness: 1, u_puddles: 0.3, u_puddleScale: 60, u_fillTime: 5, u_shelterRange: 1000, u_runoff: runoff,
  u_streakBrightness: 0, u_splashSize: 0, u_ringStrength: 0, u_rivulets: 0,
} }];

/** Seen from above, 2 m across: a slab tilted 6 degrees over x from -100 to 0, rising toward -x, its foot at the flat floor's top. */
function slopeScene() {
  let id = 0;
  const ent = (name, components) => ({ id: id++, name, parent: null, children: [], visible: true, components });
  const tilt = (-6 * Math.PI) / 360;
  const grey = { r: FLOOR, g: FLOOR, b: FLOOR, a: 1 };
  const effects = slopeRain(0);
  return { version: 4, name: 'rain-wet-slope-runoff', entities: [
    ent('Camera', [{ type: 'Transform', data: { position: { x: 0, y: 400, z: 0 }, rotation: { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 } } },
      { type: 'Camera', data: { projectionType: 1, orthoSize: 100, nearPlane: 1, farPlane: 2000, isActive: true, priority: 0 } }]),
    ent('Floor', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 }, scale: { x: 4, y: 0.1, z: 4 } } },
      { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: grey, lit: false, opaque: true, enabled: true } }]),
    ent('Slope', [{ type: 'Transform', data: { position: { x: -50, y: 5.23, z: 0 }, rotation: { x: 0, y: 0, z: Math.sin(tilt), w: Math.cos(tilt) }, scale: { x: 1, y: 0.1, z: 4 } } },
      { type: 'MeshRenderer', data: { mesh: 'builtin:cube', color: grey, lit: false, opaque: true, enabled: true } }]),
    ent('Look', [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 0 } } },
      { type: 'PostProcessVolume', data: { isGlobal: true, priority: 0, weight: 1, effects } }]),
  ] };
}

if (process.argv.includes('--write')) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path.join(DIR, 'ground.esscene'), JSON.stringify(scene(), null, 1) + '\n');
  writeFileSync(path.join(DIR, 'wall.esscene'), JSON.stringify(wallScene(), null, 1) + '\n');
  writeFileSync(path.join(DIR, 'slope.esscene'), JSON.stringify(slopeScene(), null, 1) + '\n');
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

  // The wall: it faces sideways, so it is 0.6 as exposed as the ground, and unlit counts as 0.6 porous.
  const WALL_DAMP = 0.45 * 0.6 * 0.6;
  const wallVolume = (effects) => [{ entity: 2, component: 'PostProcessVolume', key: 'effects', value: effects }];
  const still = rain(1, 1).map((e) => ({ ...e, uniforms: { ...e.uniforms, u_rivulets: 0 } }));
  const wr = runElectron(['tools/render-host/run.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 300000, env: {
    ESTELLA_VERIFY_HOST: 'engine', ESTELLA_VERIFY_TIMEOUT_MS: '280000', ESTELLA_VERIFY_BACKEND: backend, ESTELLA_VERIFY_COLORSPACE: 'linear',
    ESTELLA_VERIFY_SCENE: '/scenes/rain-wet-ground/wall.esscene', ESTELLA_VERIFY_W: String(SIZE), ESTELLA_VERIFY_H: String(SIZE),
    ESTELLA_VERIFY_STEPS: '3', ESTELLA_VERIFY_WARM: '1',
    ESTELLA_VERIFY_SHOTS: JSON.stringify([{ steps: 2, out: path.join(work, 'wall-0.png') }, { writes: wallVolume(still), steps: 2, out: path.join(work, 'wall-1.png') }]) } });
  const wallText = `${wr.stdout}${wr.stderr}`;
  [['raining on a wall', true], ['raining on a wall, Rivulets 0', false]].forEach(([name, running], i) => {
    let img;
    try { img = readPNG(readFileSync(path.join(work, `wall-${i}.png`))); } catch { throw new Error(`rain-wet-ground: wall shot ${i} was not drawn:\n${wallText.slice(-2000)}`); }
    const dark = (x, y) => 1 - decode(img.px(x, y)[1]) / FLOOR;
    let base = 0, nb = 0, threads = 0, n = 0, across = 0, down = 0;
    for (let y = 16; y < SIZE - 16; y++) for (let x = 16; x < SIZE - 16; x++) {
      const d = dark(x, y);
      n++;
      if (d > WALL_DAMP + 0.05) threads++; else { base += d; nb++; }
      across += Math.abs(d - dark(x + 1, y));
      down += Math.abs(d - dark(x, y + 1));
    }
    const wetShare = base / Math.max(nb, 1) / WALL_DAMP, threadShare = threads / n;
    const bad = !(wetShare > 0.85 && wetShare < 1.15)
      || (running ? !(threadShare > 0.03 && threadShare < 0.5 && across > 2 * down) : !(threadShare < 0.005));
    failed ||= bad;
    console.log(`${bad ? '✗' : '✓'} rain-wet-ground (${backend}) ${name}: the wall ${(100 * wetShare).toFixed(0)}% as dark as a wet wall (wanted 85–115%),`
      + ` ${(100 * threadShare).toFixed(1)}% of it in rivulets (wanted ${running ? '3–50%' : 'under 0.5%'})`
      + `${running ? `, ${(across / Math.max(down, 1e-9)).toFixed(1)}× as much change across as down (wanted over 2×)` : ''}`);
  });

  // The slope: what share of each strip a pool covers, a pool being darker than the wet ground round it.
  const sr = runElectron(['tools/render-host/run.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 300000, env: {
    ESTELLA_VERIFY_HOST: 'engine', ESTELLA_VERIFY_TIMEOUT_MS: '280000', ESTELLA_VERIFY_BACKEND: backend, ESTELLA_VERIFY_COLORSPACE: 'linear',
    ESTELLA_VERIFY_SCENE: '/scenes/rain-wet-ground/slope.esscene', ESTELLA_VERIFY_W: String(SIZE), ESTELLA_VERIFY_H: String(SIZE),
    ESTELLA_VERIFY_STEPS: '3', ESTELLA_VERIFY_WARM: '1', ESTELLA_VERIFY_SHOTS: JSON.stringify([
      { steps: 1800, out: path.join(work, 'slope-0.png') },
      { writes: [{ entity: 3, component: 'PostProcessVolume', key: 'effects', value: slopeRain(0.5) }], steps: 1800, out: path.join(work, 'slope-1.png') },
      { writes: [{ entity: 3, component: 'PostProcessVolume', key: 'effects', value: slopeRain(2) }], steps: 1800, out: path.join(work, 'slope-2.png') },
    ]) } });
  const slopeShot = (i) => {
    try { return readPNG(readFileSync(path.join(work, `slope-${i}.png`))); } catch { throw new Error(`rain-wet-ground: the slope was not drawn:\n${`${sr.stdout}${sr.stderr}`.slice(-2000)}`); }
  };
  // Pixels by world x (the camera shows 200 units across): a pool darkens a further 35% of what the wet ground leaves.
  const pooled = (slopeImg, x0, x1) => {
    let n = 0, pool = 0;
    for (let px = Math.round(((x0 / 100 + 1) * SIZE) / 2); px < Math.round(((x1 / 100 + 1) * SIZE) / 2); px++) for (let y = 32; y < SIZE - 32; y++) {
      n++;
      if (1 - decode(slopeImg.px(px, y)[1]) / FLOOR > FULL + 0.1 * (1 - FULL)) pool++;
    }
    return pool / n;
  };
  const [standing, running, fast] = [0, 1, 2].map((i) => { const img = slopeShot(i); return { slope: pooled(img, -90, -30), floor: pooled(img, 10, 90) }; });
  const slopeBad = !(running.floor > standing.floor + 0.2 && fast.slope < running.slope - 0.05);
  failed ||= slopeBad;
  console.log(`${slopeBad ? '✗' : '✓'} rain-wet-ground (${backend}) runoff: pools cover ${(100 * standing.slope).toFixed(0)}% of the slope and`
    + ` ${(100 * standing.floor).toFixed(0)}% of the floor below it with the water standing still, ${(100 * running.slope).toFixed(0)}% and`
    + ` ${(100 * running.floor).toFixed(0)}% once it runs at 0.5 m/s (wanted the floor up by 20 or more), the slope ${(100 * fast.slope).toFixed(0)}%`
    + ` at 2 m/s (wanted 5 under 0.5 m/s's: the faster it runs, the less stands on the slope)`);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(failed ? 1 : 0);
