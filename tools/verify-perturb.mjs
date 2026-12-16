// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  verify-perturb.mjs — a frame drawn after a disturbance is the frame drawn before it.
 *
 * Much of what a frame draws is derived and kept: shadow caster lists, reflection captures, probe fields, ground pages,
 * wetness and caustic receivers, histories. Each was laid out from something that can change under it — the render origin
 * a large world rebases, the GPU device a phone takes away — and each kept copy has to notice. Most bugs of this kind were
 * found one feature at a time, after it shipped. This runs the pixel-gate scene list (renderScenes.mjs) with
 * ESTELLA_VERIFY_PERTURB set, in headless Chromium, so every scene that holds still is asked the same question:
 *
 *   origin   draw from a render origin 4096 units away in x/y, then in z, each time returning to the first
 *   device   lose the GPU and get it back
 *
 * and compared with its own frame from before. Frames are advanced with no time passing (dt 0), so a scene that animates
 * holds still for the comparison while every cache still runs its frame; one that changes even so, across as many
 * undisturbed frames as the disturbances take, cannot answer and is reported as such, not passed.
 *
 * First whole run (2026-12-15, webgl2, 972 scenes, 4 at a time, 2 h): 680 held, 110 broke, 47 move on their own, 114
 * could not run (oracle sky/fog scenes that do not finish warming here with or without this check). Of the 110:
 * 2D lights, shadows and radiance GI, tilemaps and y-sort hold on x/y and break on z (35); 3D shadows break on both (20);
 * device loss leaves GPU particles, rain/wetness, probes/SSR and contact shadows different (29). Five that seemed not to
 * come back when the origin did were scenes animating under a one-settle stillness check, not caches.
 *
 * Second run, frames without time (2026-12-15): 728 held, 106 broke, 43 move on their own, 95 could not run. It found
 * GPU particles drawn a step away after a rebase while paused (fixed in 88c17987e). Six break and stay broken once the
 * origin returns: terrain virtual texture x3, baked terrain tiling, particle inputs, the planet sea terminator.
 *
 * Since then (2026-12-15): 2D drawn from an origin moved in z (918e3af3a, 39 scenes) and penumbra taps turned by a hash of
 * the position, which a rebase's rounding reshuffled (shadowSpin by the pixel, 19 scenes). 48 left. An origin move that differs
 * by a few hundred pixels and does not grow with the offset is worth a no-op move (ESTELLA_VERIFY_PERTURB_ORIGIN=0,0,0) and then
 * a hunt for a discrete per-pixel choice (a hash, a cell) before any cache: render-host/run.mjs can say where (PERTURB_WHERE).
 *
 * The run takes two hours, so it is a local and pre-release check, not a push or CI gate.
 *
 * What fails today is written down in perturbBaseline.json. The run fails on a scene that fails where the baseline does
 * not have it, and on a baseline entry that now passes (take it out: the list only shrinks).
 *
 *   node tools/verify-perturb.mjs                         every eligible scene, both disturbances
 *   node tools/verify-perturb.mjs --only water-caustics   by scene id, comma-separated
 *   node tools/verify-perturb.mjs --kinds origin --jobs 6 --no-build
 *   node tools/verify-perturb.mjs --write-baseline        record what fails now as the baseline
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { SCENES, sceneWatchdogMs } from './renderScenes.mjs';
import { runTool } from './lib/runTool.mjs';
import { requireCurrentEngine } from './lib/engineBuild.mjs';
import { toolArgs } from './lib/toolArgs.mjs';
import { ROOT } from './lib/repo.mjs';

const ARGS = toolArgs({ only: '', kinds: 'origin,device', backend: 'webgl2', jobs: '4', 'no-build': false,
  'write-baseline': false, report: '', 'allow-stale-engine': false });
const BASELINE = path.join(ROOT, 'tools', 'perturbBaseline.json');
const KINDS = ARGS.kinds.split(',').map((s) => s.trim()).filter(Boolean);
const JOBS = Math.max(1, Number(ARGS.jobs) || 4);

/**
 * The environment that makes a scene what it is. Anything else in a registry entry is an assertion of its own (pixels,
 * counters) or a disturbance of its own, and is left out: this run asks one question of every scene.
 */
