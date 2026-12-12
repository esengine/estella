// SPDX-License-Identifier: Apache-2.0
// Load the single-file export on file://, with no server and no network.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createRequire } from 'node:module';

const { PNG } = createRequire(new URL('../../../pipeline/package.json', import.meta.url))('pngjs');
const root = new URL('../../../output/rose-abbey/', import.meta.url);
const browser = await chromium.launch({headless:true,args:[
    '--use-angle=d3d11','--enable-webgl','--ignore-gpu-blocklist','--enable-unsafe-swiftshader',
]});
try {
    const page = await browser.newPage({offline:true,viewport:{width:1280,height:720}});
    const errors = [];
    page.on('pageerror',e => errors.push(String(e)));
    page.on('console',m => {
        if (m.type() === 'error' || m.type() === 'warning') {
            console.warn(m.text());
            errors.push(m.text());
        }
    });
    page.on('request',req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
    await page.goto(new URL('offline/index.html',root).href,{waitUntil:'load',timeout:120000});
    await page.waitForFunction(() => !document.getElementById('es-splash') && document.querySelector('canvas'),
        null,{timeout:240000});
    const shot = async name => PNG.sync.read(await page.screenshot({
        path:fileURLToPath(new URL(name+'.png',root)),timeout:60000,
    }));
    const a = await shot('offline-gallery');
    await page.keyboard.press('2');
    await page.waitForTimeout(1900); // let the 1.05 s camera blend finish on the normal player clock
    const b = await shot('offline-choir');
    let moved = 0, bright = 0, dark = 0;
    const count = a.width * a.height;
    for (let i=0; i<4*count; i+=4) {
        const red = a.data[i];
        if (Math.abs(red-b.data[i]) > 30) moved++;
        if (red > 215) bright++;
        if (red < 80) dark++;
    }
    console.log({changed:moved/count, bright:bright/count, dark:dark/count, errors});
    assert.deepEqual(errors,[]);
    assert.ok(bright/count>.01 && dark/count>.05, 'Expected lit glass and shaded masonry');
    assert.ok(moved/count>.12, 'Changing views must reframe the scene');
} finally {
    await browser.close();
}
