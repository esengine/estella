// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  verify-render.mjs — run the pixel gates a tier pays for.
 *
 * One runner over {@link renderScenes.mjs}, so CI and a developer run the same
 * list by the same names. Reports the whole matrix rather than stopping at the
 * first failure: which scenes broke is the useful answer, not which broke first.
 *
 *   node tools/verify-render.mjs --tier pr
 *   node tools/verify-render.mjs --tier pr --backend webgpu --budget 35 --shard 1/2
 *   node tools/verify-render.mjs --headless --jobs 6 --only a,b,c   six headless scenes at a time
 *   node tools/verify-render.mjs --tier nightly --only spine,video
 *   node tools/verify-render.mjs --tier pr --batch        one Electron for the scenes that pass (render-host/batch.mjs)
 *   node tools/verify-render.mjs --headless --only oracle-shafts-multisample-silhouette --screenshots build/render-shots
 */
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { TIERS, SCENES, scenesAtTier, sceneWatchdogMs } from './renderScenes.mjs';
import { retryOnDeadGpu, deadGpuVerdict, failureLines, gpuFailed, launchNeverHappenedVerdict, resultMeasured } from './lib/deadGpu.mjs';
import { runTool } from './lib/runTool.mjs';
import { requireCurrentEngine } from './lib/engineBuild.mjs';
import { toolArgs } from './lib/toolArgs.mjs';
import { ROOT } from './lib/repo.mjs';
import { shardScenes } from './lib/renderShard.mjs';

const DESKTOP = path.join(ROOT, 'desktop');

const ARGS = toolArgs({ tier: 'pr', host: '', only: '', backend: 'webgl2', budget: '', shard: '', batch: false, headless: false,
  screenshots: '', 'no-build': false, 'no-xvfb': false, 'allow-stale-engine': false, jobs: '' });

const TIER = ARGS.tier;
// Which host's scenes to run. The engine's gates stand on their own, so a
// checkout without the editor submodule runs `--host engine` and is not quietly
// short a hundred checks — it says which list it took.
const HOST_FILTER = ARGS.host || (ARGS.headless ? 'engine' : '');
const ONLY = ARGS.only;
const BACKEND = ARGS.backend;
const BUDGET = ARGS.budget;
// One of n runners' share of the tier (or of the --only list), balanced by what each scene cost (lib/renderShard.mjs): `--shard 2/3`.
const SHARD = ARGS.shard;
// Headless scenes measured this many at a time, each share by a process of its own (`--shard k/jobs`): one Chromium a scene
// left a twenty-core machine running one scene at a time.
const JOBS = Math.max(1, Math.floor(Number(ARGS.jobs) || 1));
if (JOBS > 1 && (!ARGS.headless || SHARD)) {
  console.error('verify-render: --jobs runs headless scenes and makes the shards itself; it does not take --shard');
  process.exit(2);
}
const NO_BUILD = ARGS['no-build'];
if (ARGS['no-xvfb']) process.env.ESTELLA_NO_XVFB = '1';

const only = ONLY ? new Set(ONLY.split(',').map((s) => s.trim())) : null;
if (only) {
  const known = new Set(SCENES.map((s) => s.id));
  const bogus = [...only].filter((id) => !known.has(id));
  if (bogus.length) {
    console.error(`verify-render: no such scene(s): ${bogus.join(', ')}`);
    process.exit(2);
  }
}
if (!TIERS.includes(TIER)) {
  console.error(`verify-render: unknown tier "${TIER}" (have: ${TIERS.join(', ')})`);
  process.exit(2);
}