const SETUP = new Set(['SCENE', 'MANIFEST', 'W', 'H', 'STEPS', 'PLAY', 'SET_FIELD', 'COLORSPACE', 'PREFAB', 'SETTLE_MS',
  'SETTLE_STEPS', 'SEED', 'PERSPECTIVE', 'TEXTURES', 'MSAA', 'QUALITY', 'PREPASS', 'WARM', 'UNIFORM', 'STEP_WAIT_MS',
  'RUNTIME', 'OUTPUT_TRANSFORM', 'NO_COMPUTE', 'YSORT', 'RENDER_RESOLUTION', 'PROBES_PER_OBJECT', 'FLATTEN',
  'DEPTH_LAYERS', 'PLACEMENTS', 'ORBIT', 'CAMERA_PASS', 'SCREEN_EFFECT',
  // How many pixels this scene's own frame varies by between runs (an oracle's perturbTolerance): the answer's scale, not a disturbance.
  'LOSS_TOLERANCE']);
/** A scene whose own subject is one of these is about something this run would undo or cannot reach. */
const OWN_SUBJECT = new Set(['DEVICE_LOSS', 'ORIGIN_STEP', 'MOVE', 'MESH_ASSET', 'MESH_MATERIAL', 'MESH_PREVIEW',
  'MESH_RESIDENT', 'GRID', 'STUDIO', 'SHADING', 'PREVIEW', 'CAMERA_PREVIEW', 'SKIN_WEIGHTS', 'LIGHTING_SPLIT',
  'CLUSTER_VIEW', 'SCALE', 'ANIMATOR', 'PICK', 'TRAIL', 'NINE_SLICE', 'FRAME_DEBUG', 'SET_FIELD_FRAME', 'RESIZE',
  'CAMERA_TARGET', 'TEXTURE_WRITES', 'MATERIAL_WRITES']);

function setupOf(scene) {
  const env = {};
  for (const [key, value] of Object.entries(scene.env)) {
    const name = key.replace(/^ESTELLA_VERIFY_/, '');
    if (OWN_SUBJECT.has(name)) return null;
    if (SETUP.has(name)) env[key] = value;
  }
  return env.ESTELLA_VERIFY_SCENE ? env : null;
}

/**
 * One run per scene file as it is lit and played: twins of a scene that differ in what they assert, or in how the frame is
 * cut (prepass, MSAA, size), ask this question of the same derived state twice.
 */
const IDENTITY = ['ESTELLA_VERIFY_SCENE', 'ESTELLA_VERIFY_COLORSPACE', 'ESTELLA_VERIFY_PLAY', 'ESTELLA_VERIFY_QUALITY'];
function eligibleScenes() {
  const only = ARGS.only ? new Set(ARGS.only.split(',').map((s) => s.trim())) : null;
  if (only) {
    const bogus = [...only].filter((id) => !SCENES.some((s) => s.id === id));
    if (bogus.length) { console.error(`verify-perturb: no such scene(s): ${bogus.join(', ')}`); process.exit(2); }
  }
  const seen = new Set();
  const out = [];
  for (const scene of SCENES) {
    if (only && !only.has(scene.id)) continue;
    if ((scene.host ?? 'engine') !== 'engine') continue;
    const env = setupOf(scene);
    if (!env) continue;
    const key = JSON.stringify(IDENTITY.map((k) => env[k] ?? ''));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: scene.id, env, watchdogMs: scene.watchdogMs ?? 0 });
  }
  return out;
}

