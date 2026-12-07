import { pathToFileURL } from 'node:url';
import path from 'node:path';
const { chromium } = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../node_modules/playwright/index.mjs')).href);
const { serveHost } = await import(pathToFileURL(path.resolve(import.meta.dirname, '../lib/staticServer.mjs')).href);
const out = process.argv[2];
const web = process.argv[3];
const view = process.argv[4] ?? 'front';
const server = await serveHost(path.resolve(web));
const gpu = process.env.BACKEND === 'webgpu';
const browser = await chromium.launch({ ...(process.env.HEADLESS_GPU === '1' ? { channel: 'chromium' } : {}), headless: (gpu && process.env.HEADLESS_GPU === '1') || (!gpu && process.env.HEADED !== '1'), args: gpu ? (process.env.HEADLESS_GPU === '1' ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] : ['--enable-unsafe-webgpu', '--disable-gpu-sandbox', '--ignore-gpu-blocklist']) : ['--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const logs = [];
try {
  const page = await browser.newPage({ viewport: { width: Number(process.env.W || 1280), height: Number(process.env.H || 720) }, deviceScaleFactor: 1 });
  page.on('response', (r) => { if (r.status() >= 400) logs.push(r.status() + ' ' + r.url()); });
  page.on('pageerror', (e) => logs.push('pageerror ' + String(e)));
  page.on('console', (m) => { if (process.env.DEBUG_LOGS === '1' || m.type() === 'error' || m.type() === 'warning') logs.push(m.type() + ' ' + m.text().slice(0, 700)); });
  const response = await page.goto(`http://127.0.0.1:${server.address().port}/${gpu ? "" : "?headless"}`, { waitUntil: 'load' });
  // An export that failed leaves no page, and the server's "not found" is a white picture a comparison reads as a method fifty times too bright.
  if (!response || !response.ok()) {
    console.log(`error: ${web} served no engine page (status ${response ? response.status() : 'none'}); no picture taken`);
    process.exitCode = 1;
    throw new Error('no engine page');
  }
  // The wait is in time and in frames: an effect that settles over frames (Voxel GI, the dynamic GI's cards) is no further along after 12 s at
  // 8 frames a second than after 2 s at 60, and a picture taken then reads as a darker method (0.4 of Cycles one run, 0.9 the next).
  await page.evaluate(() => { window.__labFrames = 0; const tick = () => { window.__labFrames++; requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  await page.waitForTimeout(Number(process.env.WAIT_MS || 12000));
  await page.waitForFunction((n) => window.__labFrames >= n, Number(process.env.WAIT_FRAMES || 900), { timeout: 120000, polling: 250 }).catch(() => logs.push('warning: fewer frames than WAIT_FRAMES after two minutes'));
  console.log('frames:', await page.evaluate(() => window.__labFrames));
  await page.screenshot({ path: out + `/lab-${view}.png`, timeout: 120000 }).catch((e) => logs.push('screenshot ' + String(e).slice(0, 160)));
  console.log('context:', await page.evaluate(() => { const c = document.querySelector('canvas'); return c ? (c.getContext('webgpu') ? 'webgpu' : c.getContext('webgl2') ? 'webgl2' : 'unknown') : 'no canvas'; }).catch((e) => String(e)));
  const facts = await page.evaluate(() => (window.__estellaCooked ? window.__estellaCooked.facts() : 'no hook')).catch((e) => String(e));
  console.log(JSON.stringify(facts).slice(0, 400));
} finally {
  await browser.close();
  server.close();
}
console.log(logs.slice(0, 60).join('\n'));
