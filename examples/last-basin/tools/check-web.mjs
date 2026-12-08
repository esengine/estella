// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { serveDir } from '../../../tools/lib/staticServer.mjs';
import { readPNG } from '../../../tools/lib/png.mjs';
import { generateTerrain, terrainDigest, tiledMap } from '../src/terrain.ts';

assert(process.argv[2], 'Pass the exported Last Basin Web directory.');
const seed = 4181;
const terrain = generateTerrain(seed);
const digest = terrainDigest(terrain);
assert.equal(terrainDigest(generateTerrain(seed)), digest);
assert.notEqual(terrainDigest(generateTerrain(seed + 1)), digest);
assert.deepEqual(tiledMap(seed, terrain, 'terrain.png').layers[0].data, Array.from(terrain));
let fixedSeed = true;
const server = await serveDir(path.resolve(process.argv[2]), {
    shape({ rel, bytes }) {
        if (rel !== 'assets/scenes/basin.esscene' || !fixedSeed) return null;
        const scene = JSON.parse(bytes);
        const rules = scene.entities.flatMap(e => e.components).find(c => c.type === 'BasinRules');
        rules.data.seed = seed;
        return { bytes: Buffer.from(JSON.stringify(scene)) };
    },
});
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
try {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/?headless`);
    await page.locator('#es-splash').waitFor({ state: 'detached' });
    await page.waitForFunction(() => window.__estellaCooked?.facts().phase === 'plan');
    const facts = () => page.evaluate(() => window.__estellaCooked.facts());
    const auto = paused => page.evaluate(paused => window.__estellaCooked.setPaused(paused), paused);
    const step = (frames, dt = 1 / 60) => page.evaluate(async ({ frames, dt }) => {
        await window.__estellaCooked.step(frames, dt);
        return window.__estellaCooked.facts();
    }, { frames, dt });
    const touch = async (x, y) => {
        await auto(false);
        await page.mouse.click(x, y);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await auto(true);
    };
    await auto(true);
    const initial = await step(3);
    assert.equal(initial.seed, seed);
    assert.equal(initial.terrainDigest, digest);
    assert.equal(initial.nativeCoreTile, initial.coreTile);
    assert(initial.air < .15);
    if (process.argv[3]) await page.screenshot({ path: path.resolve(process.argv[3]) });
    const frame = readPNG(await page.screenshot());
    assert(frame.px(675, 224).some(c => c > 72), 'native tilemap covers the valley');
    const plot = (dx, dy) => [Math.round(initial.coreScreenX + dx * 24 * 270 / initial.zoom),
        Math.round(540 - initial.coreScreenY + dy * 24 * 270 / initial.zoom)];
    await touch(...plot(-4, 0));
    const sealed = await step(120, .05);
    assert.equal(sealed.placed, 1, JSON.stringify(sealed));
    assert(sealed.air > .65, JSON.stringify(sealed));
    await touch(84, 290);
    assert.equal((await facts()).selected, 'sentry', JSON.stringify(await facts()));
    await touch(...plot(-2, -2));
    await touch(...plot(2, 2));
    await touch(83, 244);
    assert.equal((await facts()).selected, 'turbine', JSON.stringify(await facts()));
    await touch(...plot(3, 1));
    await touch(...plot(-3, -1));
    const armed = await step(10, .05);
    assert.equal(armed.placed, 5, JSON.stringify(armed));
    assert(armed.output >= 24);
    await touch(864, 497);
    let state = await facts();
    let largest = 0;
    let reinforcedAfter = 0;
    for (let batch = 0; batch < 90 && !['won', 'lost'].includes(state.phase); batch++) {
        state = await step(60, .05);
        if (state.phase === 'day' && state.wave > reinforcedAfter) {
            reinforcedAfter = state.wave;
            await touch(83, 244);
            for (const offset of state.wave === 1 ? [[-2, 1]] : [[-1, 1], [1, 1]]) {
                await touch(...plot(...offset));
            }
            await touch(84, 290);
            for (const offset of state.wave === 1 ? [[-3, 0], [0, 2]] : [[1, 2], [-1, -2]]) {
                await touch(...plot(...offset));
            }
            await touch(60, 153);
            assert.equal((await facts()).selected, 'wall');
            for (const offset of [[-4, 0], [-3, -3], [0, -3], [3, -3], [4, 0], [0, 3]]) {
                await touch(...plot(...offset));
            }
        }
        if (state.enemies > largest && process.argv[3]) {
            const file = path.parse(process.argv[3]);
            await page.screenshot({ path: path.join(file.dir, file.name + '-raid.png') });
        }
        largest = Math.max(largest, state.enemies);
    }
    assert.equal(state.phase, 'won', JSON.stringify(state));
    assert.equal(state.wave, 3);
    assert(state.defeats >= 20 && state.crew >= 2 && state.shots > 25, JSON.stringify(state));
    await touch(733, 498);
    const rerolled = await step(6);
    assert.notEqual(rerolled.seed, seed);
    assert.equal(rerolled.terrainDigest, terrainDigest(generateTerrain(rerolled.seed)));
    assert.notEqual(rerolled.terrainDigest, initial.terrainDigest);
    assert.equal(rerolled.phase, 'plan');
    await touch(547, 501);
    assert((await facts()).zoom > initial.zoom);
    for (let i = 0; i < 5; i++) await touch(547, 501);
    if (process.argv[3]) {
        const file = path.parse(process.argv[3]);
        await page.screenshot({ path: path.join(file.dir, file.name + '-world.png') });
    }
    fixedSeed = false;
    const randomStart = async () => {
        await page.reload();
        await page.waitForFunction(() => window.__estellaCooked?.facts().phase === 'plan');
        const start = await facts();
        assert.equal(start.terrainDigest, terrainDigest(generateTerrain(start.seed)));
        return start.seed;
    };
    assert.notEqual(await randomStart(), await randomStart(), 'new runs roll a fresh seed by default');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ result: 'win', wave: state.wave, crew: state.crew, air: state.air, defeats: state.defeats, largest, differentMap: true }));
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