if (HOST_FILTER && !['engine', 'editor'].includes(HOST_FILTER)) {
  console.error(`verify-render: unknown host "${HOST_FILTER}" (have: engine, editor)`);
  process.exit(2);
}
if (ARGS.headless && (ARGS.batch || HOST_FILTER !== 'engine')) {
  console.error('verify-render: --headless runs engine scenes individually in Chromium.');
  process.exit(2);
}
if (!['webgl2', 'webgpu'].includes(BACKEND)) {
  console.error(`verify-render: unknown backend "${BACKEND}" (have: webgl2, webgpu)`);
  process.exit(2);
}
const shardMatch = /^(\d+)\/(\d+)$/.exec(SHARD);
if (SHARD && !(shardMatch && Number(shardMatch[1]) >= 1 && Number(shardMatch[1]) <= Number(shardMatch[2]))) {
  console.error(`verify-render: --shard takes i/n with 1 <= i <= n, not "${SHARD}"`);
  process.exit(2);
}
if (BUDGET && !(Number(BUDGET) > 0)) {
  console.error(`verify-render: --budget takes minutes, not "${BUDGET}"`);
  process.exit(2);
}
// The launcher reads the display environment on import, after --no-xvfb takes effect.
const { NEEDS_XVFB, runWithElectronDisplay, runElectron, spawnElectron } = ARGS.headless ? {} : await import('./lib/electronRun.mjs');
if (NEEDS_XVFB) {
  const run = runWithElectronDisplay(process.argv.slice(1), { cwd: ROOT, stdio: 'inherit' });
  if (run.error) throw run.error;
  process.exit(run.status ?? 1);
}
// Minutes the whole run may spend before it stops and says what it never
// measured. A tier that outgrows its runner is a report either way; without one
// the report is a killed process, which names no scene at all.
const BUDGET_MS = Number(BUDGET || 0) * 60_000;
// The scene's own watchdog produces a verdict, so this kill is for the launch
// that never reaches it — a whole electron start-up beyond.
const LAUNCH_MARGIN_MS = 30_000;
// A scene runs on the second backend only where it says so: the two backends
// agree on most frames and deliberately differ on a couple of tolerances, and
// guessing that per scene is how the WebGPU list became a third copy.
// A tier run on the second backend takes the scenes that DECLARE it; naming
// scenes explicitly is a decision already made, so `--only` is not filtered —
// that is how a scene earns the declaration in the first place.
// A Linux runner has no GPU, so WebGL2 there is a software rasteriser, and a scene that says `softwareGpu: false` takes its GPU process
// down before it draws, every launch. That says nothing about the scene and spends a budget the other scenes need. Named below, and
// still run wherever there is a GPU, the second backend's Metal runner included.
const softwareGpu = process.platform === 'linux' && Boolean(process.env.CI);
const tierScenes = scenesAtTier(TIER);
const needsGpu = BACKEND === 'webgl2' && softwareGpu ? tierScenes.filter((s) => s.softwareGpu === false) : [];
// The costs were timed on the software rasteriser's WebGL2; the other backend's scenes are shared by count.
const sceneSeconds = BACKEND === 'webgl2' ? JSON.parse(readFileSync(path.join(ROOT, 'tools', 'renderSceneSeconds.json'), 'utf8')) : {};
const shardOf = (list) => (shardMatch ? shardScenes(list, Number(shardMatch[1]), Number(shardMatch[2]), sceneSeconds) : list);
const selected = shardOf(only
  ? SCENES.filter((s) => only.has(s.id))
  : tierScenes.filter((s) => (BACKEND === 'webgpu' ? Boolean(s.webgpu) : !needsGpu.includes(s))));
if (shardMatch) console.log(`shard ${SHARD}: ${selected.length} scene(s)`);
if (!only && needsGpu.length > 0) {
  console.log(`not run on this machine's software rasteriser: ${needsGpu.map((s) => s.id).join(', ')}`);
}
const configured = selected.map((scene) => ({
  ...scene,
  host: scene.host ?? 'engine',
  env: BACKEND === 'webgpu' ? {
    ...scene.env,
    ...(typeof scene.webgpu === 'object' ? scene.webgpu : {}),
    ESTELLA_VERIFY_BACKEND: 'webgpu',
    ESTELLA_VERIFY_WEBGPU_ADAPTER: process.env.ESTELLA_VERIFY_WEBGPU_ADAPTER ?? '',
  } : scene.env,
}));
const scenes = HOST_FILTER ? configured.filter((scene) => scene.host === HOST_FILTER) : configured;
const dropped = selected.length - scenes.length;
if (ARGS.headless && only && dropped) {
  console.error(`verify-render: --headless cannot run editor scenes: ${configured.filter((scene) => scene.host === 'editor').map((scene) => scene.id).join(', ')}`);
  process.exit(2);
}
if (dropped) console.log(`  not on this host: ${dropped} scene(s)`);
const hostsUsed = new Set(scenes.map((scene) => scene.host));
console.log(`render ${only ? `${scenes.length} named scene(s)` : `${TIER}: ${scenes.length} scene(s)`} on ${BACKEND}`
  + ` (host: ${[...hostsUsed].sort().join(' + ')})`);

