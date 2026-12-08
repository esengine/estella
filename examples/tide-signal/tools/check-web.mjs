// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { readPNG } from '../../../tools/lib/png.mjs';
import { serveDir } from '../../../tools/lib/staticServer.mjs';

const { values, positionals: [directoryArg, screenshot] } = parseArgs({
    allowPositionals: true,
    options: { 'stress-only': { type: 'boolean' } },
});
assert(directoryArg, 'Pass the exported Tide Signal Web directory.');
const directory = path.resolve(directoryArg);
const server = await serveDir(directory);
let browser;
let stress;
const stop = host => host && new Promise(resolve => host.close(resolve));

try {
    browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
    const errors = [];
    const open = async (host, options = {}) => {
        const page = await browser.newPage({ viewport: { width: 960, height: 540 }, ...options });
        if (options.hasTouch) {
            await page.addInitScript(() => {
                window.tideSignalPlayed = [];
                const original = AudioBufferSourceNode.prototype.start;
                AudioBufferSourceNode.prototype.start = function (...args) {
                    original.apply(this, args);
                    if (this.buffer && this.context.state === 'running') {
                        window.tideSignalPlayed.push(this.buffer.duration);
                    }
                };
            });
        }
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
        });
        await page.goto(`http://127.0.0.1:${host.address().port}/?headless`);
        await page.locator('#es-splash').waitFor({ state: 'detached' });
        return page;
    };
    const facts = page => page.evaluate(() => window.__estellaCooked.facts());
    const pause = page => page.evaluate(() => window.__estellaCooked.setPaused(true));
    // The browser receives the same DOM keys as live play, in the same task
    // as the first simulation step so a paused render cannot consume an edge.
    const step = (page, frames, keys = [], dt = 1 / 60, tap = null) =>
        page.evaluate(async ({ frames, keys, dt, tap }) => {
            const canvas = document.querySelector('#canvas');
            const send = (type, code) => canvas.dispatchEvent(
                new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }));
            for (const key of keys) send('keydown', key);
            if (tap) {
                send('keydown', tap);
                await window.__estellaCooked.step(2, dt);
                send('keyup', tap);
                frames -= 2;
            }
            await window.__estellaCooked.step(frames, dt);
            for (const key of keys) send('keyup', key);
            return window.__estellaCooked.facts();
        }, { frames, keys, dt, tap });
    if (!values['stress-only']) {
        const page = await open(server);
        await pause(page);
        assert.equal((await facts(page)).mode, 'ready');
        let state = await step(page, 2, ['Space']);
        assert.equal(state.mode, 'running');
        const arenaRoute = [[265, -12], [265, 121], [-270, 121], [-270, -145], [265, -145]];
        let waypoint = 0;
        let peak = 0;
        for (let i = 0; i < 380 && state.mode === 'running'; i++) {
            const [x, y] = arenaRoute[waypoint];
            const keys = [];
            if (Math.abs(x - state.x) > 22) keys.push(x > state.x ? 'ArrowRight' : 'ArrowLeft');
            if (Math.abs(y - state.y) > 22) keys.push(y > state.y ? 'ArrowUp' : 'ArrowDown');
            if (keys.length === 0) waypoint = waypoint === arenaRoute.length - 1 ? 1 : waypoint + 1;
            const dash = keys.length && state.dashCooldown === 0 && state.elapsed > 1 ? 'Space' : null;
            state = await step(page, 4, keys, 1 / 15, dash);
            if (peak < 100 && state.enemies >= 100 && screenshot) {
                await page.screenshot({ path: path.resolve(screenshot) });
            }
            peak = Math.max(peak, state.enemies);
        }
        assert.equal(state.mode, 'won', JSON.stringify(state));
        assert(state.kills >= 100 && state.level >= 4 && state.absorbed >= 10, JSON.stringify(state));
        assert(state.particles > 500, 'native emitters produced combat particles');
        assert(state.skaterDashes > 0, 'skaters completed their telegraphed dashes');
        assert(peak >= 100, `peak horde: ${peak}`);
        const record = () => page.evaluate(() => localStorage.getItem('esengine:tide-signal.survival'));
        assert.equal(await record(), '75');
        const reset = await step(page, 3, [], 1 / 60, 'KeyR');
        assert.equal(reset.mode, 'ready');
        assert.equal(reset.weapon, 'spread', 'retry restores the starting weapon');
        const focus = await step(page, 3, [], 1 / 60, 'KeyQ');
        assert.equal(focus.weapon, 'focus');
        assert.equal(reset.enemies + reset.cells + reset.bolts, 0, 'retry removes spawned entities');
        await page.reload();
        await page.locator('#es-splash').waitFor({ state: 'detached' });
        assert.equal(await record(), '75');
        await pause(page);
        await step(page, 2, ['Space']);
        const travelled = await step(page, 120, ['ArrowRight'], 1 / 20);
        assert(travelled.x > 1000 && travelled.cameraX > 850, JSON.stringify(travelled));
        assert.equal(travelled.sector, 'EAST SWITCHYARD');
        const frame = readPNG(await page.screenshot());
        const hud = frame.px(50, 38);
        assert(frame.px(951, 270).some(channel => channel > 12), 'the camera stays inside the painted shoreline');
        assert(hud[0] > 180 && hud[1] > 100, 'the first hull segment stays pinned to the screen');
        if (screenshot) {
            const image = path.parse(screenshot);
            await page.screenshot({ path: path.join(image.dir, image.name + '-east.png') });
        }
        console.log(JSON.stringify({ result: 'travel', x: travelled.x, cameraX: travelled.cameraX, sector: travelled.sector }));
        console.log(JSON.stringify({ result: 'win', seconds: 75, peakEnemies: peak, kills: state.kills, level: state.level, skaterDashes: state.skaterDashes, particles: state.particles }));
    }

    stress = await serveDir(directory, { shape: ({ rel, bytes }) => {
        if (rel !== 'assets/scenes/station.esscene') return null;
        const scene = JSON.parse(bytes);
        const wave = scene.entities.flatMap(entity => entity.components).find(c => c.type === 'StationWaves');
        Object.assign(wave.data, { batch: 400, interval: 30, cap: 400 });
        return { bytes: Buffer.from(JSON.stringify(scene)) };
    } });
    const crowded = await open(stress);
    await pause(crowded);
    await step(crowded, 2, ['Space']);
    assert.equal((await step(crowded, 15)).enemies, 400);
    const stressResult = await crowded.evaluate(async () => {
        const run = window.__estellaCooked;
        run.costs();
        const samples = [];
        const components = new Map();
        for (let i = 0; i < 120; i++) {
            await run.step(1);
            const systems = run.costs().systems;
            for (const { name, ms } of systems) {
                if (!components.has(name)) components.set(name, []);
                components.get(name).push(ms);
            }
            samples.push({
                total: systems.reduce((sum, system) => sum + system.ms, 0),
                game: systems.filter(system => system.name.startsWith('TideSignal'))
                    .reduce((sum, system) => sum + system.ms, 0),
            });
        }
        const p95 = list => list.sort((a, b) => a - b)[Math.ceil(list.length * 0.95) - 1];
        return {
            frames: samples.length,
            enemies: run.facts().enemies,
            p95SystemMs: p95(samples.map(sample => sample.total)),
            p95GameSystemMs: p95(samples.map(sample => sample.game)),
            topSystems: [...components].map(([name, ms]) => [name, p95(ms)])
                .sort((a, b) => b[1] - a[1]).slice(0, 5),
        };
    });
    assert(stressResult.enemies >= 380 && stressResult.p95SystemMs > 0, JSON.stringify(stressResult));
    console.log(JSON.stringify({ result: 'stress', initialEnemies: 400, ...stressResult }));

    if (!values['stress-only']) {
        const narrow = await open(server, { viewport: { width: 700, height: 540 }, hasTouch: true });
        await narrow.touchscreen.tap(613, 407);
        await narrow.waitForFunction(() => window.__estellaCooked.facts().mode === 'running');
        const touch = await narrow.context().newCDPSession(narrow);
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 75, y: 385 }] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 102, y: 385 }] });
        await narrow.waitForFunction(() => window.__estellaCooked.facts().x > 20);
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await touch.detach();
        await narrow.touchscreen.tap(172, 408);
        await narrow.waitForFunction(() => window.__estellaCooked.facts().weapon === 'focus');
        await narrow.waitForFunction(() => window.__estellaCooked.facts().focusHits > 0);
        await narrow.waitForFunction(() => window.tideSignalPlayed.some(seconds => Math.abs(seconds - 0.12) < 0.001));
        console.log('Tide Signal Web: touchscreen weapon swap, focus hit and decoded focus cue started.');

    }
    assert.deepEqual(errors, [], 'the Web package runs without page errors');
    console.log(values['stress-only'] ? 'Tide Signal Web: 400-enemy stress passed.'
        : 'Tide Signal Web: victory, combat feedback, scrolling, HUD, record, 400-enemy stress and narrow touch passed.');
} finally {
    await browser?.close();
    await Promise.all([stop(stress), stop(server)]);
}
