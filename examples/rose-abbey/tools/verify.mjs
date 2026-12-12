// SPDX-License-Identifier: Apache-2.0
// Exercise the exported Web project in headless Chromium, including the real camera director.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';
import { serveDir } from '../../../tools/lib/staticServer.mjs';

const root = fileURLToPath(new URL('../../../output/rose-abbey/', import.meta.url));
const server = await serveDir(path.join(root,'web'));
const browser = await chromium.launch({headless:true, args:[
    '--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
]});
const errors = [];
const log = [];
try {
    const page = await browser.newPage({viewport:{width:1636,height:1076}, deviceScaleFactor:1});
    page.on('pageerror', e => { console.error(e); errors.push(String(e)); });
    page.on('response', r => { if (!r.ok()) errors.push(`${r.status()} ${r.url()}`); });
    page.on('console', m => {
        if (['error','warning'].includes(m.type())) {
            console.warn(m.text());
            errors.push(m.text());
        }
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless`, {waitUntil:'load',timeout:120000});
    await page.waitForFunction(() => {
        const game = window.__estellaCooked;
        return game?.booted && game.facts().ready && game.pendingShaders() === 0 && !document.getElementById('es-splash');
    },null,{timeout:240000});
    const pause = on => page.evaluate(on => window.__estellaCooked.setPaused(on), on);
    const step = n => page.evaluate(n => window.__estellaCooked.step(n),n);
    const facts = () => page.evaluate(() => window.__estellaCooked.facts());
    const capture = async (shot,name) => {
        const observed = await facts();
        assert.equal(observed.shot,shot);
        log.push({name,...observed});
        await page.screenshot({path:path.join(root,name+'.png'),timeout:60000});
        console.log(name,observed);
    };
    const select = async (key, shot) => {
        await pause(false);
        if (key === 'click') await page.mouse.click(720,440);
        else await page.keyboard.down(key);
        await page.waitForFunction(shot => window.__estellaCooked.facts().shot === shot,shot);
        if (key !== 'click') await page.keyboard.up(key);
        await pause(true);
        await step(76);
    };

    await pause(true);
    const start = await facts();
    assert.equal(start.lamps,10);
    await step(110);
    await capture(1,'gallery');
    assert.notEqual((await facts()).intensity,start.intensity);
    const shadow = await page.evaluate(() => window.__estellaCooked.decisions('Morning sun')?.shadow);
    console.log('Sun shadow',shadow);
    if (!process.argv.includes('--quick')) {
        assert.ok(shadow?.granted > 0);
        const particles = await page.evaluate(() => window.__estellaCooked.particles(['Gilded dust','Embers 1']));
        assert.ok(particles['Gilded dust'] > 0 && particles['Embers 1'] > 0);
        const scene = JSON.parse(await readFile(new URL('../assets/scenes/main.esscene',import.meta.url),'utf8'));
        const checks = JSON.parse(await readFile(new URL('../acceptance/abbey.json',import.meta.url),'utf8'));
        for (const test of checks.expect) {
            const e = scene.entities.find(e => e.name === test.entity);
            assert.ok(e?.components.some(c => c.type === test.component), test.entity);
        }
        await select('2',2);
        await capture(2,'choir');
        await select('ArrowRight',3);
        await capture(3,'transept');
        await select('click',4);
        await capture(4,'vespers');
        await page.setViewportSize({width:1280,height:720});
        await select('Home',1);
        await capture(1,'wide');
        await page.setViewportSize({width:640,height:360});
        await step(8);
        await capture(1,'thumbnail');
        await writeFile(path.join(root,'verification.json'),JSON.stringify({log,shadow,particles,errors},null,2)+'\n');
    }
    assert.deepEqual(errors,[]);
} finally {
    await browser.close();
    server.close();
}