/**
 * A host with no page serves 404s, the driving surface never appears, and every
 * scene fails with "cannot read properties of undefined". Say which build is
 * missing instead. `git submodule deinit` empties the editor's dist among other
 * ignored output, so this is reachable without anyone deleting anything.
 */
function requirePage(page, host, build) {
  if (existsSync(page)) return;
  console.error(`verify-render: the ${host} host has no page at ${path.relative(ROOT, page)}.`);
  console.error(`  build it:  ${build}`);
  process.exit(2);
}

// Build each host this run needs, then check the wasm it will actually SERVE:
// --no-build leaves a host's output as it stands, and a freshly built public/
// copy it never staged is evidence about a binary no scene below is judging.
if (hostsUsed.has('engine')) {
  if (!NO_BUILD) {
    const built = runTool('node', ['tools/render-host/build.mjs'], { cwd: ROOT, encoding: 'utf8' });
    if (built.status !== 0) {
      console.error(`verify-render: render-host build failed\n${(built.stderr || built.stdout || '').slice(-800)}`);
      process.exit(1);
    }
  }
  requireCurrentEngine(ROOT, path.join(ROOT, 'build', 'render-host', 'wasm'));
  requirePage(path.join(ROOT, 'build', 'render-host', 'index.html'), 'engine',
    'node tools/render-host/build.mjs');
}
if (hostsUsed.has('editor')) {
  if (!existsSync(DESKTOP)) {
    console.error('verify-render: these scenes name the editor host, which is not checked out'
      + ' (desktop/ is an optional submodule).');
    process.exit(2);
  }
  if (!NO_BUILD) {
    const built = runTool('pnpm', ['exec', 'vite', 'build'], { cwd: DESKTOP, encoding: 'utf8' });
    if (built.status !== 0) {
      console.error(`verify-render: vite build failed\n${(built.stderr || built.stdout || '').slice(-800)}`);
      process.exit(1);
    }
  }
  requireCurrentEngine(ROOT, path.join(DESKTOP, NO_BUILD ? 'dist' : 'public', 'wasm'));
  requirePage(path.join(DESKTOP, 'dist', 'headless.html'), 'editor',
    'pnpm --filter @estella/editor exec vite build');
}

if (JOBS > 1) process.exit(await runInShards());

/**
 * --jobs: the hosts are built above, once; each share runs as `--shard k/jobs --no-build` in a process of its own. A share's
 * lines are passed on as they come (each names its scene), and the shares' verdicts are summed into one.
 */
async function runInShards() {
  const { spawn } = await import('node:child_process');
  const own = new Set(['--jobs', '--no-build']);
  const args = [];
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg.startsWith('--jobs=')) continue;
    if (own.has(arg)) { if (arg === '--jobs') i++; continue; }
    args.push(arg);
  }
  const at = Date.now();
  const totals = { passed: 0, measured: 0, failed: [], unmeasured: [] };
  const share = (k) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join('tools', 'verify-render.mjs'), ...args, '--no-build', '--shard', `${k}/${JOBS}`],
      { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    let section = '';
    const line = (text) => {
      const summary = /^render .*?: (\d+)\/(\d+) scene\(s\) drew/.exec(text);
      if (summary) { totals.passed += Number(summary[1]); totals.measured += Number(summary[2]); section = 'failed'; return; }
      if (/budget ran out|never gave/.test(text)) { section = 'unmeasured'; return; }
      if (section === 'failed' && /^  ✗ /.test(text)) { totals.failed.push(text.slice(4)); return; }
      if (section === 'unmeasured' && /^  · /.test(text)) { totals.unmeasured.push(text.slice(4)); return; }
      if (/^(shard |render |  not on this host)/.test(text) || !text.trim()) return;
      console.log(text);
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      tail += chunk;
      const lines = tail.split('\n');
      tail = lines.pop();
      for (const l of lines) line(l.replace(/\r$/, ''));
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('close', (code) => { if (tail) line(tail); resolve(code ?? 1); });
  });
  const codes = await Promise.all(Array.from({ length: JOBS }, (_, i) => share(i + 1)));
  console.log(`\nrender ${only ? 'named scenes' : TIER}: ${totals.passed}/${totals.measured} scene(s) drew what they claim`
    + ` in ${((Date.now() - at) / 1000).toFixed(1)}s, ${JOBS} at a time`);
  for (const id of new Set(totals.failed)) console.log(`  ✗ ${id}`);
  if (totals.unmeasured.length) {
    console.log(`\n${totals.unmeasured.length} scene(s) never ran`);
    for (const id of new Set(totals.unmeasured)) console.log(`  · ${id}`);
  }
  return codes.some((code) => code !== 0) ? 1 : 0;
}

