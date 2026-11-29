// SPDX-License-Identifier: Apache-2.0
// Serves the same SDK text fixture for a browser or a headless run.
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { ROOT as root } from './lib/repo.mjs';

const headless = process.argv.includes('--headless');
const fixture = '/__text-cache-benchmark';
const { outputFiles: [bundle] } = await build({
  entryPoints: [path.join(root, 'tools/ui-text-cache-benchmark.ts')], bundle: true, write: false, format: 'esm',
});
const server = createServer((req, res) => {
  if (req.url === fixture) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
      '<!doctype html><html lang="zh"><meta charset="utf-8"><title>文字缓存 CPU 对照</title><main id="root"></main><script type="module" src="/__text-fixture.js"></script></html>',
    );
  } else if (req.url === '/__text-fixture.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' }).end(bundle.contents);
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(headless ? 0 : 5196, '127.0.0.1', resolve);
});
const url = `http://127.0.0.1:${server.address().port}${fixture}`;
if (headless) {
  let browser;
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(url);
    await page.locator('#run').click();
    const status = page.locator('#status:is([data-state="passed"], [data-state="failed"])');
    await status.waitFor();
    if (await status.getAttribute('data-state') === 'failed') throw new Error(await status.textContent());
    console.log(await page.locator('#raw').textContent());
  } finally {
    try { await browser?.close(); }
    finally { await new Promise(resolve => server.close(resolve)); }
  }
} else {
  console.log(`Text cache CPU benchmark: ${url}`);
}
