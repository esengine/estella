// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Capture the exported game without opening the editor. Run from the repository root.
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { serveHost } from '../../../tools/lib/staticServer.mjs';

const { PNG } = createRequire(new URL('../../../pipeline/package.json', import.meta.url))('pngjs');
const [dir = 'output/coast', out = 'output/coast-shots', backend = 'webgl2', mode = 'full'] = process.argv.slice(2);
const quick = mode === 'quick';
assert.ok(['webgpu', 'webgl2'].includes(backend));
const reference = mode === 'reference';
assert.ok(['full', 'quick', 'bench', 'reference'].includes(mode));
const viewport = quick ? { width: 960, height: 600 } : { width: 1440, height: 900 };
// First transition from blue/neutral water into warm sand along the
// unobstructed right-hand shore. Wet sand counts too. Waiting for dry,
// deeply coloured grains measures the stationary wet stain instead.
// Require six pixels of continuous sand to reject gaps in the foam.
function swashFront({ width, height, data }) {
  const edge = [];
  for (let x = Math.round(width * .6); x < width * .94; x += 6) {
    let run = 0;
    for (let y = Math.round(height * .58); y < height; y++) {
      const i = 4 * (x + y * width);
      run = data[i] > data[i + 2] ? run + 1 : 0;
      if (run >= 6) { edge.push(y - 5); break; }
    }
  }
  if (edge.length < width * .04) throw Error('No exposed sand in the strand view');
  return edge.sort((a, b) => a - b)[Math.floor(edge.length * .5)];
}