const screenshots = ARGS.screenshots ? path.resolve(ARGS.screenshots) : null;
if (screenshots) mkdirSync(screenshots, { recursive: true });

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/** How long a scene's own watchdog gives it on this backend and machine. */
function watchdogOf(scene) {
  const softwareRaster = softwareGpu || Boolean(process.env.ESTELLA_VERIFY_SOFTWARE_GPU);
  return Math.max(scene.watchdogMs ?? 0, sceneWatchdogMs(BACKEND, scene.host, softwareRaster));
}

/** The environment a scene is run in, over the launcher's own. */
const sceneEnv = (scene) => ({
  ESTELLA_VERIFY_TIMEOUT_MS: String(watchdogOf(scene)),
  ESTELLA_VERIFY_HOST: scene.host,
  ...scene.env,
  ...(screenshots ? { ESTELLA_VERIFY_OUT: path.join(screenshots, `${scene.id}-${BACKEND}.png`) } : {}),
});

/**
 * Passes read from a shared host (`--batch`), by scene. Only a pass is kept: a scene that failed there, ran out its
 * time or was never reached is measured below as every scene was before, alone and with its retries, so the scenes
 * that shared a process with it can cost it time and cannot make it red.
 */
const batchPasses = new Map();

function runScene(scene) {
  const kept = batchPasses.get(scene.id);
  // Once: a retry is a new measurement.
  batchPasses.delete(scene.id);
  if (kept) return judged({ status: 0, stdout: kept.out, stderr: '' }, kept.ms);
  const RUNNER = 'tools/render-host/run.mjs';
  const watchdog = watchdogOf(scene);
  const at = Date.now();
  const opts = {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: watchdog + LAUNCH_MARGIN_MS,
    env: sceneEnv(scene),
  };
  const r = ARGS.headless
    ? runTool(process.execPath, [RUNNER], { ...opts, env: { ...process.env, ...opts.env } })
    : runElectron([RUNNER], opts);
  return judged(r, Date.now() - at);
}

/** What a finished run says: one reading of its output, whichever process produced it. */
function judged(r, ms) {
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  // DRIVE_RESULT is the run's own verdict: printed once the page loaded, the
  // engine booted and the driver finished. Whether it is there answers "did a
  // measurement happen" far better than anything in the log text can.
  const drive = /^DRIVE_RESULT (\{.*\})$/m.exec(out);
  let result = null;
  try {
    result = drive ? JSON.parse(drive[1]) : null;
  } catch {
    result = null; // truncated line — treat as no verdict
  }
  return {
    ok: r.status === 0,
    out,
    ms,
    measured: resultMeasured(result),
    drew: result?.capture?.rendered,
    verdict: r.timedOut
      ? 'the run never reached its own watchdog and was killed'
      : ((r.stdout || '').match(/\[verify:render\][^\n]*/) ?? [''])[0].replace('[verify:render] ', ''),
  };
}

// Published assets a scene draws (tools/corpora.mjs), fetched and imported before
// any scene runs: a download inside a scene's watchdog would be timed as rendering.
const corporaNeeded = [...new Set(scenes.flatMap((s) => s.corpora ?? []))];
if (corporaNeeded.length) {
  const { importedCorpus } = await import('./corpora.mjs');
  for (const id of corporaNeeded) await importedCorpus(id);
}

