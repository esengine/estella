// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { PNG } = createRequire(new URL('../../../pipeline/package.json', import.meta.url))('pngjs');
const [file, out, mode = 'controls'] = process.argv.slice(2);
assert.ok(file && out && ['controls', 'software', 'hardware'].includes(mode));
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chromium', args: mode === 'hardware'
  ? ['--enable-webgl', '--ignore-gpu-blocklist'] : ['--disable-gpu', '--disable-gpu-compositing',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--num-raster-threads=1', '--disable-background-networking'] });
const failed = [], phases = [];
try {
  const page = await browser.newPage({ offline: true, viewport: { width: mode === 'hardware' ? 1476 : 846, height: mode === 'hardware' ? 1080 : 720 } });
  page.on('pageerror', error => { failed.push(error.message); console.error(error.message.slice(0, 250)); });
  page.on('console', m => {
    if (m.type() === 'error') failed.push(m.text());
    if (['error', 'warning'].includes(m.type())) console.log(m.text().slice(0, 250));
    if (m.text().startsWith('phase ')) { phases.push(m.text()); console.log(m.text()); }
  });
  page.on('request', r => { if (/^https?:/.test(r.url())) failed.push(r.url()); });
  await page.addInitScript(() => {
    if (self !== top) return;
    const get = HTMLCanvasElement.prototype.getContext;
    window.contexts = 0;
    HTMLCanvasElement.prototype.getContext = function(...args) { window.contexts++; return get.apply(this, args); };
    addEventListener('DOMContentLoaded', () => {
      const node = document.querySelector('#hint');
      new MutationObserver(() => console.log('phase ' + Math.round(performance.now()) + ' ' + node.textContent))
        .observe(node, { childList: true });
    });
  });
  const start = Date.now();
  await page.goto(pathToFileURL(resolve(file)).href);
  const stopped = async () => {
    await page.locator('#launch').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await page.locator('iframe,canvas').count(), 0);
    assert.equal(await page.evaluate(() => window.contexts), 0);
  };
  await stopped();
  const staticMs = Date.now() - start;
  assert.equal(await page.evaluate(() => Array.from(document.images).filter(img => img.naturalWidth >= 1440).length), 3);
  await page.keyboard.press('c');
  assert.equal(await page.locator('nav button[aria-pressed=true]').textContent(), '沿崖');
  await page.click('#launch');
  await page.click('#cancel');
  await stopped();
  await page.click('#launch');
  await page.evaluate(() => { document.querySelector('#confirm').click(); document.querySelector('#exit').click(); });
  await page.waitForTimeout(200);
  await stopped();
  // Simulate the host announcing a hidden page during unpacking, without
  // bringing a different app to the foreground.
  await page.click('#launch');
  await page.evaluate(() => {
    document.querySelector('#confirm').click();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
  await page.waitForTimeout(200);
  await stopped();
  const result = { mode, staticMs, chromium: browser.version(), phases };
  if (mode !== 'controls') {
    await page.click('#launch');
    const activated = Date.now();
    await page.click('#confirm');
    await page.waitForFunction(() => document.querySelector('iframe')?.style.opacity === '1' ||
      !document.querySelector('#launch').hidden, null, { timeout: 130000 });
    assert.equal(await page.locator('iframe').count(), 1, await page.locator('#hint').textContent());
    result.readyMs = Date.now() - activated;
    const child = page.frames().find(f => f !== page.mainFrame());
    result.device = await child.evaluate(() => {
      const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return { width: canvas.width, height: canvas.height, renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '' };
    });
    if (mode === 'software') assert.match(result.device.renderer, /swiftshader/i);
    if (mode === 'hardware') {
      assert.doesNotMatch(result.device.renderer, /swiftshader|llvmpipe/i);
      assert.deepEqual([result.device.width, result.device.height], [1440, 900]);
    }
    console.log(result.device, result.readyMs);
    const images = [];
    for (const view of ['air', 'cliff', 'beach']) {
      if (view !== 'air') {
        await page.keyboard.down('c');
        await page.waitForTimeout(mode === 'software' ? 1800 : 350);
        await page.keyboard.up('c');
        await page.waitForTimeout(mode === 'software' ? 2800 : 600);
      }
      const frame = PNG.sync.read(await page.locator('#stage').screenshot({ path: join(out, view + '.png'), timeout: 25000 }));
      // Inspect the composited iframe as well as its readiness message.
      // A stalled frame can otherwise pass every keyboard check.
      const samples = [];
      for (let i = 0; i < frame.data.length; i += 4 * 59) samples.push(frame.data[i + 1]);
      assert.ok(new Set(samples).size > 45, 'Incomplete view ' + view);
      for (const previous of images) {
        assert.equal(previous.length, samples.length);
        const diff = samples.reduce((sum, g, i) => sum + Math.abs(g - previous[i]), 0) / samples.length;
        assert.ok(diff > 16, 'Camera did not switch to ' + view);
      }
      images.push(samples);
    }
    await page.keyboard.press('Escape');
    await stopped();
  }
  await writeFile(join(out, 'preview.json'), JSON.stringify({ ...result, failed }, null, 2));
  assert.deepEqual(failed, []);
  console.log('Offline preview passed', mode, staticMs);
} finally {
  await browser.close();
}