const server = await serveHost(path.resolve(dir));
const errors = [];
let browser;
try {
  browser = await chromium.launch({ channel: 'chromium', headless: true, args: [
    ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : []), '--enable-webgl',
    '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-unsafe-webgpu'] });
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  // Pausing simulation alone can still draw the UI on every animation
  // frame. Count submissions while the driver waits at a frame boundary.
  if (reference) await page.addInitScript(() => {
    window.coastSubmits = 0;
    const count = (prototype, name) => {
      const original = prototype[name];
      prototype[name] = function(...args) {
        window.coastSubmits++;
        return original.apply(this, args);
      };
    };
    if (window.GPUQueue) count(GPUQueue.prototype, 'submit');
    count(WebGL2RenderingContext.prototype, 'clear');
  });
  if (reference && backend === 'webgl2') {
    // Time the actual asynchronous links, including the time spent in the
    // driver's queue. Never query LINK_STATUS early (that would block).
    await page.addInitScript(() => {
      const proto = WebGL2RenderingContext.prototype, sources = new WeakMap(), links = new WeakMap();
      const { shaderSource, attachShader, linkProgram, getProgramParameter } = proto;
      window.coastPrograms = [];
      proto.shaderSource = function(shader, src) {
        const label = ['foamFlux', 'waveletLocalK', 'waterWaveFoam', 'waterZoneSurf', 'waveletHeading',
          'u_leafSurface', 'u_tipColor', 'u_ssgiRays', 'u_contactShadowSteps', 'u_modelDetailPhaseS',
          'u_heightBlends0'].find(word => src.includes(word));
        const defines = label === 'waterWaveFoam' ? src.match(/^#define (?:ES_|WATER_|MESH|USE_)\w*.*$/gm) : undefined;
        sources.set(shader, { label, bytes: src.length, defines });
        return shaderSource.call(this, shader, src);
      };
      proto.attachShader = function(program, shader) {
        const info = links.get(program) ?? { stages: [] };
        info.stages.push(sources.get(shader));
        links.set(program, info);
        return attachShader.call(this, program, shader);
      };
      proto.linkProgram = function(program) {
        const info = links.get(program);
        if (info) info.start = performance.now();
        return linkProgram.call(this, program);
      };
      proto.getProgramParameter = function(program, name) {
        const done = getProgramParameter.call(this, program, name);
        if (done && (name === 0x91b1 || name === this.LINK_STATUS)) {
          const info = links.get(program);
          if (info && info.start !== undefined) {
            window.coastPrograms.push({ ...info, ready: performance.now() });
            links.delete(program);
          }
        }
        return done;
      };
    });
  }
  if (backend === 'webgpu') {
    // Keep the queue that actually renders the game, for a fence between timing batches.
    await page.addInitScript(() => {
      if (!window.GPUAdapter) return;
      const original = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await original.apply(this, args);
        window.coastGpu = { queue: device.queue, info: this.info };
        return device;
      };
    });
  }
  await page.route('**/favicon.ico', route => route.fulfill({ status: 204 }));
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text());
    if (['warning', 'error'].includes(m.type()) || m.text().startsWith('Settling')) console.log(m.text().slice(0, 620));
  });
  const started = performance.now();
  await page.goto('http://127.0.0.1:' + server.address().port + '/?headless' + (backend === 'webgpu' ? '&webgpu' : ''));
  await page.waitForFunction(() => window.__estellaCooked?.booted, null, { timeout: 210000 });
  const bootMs = performance.now() - started;
  const facts = await page.evaluate(() => {
    const c = window.__estellaCooked;
    c.setPaused(true, { manualFrames: true });
    const { backend, hdr } = c.renderFacts();
    const canvas = document.querySelector('canvas');
    const gl = backend === 'webgl2' ? canvas.getContext('webgl2') : null;
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const info = window.coastGpu?.info;
    const gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) :
      [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(' ');
    return { backend, hdr, size: [canvas.width, canvas.height], gpu };
  });
  console.log(facts);
  if (backend !== facts.backend) throw Error('Requested backend unavailable');
  assert.deepEqual(facts.size, [viewport.width, viewport.height], 'Unexpected internal render size');
  const report = { ...facts, bootMs, chromium: browser.version(), frames: {}, timings: {} };
  const save = () => writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  const step = n => page.evaluate(n => window.__estellaCooked.step(n, 1 / 60), n);
  async function key(code) {
    // Consume a trusted key edge before the paused host clears its per-frame input.
    await page.evaluate(code => {
      window.coastKeyFrame = new Promise((resolve, reject) => {
        window.addEventListener('keydown', event => {
          if (event.code !== code) return reject(Error('Unexpected key ' + event.code));
          window.__estellaCooked.step(1, 1 / 60).then(resolve, reject);
        }, { once: true });
      });
    }, code);
    await page.keyboard.down(code);
    await page.evaluate(() => window.coastKeyFrame);
    await page.keyboard.up(code);
    await step(2);
  }
  async function settle() {
    await page.evaluate(async () => {
      const c = window.__estellaCooked;
      let ready = 0;
      const start = performance.now();
      let nextLog = start;
      while (performance.now() - start < 150000) {
        await c.step(2, 1 / 60);
        const counters = c.render();
        const waiting = c.pendingShaders() || counters['render.programs.pending'] || c.bakes().length || counters['render.draws.waitingForProgram']
          || counters['render.mesh.previewing'];
        if (!waiting && ++ready >= 6) return;
        if (waiting) ready = 0;
        if (performance.now() >= nextLog) {
          console.log('Settling ' + JSON.stringify({ seconds: (performance.now() - start) / 1000,
            shaders: c.pendingShaders(), programs: counters['render.programs.pending'], bakes: c.bakes(),
            waiting: counters['render.draws.waitingForProgram'], meshes: counters['render.mesh.previewing'],
            triangles: counters['render.triangles'] }));
          nextLog += 2500;
        }
        // Compilers can run for seconds on a cold driver. Poll them without
        // issuing dozens of incomplete full-resolution draws every second.
        await new Promise(resolve => setTimeout(resolve, c.pendingShaders() && !c.bakes().length ? 140 : 35));
      }
      throw Error('Coast did not settle');
    });
  }
  async function timeFrames(label) {
    report.timings[label] = await page.evaluate(async backend => {
      const c = window.__estellaCooked;
      const gl = backend === 'webgl2' && document.querySelector('canvas').getContext('webgl2');
      const pixel = new Uint8Array(4);
      const fence = () => gl ? gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
        : window.coastGpu.queue.onSubmittedWorkDone();
      const framesPerBatch = 6, msPerFrame = [], gpuGraphMs = [];
      c.gpu();
      await fence();
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        await c.step(framesPerBatch, 1 / 60);
        await fence();
        msPerFrame.push((performance.now() - start) / framesPerBatch);
        // Device timestamps can lag by several frames and cover the render graph only.
        const gpu = c.gpu();
        if (gpu.graph > 0) gpuGraphMs.push(gpu.graph);
      }
      return { framesPerBatch, msPerFrame, medianMs: [...msPerFrame].sort((a, b) => a - b)[2], gpuGraphMs,
        lastScopes: c.gpu() };
    }, backend);
    console.log(label, report.timings[label].medianMs, 'ms/frame');
    await save();
  }
  async function shot(name, view = 0) {
    const filename = path.join(out, name + '.png');
    if (backend === 'webgpu') {
      await page.screenshot({ path: filename });
    } else {
      const frame = await page.evaluate(() => {
        const { width, height, rgba } = window.__estellaCooked.capture();
        let bytes = '';
        for (let i = 0; i < rgba.length; i += 32768) bytes += String.fromCharCode(...rgba.subarray(i, i + 32768));
        return { width, height, rgba: btoa(bytes) };
      });
      const { width, height } = frame;
      const rows = Buffer.from(frame.rgba, 'base64'), png = new PNG({ width, height });
      for (let y = 0; y < height; y++) rows.copy(png.data, (height - 1 - y) * width * 4, y * width * 4, (y + 1) * width * 4);
      await writeFile(filename, PNG.sync.write(png));
    }
    const state = await page.evaluate(() => {
      const c = window.__estellaCooked;
      return { ...c.facts(), position: c.probe(['Camera']).at.Camera, triangles: c.render()['render.triangles'] };
    });
    const quality = ['low', 'medium'].includes(name) ? name : 'high';
    assert.equal(state.mode, quality);
    assert.equal(state.wavelets, quality === 'high');
    if (reference) assert.equal(state.waves, 8);
    assert.equal(state.view, view);
    if (name === 'flight') assert.ok(state.flying && state.position.x > 100);
    else {
      const [x, y, z] = [[0, 10000, 12200], [6100, 4400, 5300], [-2800, 320, 4800]][view];
      assert.deepEqual(state.position, { x, y, z });
    }
    const png = PNG.sync.read(await readFile(filename));
    assert.equal(png.width, viewport.width);
    assert.equal(png.height, viewport.height);
    const shades = new Set();
    for (let i = 0; i < png.data.length; i += 148) shades.add(png.data[i]);
    assert.ok(shades.size > 45, 'Blank or incomplete frame ' + name);
    report.frames[name] = state;
    console.log(filename, state.position, state.mode, state.triangles);
    await save();
    return png;
  }
  await step(5);
  await settle();
  report.settledMs = performance.now() - started;
  // Loading a texture can submit a mip generator outside a frame.
  // Probe only once the resource jobs, preview meshes and links are done.
  if (reference) {
    const idleSubmissions = await page.evaluate(async () => {
      const before = window.coastSubmits;
      await new Promise(resolve => setTimeout(resolve, 240));
      return window.coastSubmits - before;
    });
    assert.equal(idleSubmissions, 0, 'The paused host submitted extra work between steps');
    report.idleSubmissions = idleSubmissions;
  }
  if (reference) report.programs = await page.evaluate(() => window.coastPrograms ?? []);
  if (reference && backend === 'webgl2') {
    const water = report.programs.flatMap(p => p.stages).filter(s => s.label === 'waterWaveFoam');
    assert.ok(water.some(s => s.defines?.includes('#define ES_SURFACE_3D 1')), 'Missing the 3D water program');
    assert.ok(water.every(s => s.defines?.includes('#define MESH 1')), 'Compiled an unused batch water program');
  }
  console.log('Cold boot and first settled render (ms)', bootMs, report.settledMs);
  const advance = async count => {
    // Bound the number of outstanding frames even on hosts without GPU timestamps.
    for (let i = 0; i < count; i += 6) {
      await step(Math.min(count - i, 6));
      await page.evaluate(async () => {
        if (window.coastGpu) return window.coastGpu.queue.onSubmittedWorkDone();
        const gl = document.querySelector('canvas').getContext('webgl2');
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      });
      if (process.env.COAST_BATCH_PAUSE_MS) await page.waitForTimeout(Number(process.env.COAST_BATCH_PAUSE_MS));
    }
  };
  if (reference || process.env.COAST_BATCH_PAUSE_MS) await advance(quick ? 60 : 180);
  else await step(quick ? 60 : 180);
  const air = await shot('air');
  if (!quick) {
    // At this point a 400 m wavelet zone may still be settling. Record that separately.
    await timeFrames('highEarly');
    const later = await shot('swell');
    const change = (left, top, right, bottom) => {
      let total = 0, count = 0;
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const i = 4 * (y * air.width + x);
        total += Math.abs(later.data[i] - air.data[i]);
        count++;
      }
      return total / count;
    };
    report.motion = { glints: change(920, 110, 1290, 620), surf: change(550, 540, 750, 730) };
    assert.ok(report.motion.glints > 1 && report.motion.surf > 1, 'Sea is still');
  }
  if (mode === 'full') {
    await key('Space');
    await step(72);
    await shot('flight');
    await key('KeyC');
    await settle();
    await step(48);
    await shot('cliff', 1);
    await key('KeyC');
    await settle();
    await step(54);
    await shot('beach', 2);
    await key('KeyC');
    await settle();
    await step(24);
  } else if (reference) {
    await advance(240);
  } else if (mode === 'bench') {
    await step(240);
  }
  if (!quick) {
    await timeFrames('high');
    await shot('return');
  }
  if (reference) {
    await key('KeyC');
    await settle();
    await advance(24);
    await shot('cliff', 1);
    await key('KeyC');
    await settle();
    await advance(24);
    const front = [swashFront(await shot('beach', 2))];
    // The authored 13.2 m gravity wave takes about 2.9 s. Cover more
    // than a period even when shader startup changes the initial phase.
    for (let i = 1; i <= 9; i++) {
      await advance(24);
      front.push(swashFront(await shot('swash-' + i, 2)));
    }
    report.swash = { stepSeconds: 24 / 60, front };
    await timeFrames('strand');
    const travel = front.slice(1).map((y, i) => y - front[i]);
    assert.ok(Math.max(...front) - Math.min(...front) > 8 && Math.max(...travel) > 1 &&
      Math.min(...travel) < -1, 'Swash must both advance and retreat ' + front);
  }
  if (mode === 'full') {
    await key('Digit2');
    await settle();
    await step(24);
    await shot('medium');
    await timeFrames('medium');
    await key('Digit1');
    await settle();
    await step(24);
    await shot('low');
    await timeFrames('low');
  }
  if (errors.length) throw Error(errors.slice(0, 3).join('\n'));
  await save();
} finally {
  await browser?.close();
  server.close();
}