const failed = [];
const unmeasured = [];
const startedAt = Date.now();
const outOfBudget = () => BUDGET_MS > 0 && Date.now() - startedAt >= BUDGET_MS;

/** End a launched Electron and what it started. On Windows the launch goes through a shell, which is not the tree. */
function endTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

/**
 * Run scenes in one Electron, in order, until it ends. Resolves with how many reported an end and whether one was
 * left in flight: that one is not asked of a shared host again.
 */
function sharedHost(list, dir) {
  const jobs = path.join(dir, `jobs-${Date.now()}-${list.length}.json`);
  writeFileSync(jobs, JSON.stringify(list.map((scene) => ({ id: scene.id, env: sceneEnv(scene) }))));
  return new Promise((resolve) => {
    const child = spawnElectron(['tools/render-host/batch.mjs', jobs], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let ended = 0;
    let current = null;
    let deadline = null;
    let partial = '';
    const line = (text) => {
      const begin = /^BATCH_BEGIN (\S+)$/.exec(text);
      if (begin) {
        const scene = list[ended];
        current = { id: begin[1], out: '', at: Date.now() };
        // The scene's own watchdog gives a verdict; this is for the scene that never reaches it.
        deadline = setTimeout(() => endTree(child), watchdogOf(scene) + LAUNCH_MARGIN_MS);
        return;
      }
      const end = /^BATCH_END (\S+) (\d+)$/.exec(text);
      if (end && current && end[1] === current.id) {
        clearTimeout(deadline);
        if (end[2] === '0') batchPasses.set(current.id, { out: current.out, ms: Date.now() - current.at });
        else {
          console.log(`· ${current.id.padEnd(28)} ${seconds(Date.now() - current.at).padStart(7)}  no pass in the shared host (exit ${end[2]}): measured alone below`);
          // What it said there, kept short: the lone run below is the verdict, and this is what tells the two apart.
          for (const said of failureLines(current.out, 3)) console.log(`    shared host: ${said.slice(0, 300)}`);
        }
        current = null;
        ended++;
        // The tier's budget is the run's, not the lone scenes': a shared host that outlives it is stopped.
        if (outOfBudget()) endTree(child);
        return;
      }
      if (current) current.out += text + '\n';
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (partial + chunk).split(/\r?\n/);
      partial = lines.pop();
      for (const text of lines) line(text);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { if (current) current.out += chunk; });
    const done = () => {
      clearTimeout(deadline);
      if (current) console.log(`· ${current.id.padEnd(28)} ${seconds(Date.now() - current.at).padStart(7)}  the shared host ended under it: measured alone below`);
      resolve({ ended, inFlight: Boolean(current) });
    };
    child.on('error', done);
    child.on('close', done);
  });
}

if (ARGS.batch) {
  // What is settled before the app is ready is the same for every scene of one host: run.mjs sets it when first loaded.
  const SETTLED_AT_LAUNCH = ['ESTELLA_VERIFY_BACKEND', 'ESTELLA_VERIFY_WEBGPU_ADAPTER', 'ESTELLA_VERIFY_SOFTWARE_GPU'];
  // How many scenes one Electron is asked for before another takes over. A launch is then a hundredth of a scene's
  // cost, and whatever a browser process gathers over its scenes is let go: four hundred into one, on one machine,
  // four scenes running failed inside a fifth of a second each and passed alone.
  const HOST_SCENES = 100;
  const groups = new Map();
  for (const scene of scenes) {
    // A scene that takes the device away takes it from whatever shares its GPU service: it runs alone, as before.
    if (Object.keys(scene.env).some((name) => /LOSS/.test(name))) continue;
    const key = SETTLED_AT_LAUNCH.map((name) => scene.env[name] ?? process.env[name] ?? '').join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(scene);
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'estella-render-batch-'));
  let hosts = 0;
  try {
    for (const group of groups.values()) {
      let rest = group;
      // A host that reaches no scene twice running is not going to: the scenes are measured alone.
      for (let barren = 0; rest.length > 0 && barren < 2 && !outOfBudget();) {
        const { ended, inFlight } = await sharedHost(rest.slice(0, HOST_SCENES), dir);
        hosts++;
        barren = ended > 0 ? 0 : barren + 1;
        rest = rest.slice(ended + (inFlight ? 1 : 0));
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
  console.log(`shared host: ${batchPasses.size} of ${scenes.length} scene(s) passed in ${hosts} Electron launch(es)`
    + ` in ${seconds(Date.now() - startedAt)}; the rest are measured alone`);
}
let retried = 0;
// A runner with no GPU for this backend fails every scene the same way, six
// attempts apiece — an hour to say nothing, with the rest blamed on the budget.
// Once this many have died with it down and none has drawn, no scene can change it.
const DEAD_GPU_GIVE_UP = 3;
let deadInARow = 0;
let drewSomething = false;
let noGpu = false;
for (const [index, scene] of scenes.entries()) {
  noGpu = !drewSomething && deadInARow >= DEAD_GPU_GIVE_UP;
  if (outOfBudget() || noGpu) {
    // A pass already read from a shared host was measured inside the budget; only what would still have to run was not.
    for (const rest of scenes.slice(index)) if (!batchPasses.has(rest.id) || noGpu) unmeasured.push(rest.id);
    for (const rest of scenes.slice(index)) {
      if (noGpu || !batchPasses.has(rest.id)) continue;
      const run = runScene(rest);
      console.log(`✓ ${rest.id.padEnd(28)} ${seconds(run.ms).padStart(7)}  ${run.verdict}`);
    }
    break;
  }
  // A scene that TAKES the GPU away on purpose owns its own device-loss result;
  // everything else shares one retry policy with the golden runner, or the same
  // dead runner is a retry in one and a broken engine in the other.
  let run;
  if (scene.env.ESTELLA_VERIFY_DEVICE_LOSS) {
    run = runScene(scene);
  } else {
    let firstFailure = null;
    run = retryOnDeadGpu(
      () => { const r = runScene(scene); return { ...r, output: r.out }; },
      (noVerdict, failedAttempt) => {
        retried++;
        const reason = gpuFailed(failedAttempt.output) ? 'the GPU could not draw'
          : noVerdict ? 'the attempt produced no render verdict' : 'no confirmed draw after an incomplete attempt';
        console.log(`↻ ${scene.id.padEnd(28)} ${reason}; measuring again`);
        firstFailure ??= failureLines(failedAttempt.output, 3);
      },
    );
    if (firstFailure) {
      console.log(`  └ first failed attempt: ${firstFailure.join(' | ').slice(0, 400)}`);
    }
  }
  if (run.ok) drewSomething = true; else failed.push(scene.id);
  deadInARow = run.gpuDied ? deadInARow + 1 : 0;
  const verdict = run.launchFailed ? launchNeverHappenedVerdict('the scene')
    : run.gpuDied ? deadGpuVerdict('the scene')
      : run.verdict;
  console.log(`${run.ok ? '✓' : '✗'} ${scene.id.padEnd(28)} ${seconds(run.ms).padStart(7)}  ${verdict}`);
  if (!run.ok) {
    for (const l of run.out.split('\n').slice(-8)) if (l.trim()) console.log(`    ${l}`);
  }
}

const measured = scenes.length - unmeasured.length;
console.log(`\nrender ${TIER}: ${measured - failed.length}/${measured} scene(s) drew what they claim`
  + ` in ${seconds(Date.now() - startedAt)}`
  + (retried ? `, ${retried} retry attempt(s) after incomplete measurements` : ''));
if (failed.length) for (const id of failed) console.log(`  ✗ ${id}`);
if (unmeasured.length) {
  console.log(noGpu
    ? `\nthe runner never gave ${BACKEND} a GPU: ${measured} scene(s) died with it down and `
      + `${unmeasured.length} were not run — this is a verdict about the RUNNER, not the engine`
    : `\nthe ${BUDGET} minute budget ran out: ${unmeasured.length} scene(s) never ran`);
  for (const id of unmeasured) console.log(`  · ${id}`);
}
if (failed.length || unmeasured.length) process.exit(1);