function runScene(scene) {
  const watchdog = Math.max(scene.watchdogMs, sceneWatchdogMs(ARGS.backend, 'engine')) + 60_000;
  return new Promise((resolve) => {
    const at = Date.now();
    const child = spawn(process.execPath, ['tools/render-host/run.mjs'], {
      cwd: ROOT,
      env: {
        ...process.env, ...scene.env,
        ESTELLA_VERIFY_HOST: 'engine',
        ESTELLA_VERIFY_BACKEND: ARGS.backend,
        ESTELLA_VERIFY_PERTURB: KINDS.join(','),
        ESTELLA_VERIFY_TIMEOUT_MS: String(watchdog),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const kill = setTimeout(() => child.kill(), watchdog + 30_000);
    child.on('close', () => {
      clearTimeout(kill);
      const drive = /^DRIVE_RESULT (\{.*\})$/m.exec(out);
      let result = null;
      try { result = drive ? JSON.parse(drive[1]) : null; } catch { result = null; }
      const p = result?.perturb;
      let verdict;
      if (!p) verdict = { state: 'error', why: (result?.error ?? out.split('\n').filter(Boolean).slice(-3).join(' | ')).slice(0, 300) };
      else if (p.ok === null) verdict = { state: 'moving', still: p.still };
      else verdict = { state: p.ok ? 'held' : 'broke', failed: p.failed, steps: p.steps };
      resolve({ id: scene.id, scene: scene.env.ESTELLA_VERIFY_SCENE, ms: Date.now() - at, ...verdict });
    });
  });
}

if (!ARGS['no-build']) {
  const built = runTool('node', ['tools/render-host/build.mjs'], { cwd: ROOT, encoding: 'utf8' });
  if (built.status !== 0) {
    console.error(`verify-perturb: render-host build failed\n${(built.stderr || built.stdout || '').slice(-800)}`);
    process.exit(1);
  }
}
requireCurrentEngine(ROOT, path.join(ROOT, 'build', 'render-host', 'wasm'));

const scenes = eligibleScenes();
console.log(`verify-perturb: ${scenes.length} scene(s), ${KINDS.join(' + ')}, ${ARGS.backend}, ${JOBS} at a time`);
const results = [];
const queue = [...scenes];
const startedAt = Date.now();
await Promise.all(Array.from({ length: JOBS }, async () => {
  for (let scene = queue.shift(); scene; scene = queue.shift()) {
    const r = await runScene(scene);
    results.push(r);
    const mark = { held: '✓', broke: '✗', moving: '~', error: '!' }[r.state];
    const detail = r.state === 'broke' ? r.steps.map((s) => `${s.kind}=${s.differing}`).join(' ')
      : r.state === 'moving' ? `moves on its own (${r.still} px)` : r.state === 'error' ? r.why : '';
    console.log(`${mark} ${r.id.padEnd(40)} ${(r.ms / 1000).toFixed(1).padStart(6)}s  ${detail}`);
  }
}));
results.sort((a, b) => a.id.localeCompare(b.id));

const count = (state) => results.filter((r) => r.state === state).length;
console.log(`\nverify-perturb: ${count('held')} held, ${count('broke')} broke, ${count('moving')} move on their own,`
  + ` ${count('error')} could not run, in ${((Date.now() - startedAt) / 60000).toFixed(1)} min`);
const byKind = {};
for (const r of results) for (const k of r.failed ?? []) byKind[k] = (byKind[k] ?? 0) + 1;
if (Object.keys(byKind).length) console.log(`  broke by disturbance: ${Object.entries(byKind).map(([k, n]) => `${k} ${n}`).join(', ')}`);
if (ARGS.report) writeFileSync(path.resolve(ARGS.report), JSON.stringify(results, null, 2));

const broke = Object.fromEntries(results.filter((r) => r.state === 'broke').map((r) => [r.id, r.failed]));
if (ARGS['write-baseline']) {
  if (ARGS.only || ARGS.kinds !== 'origin,device') {
    console.error('verify-perturb: --write-baseline records a whole run (no --only, both kinds)');
    process.exit(2);
  }
  writeFileSync(BASELINE, `${JSON.stringify({ backend: ARGS.backend, broke }, null, 2)}\n`);
  console.log(`verify-perturb: wrote ${Object.keys(broke).length} known failure(s) to ${path.relative(ROOT, BASELINE)}`);
  process.exit(0);
}

const known = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')).broke ?? {} : {};
const problems = [];
for (const r of results) {
  const was = new Set(known[r.id] ?? []);
  for (const kind of r.failed ?? []) if (!was.has(kind)) problems.push(`${r.id}: ${kind} no longer gives the same frame back`);
  if (r.state === 'held') for (const kind of was) if (KINDS.includes(kind.split('-')[0])) problems.push(`${r.id}: ${kind} holds now — take it out of perturbBaseline.json`);
}
for (const p of problems) console.log(`  ✗ ${p}`);
process.exit(problems.length ? 1 : 0);
