// SPDX-License-Identifier: Apache-2.0
// Serves a built WASM core and runs the same fixture interactively or headless.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { ROOT as root } from './lib/repo.mjs';

const headless = process.argv.includes('--headless');
const wasmDir = path.resolve(process.env.ESENGINE_WASM_DIR ?? path.join(root, 'desktop/public/wasm'));
const [wasm, glue, { outputFiles }] = await Promise.all([
  readFile(path.join(wasmDir, 'esengine.wasm')),
  readFile(path.join(wasmDir, 'esengine.js')),
  build({ entryPoints: [path.join(root, 'tools/ui-layout-cpu-benchmark.ts')], bundle: true, write: false, format: 'esm' }),
]);
const metadata = { wasmSha256: createHash('sha256').update(wasm).digest('hex'), wasmBytes: wasm.length };
const fixture = '/__layout-cpu-benchmark';
const assets = new Map([
  [fixture, ['text/html; charset=utf-8', '<!doctype html><html lang="zh"><meta charset="utf-8"><title>2D 布局 CPU 对照</title><main id="root"></main><script type="module" src="/__layout-fixture.js"></script></html>']],
  ['/__layout-build.json', ['application/json', JSON.stringify(metadata)]],
  ['/__layout-wasm/esengine.js', ['application/javascript', glue]],
  ['/__layout-wasm/esengine.wasm', ['application/wasm', wasm]],
  ['/__layout-fixture.js', ['application/javascript', outputFiles[0].text]],
]);
const server = createServer((req, res) => {
  const asset = assets.get(new URL(req.url, 'http://127.0.0.1').pathname);
  if (!asset) {
    res.writeHead(404).end();
    return;
  }
  const [type, body] = asset;
  res.writeHead(200, { 'Content-Type': type }).end(body);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(headless ? 0 : 5197, '127.0.0.1', resolve);
});
const query = process.argv.includes('--auto-root') ? '?root=auto' : '';
const url = `http://127.0.0.1:${server.address().port}${fixture}${query}`;
if (headless) {
  let browser;
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(url);
    await page.locator('#run').click();
    const status = page.locator('#status:is([data-state="passed"], [data-state="failed"])');
    await status.waitFor({ timeout: 60_000 });
    if (await status.getAttribute('data-state') === 'failed') throw new Error(await status.textContent());
    console.log(await page.locator('#raw').textContent());
  } finally {
    try { await browser?.close(); }
    finally { await new Promise(resolve => server.close(resolve)); }
  }
} else {
  console.log(`Layout CPU benchmark: ${url}`);
}
