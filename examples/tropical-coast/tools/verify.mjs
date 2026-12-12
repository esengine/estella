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
assert.ok(['full', 'quick', 'bench'].includes(mode));
const viewport = quick ? { width: 960, height: 600 } : { width: 1440, height: 900 };
const server = await serveHost(path.resolve(dir));
const errors = [];
let browser;
try {
  browser = await chromium.launch({ channel: 'chromium', headless: true, args: [
    ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : []), '--enable-webgl',
    '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-unsafe-webgpu'] });
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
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
    if (['warning', 'error'].includes(m.type())) console.log(m.text().slice(0, 420));
  });
  await page.goto('http://127.0.0.1:' + server.address().port + '/?headless' + (backend === 'webgpu' ? '&webgpu' : ''));
  await page.waitForFunction(() => window.__estellaCooked?.booted, null, { timeout: 210000 });
  const facts = await page.evaluate(() => {
    const c = window.__estellaCooked;
    c.setPaused(true);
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
  const report = { ...facts, chromium: browser.version(), frames: {}, timings: {} };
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
      for (let i = 0; i < 600; i++) {
        await c.step(2, 1 / 60);
        const counters = c.render();
        const waiting = c.pendingShaders() || counters['render.programs.pending'] || c.bakes().length || counters['render.draws.waitingForProgram']
          || counters['render.mesh.previewing'];
        if (!waiting && ++ready >= 6) return;
        if (waiting) ready = 0;
        await new Promise(resolve => setTimeout(resolve, 35));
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
      return { framesPerBatch, msPerFrame, medianMs: [...msPerFrame].sort((a, b) => a - b)[2], gpuGraphMs };
    }, backend);
    console.log(label, report.timings[label]);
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
  await step(quick ? 60 : 180);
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
  } else if (mode === 'bench') {
    await step(240);
  }
  if (!quick) {
    await timeFrames('high');
    await shot('return');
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
