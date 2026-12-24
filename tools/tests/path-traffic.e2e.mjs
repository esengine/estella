// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    path-traffic.e2e.mjs
 * @brief   Items the vertex stage places by the clock, against the same items as entities of their own put where they are.
 *
 * Run: node tools/tests/path-traffic.e2e.mjs [--webgl-only]. Pictures and a report go to output/path-traffic.
 */
import { chromium } from 'playwright';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import { serveHost } from '../lib/staticServer.mjs';
import { requireCurrentEngine } from '../lib/engineBuild.mjs';
import { ROOT as root } from '../lib/repo.mjs';

const { PNG } = createRequire(new URL('../../pipeline/package.json', import.meta.url))('pngjs');
const host = path.join(root, 'build/render-host');
const out = path.join(root, 'output/path-traffic');
const SIZE = 384;
const ITEM = 3;

const mul = (a, b) => ({
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z, x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
});
const turned = (q, v) => {
    const p = mul(mul(q, { w: 0, ...v }), { w: q.w, x: -q.x, y: -q.y, z: -q.z });
    return { x: p.x, y: p.y, z: p.z };
};
/** From a to b in the xz plane or up and down it: the turn that has +Z run along. */
const facing = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, yaw = Math.atan2(dx, dz) / 2, pitch = -Math.atan2(dy, Math.hypot(dx, dz)) / 2;
    return mul({ w: Math.cos(yaw), x: 0, y: Math.sin(yaw), z: 0 }, { w: Math.cos(pitch), x: Math.sin(pitch), y: 0, z: 0 });
};

// Straight belts, one of them climbing, each a line so that where an item is can be worked out here without the engine.
const PATHS = [
    { along: [{ x: -260, y: 20, z: 120 }, { x: 240, y: 20, z: 120 }], speed: 90, spacing: 40 },
    { along: [{ x: 230, y: 20, z: 20 }, { x: -260, y: 90, z: -90 }], speed: 60, spacing: 40, stop: 420 },
    { along: [{ x: -120, y: 60, z: 220 }, { x: 60, y: 60, z: -220 }], speed: 0, spacing: 30 },
];
const KIND = { position: { x: 0, y: 14, z: 3 }, rotation: { w: Math.cos(0.3), x: 0, y: Math.sin(0.3), z: 0 }, scale: { x: 0.24, y: 0.16, z: 0.12 } };
const TINT = { r: 1, g: 0.9, b: 0.7 };
const ITEMS = PATHS.flatMap((p, path) => Array.from({ length: 9 }, (_, i) => ({
    path, distance: 400 - i * (path === 1 ? 45 : 44), color: { r: (i % 3) / 2, g: 1, b: path / 2 },
})));

const poses = distances => distances.map((distance, i) => {
    const { along: [a, b] } = PATHS[ITEMS[i].path], length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), t = distance / length;
    const turn = facing(a, b), lies = turned(turn, KIND.position);
    return { position: { x: a.x + (b.x - a.x) * t + lies.x, y: a.y + (b.y - a.y) * t + lies.y, z: a.z + (b.z - a.z) * t + lies.z }, rotation: mul(turn, KIND.rotation) };
});

const entity = (id, name, components) => ({ id, name, parent: null, children: [], visible: true, components });
const byte = v => Math.round(v * 255) / 255;
/** The items as entities of their own. */
const ENTITIES = poses(ITEMS.map(i => i.distance)).map((pose, i) => entity(100 + i, `item ${i}`, [
    { type: 'Transform', data: { ...pose, scale: KIND.scale } },
    { type: 'MeshRenderer', data: { mesh: 'builtin:cube', lit: true, opaque: true, cullBackfaces: true, castShadows: true, enabled: true,
        color: { r: TINT.r * byte(ITEMS[i].color.r), g: TINT.g * byte(ITEMS[i].color.g), b: TINT.b * byte(ITEMS[i].color.b), a: 1 } } },
]));
const SCENE = JSON.parse(await readFile(path.join(root, 'fixtures/scenes/path-traffic.esscene'), 'utf8'));
const BLUR = { type: 'PostProcessVolume', data: { isGlobal: true, priority: 0, weight: 1, effects: [{ type: 'motionBlur', enabled: true, uniforms: { u_intensity: 2, u_maxBlur: 0.25 } }] } };
const CASES = [
    { name: 'lit' },
    // With a material of its own, whose program is another than the plain mesh's.
    { name: 'prepass', query: '&prepass=1', material: '/scenes/normalmap-quad_m0.esmaterial' },
    { name: 'blur', look: [entity(90, 'Look', [{ type: 'Transform', data: {} }, BLUR])] },
];

requireCurrentEngine(root, path.join(host, 'wasm'));
await mkdir(out, { recursive: true });
const server = await serveHost(host);
const browser = await chromium.launch({ channel: 'chromium', headless: true,
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
const report = { status: 'failed', checks: [] };
/** The pictures of the case without an effect, by backend and step. */
const sharp = new Map();

async function open(backend, query, added, material) {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', event => { if (event.type() === 'error' || /mesh shader|validation|uncaptured/i.test(event.text())) errors.push(event.text()); });
    await page.route('**/favicon.ico', route => route.fulfill({ status: 204 }));
    await page.goto(`http://127.0.0.1:${server.address().port}/?w=${SIZE}&h=${SIZE}&backend=${backend}${query}`);
    const entities = [...SCENE.entities, ...added].map(e => e.id !== ITEM && e.id < 100 ? e : { ...e, components: e.components.map(c =>
        c.type === 'MeshRenderer' ? { ...c, data: { ...c.data, material } } : c) });
    await page.route('**/scenes/scene.esscene', route => route.fulfill({ json: { ...SCENE, entities } }));
    const loaded = await page.evaluate(async () => {
        await window.__estellaHeadless.ready;
        return window.__estellaHeadless.api.loadScene('/scenes/scene.esscene');
    });
    assert.deepEqual(loaded.missing, []);
    return { page, errors };
}

const picture = page => page.evaluate(async () => {
    const image = await window.__estellaHeadless.api.captureNextViewportPixels();
    return { width: image.width, height: image.height, rgba: Array.from(image.rgba) };
});
const loseDevice = page => page.evaluate(async () => {
    const { api, device } = window.__estellaHeadless;
    if (!device.lose()) throw new Error('This backend cannot lose its device');
    for (let i = 0; i < 60 && device.status() === 0; i++) {
        await api.step(1);
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (device.status() === 0) throw new Error('The device was not lost');
});
const restoreDevice = page => page.evaluate(async () => {
    const { api, device } = window.__estellaHeadless;
    device.restore();
    for (let i = 0; i < 300 && device.status() !== 0; i++) {
        await new Promise(resolve => setTimeout(resolve, 16));
        await api.step(1);
    }
    if (device.status() !== 0) throw new Error('The device did not come back');
    if (!await api.waitForShaders()) throw new Error('Shader compilation did not finish');
    await api.step(4);
});
async function save(raw, name) {
    const image = new PNG({ width: raw.width, height: raw.height }), bytes = Buffer.from(raw.rgba), stride = raw.width * 4;
    for (let y = 0; y < raw.height; y++) bytes.copy(image.data, y * stride, (raw.height - y - 1) * stride, (raw.height - y) * stride);
    await writeFile(path.join(out, `${name}.png`), PNG.sync.write(image));
}

try {
    // The two backends at once: they share nothing but the browser.
    const ran = await Promise.allSettled((process.argv.includes('--webgl-only') ? ['webgl2'] : ['webgl2', 'webgpu']).map(async backend => {
        for (const test of CASES) {
            const { query = '', look = [], material = '' } = test;
            const [moved, placed] = await Promise.all([look, [...look, ...ENTITIES]].map(added => open(backend, query, added, material)));
            await placed.page.evaluate(ITEM => window.__estellaHeadless.api.setField(ITEM, 'MeshRenderer', 'enabled', '', false), ITEM);
            const refused = await moved.page.evaluate(({ ITEM, KIND, PATHS, ITEMS }) =>
                window.__estellaHeadless.api.setTraffic({ mesh: ITEM, kind: KIND, paths: PATHS, items: ITEMS }).refused, { ITEM, KIND, PATHS, ITEMS });
            assert.equal(refused, 0);
            const settle = page => page.evaluate(async () => {
                const { api } = window.__estellaHeadless;
                // Effects run in play.
                api.setRunMode(true);
                await api.step(2);
                if (!await api.waitForShaders()) throw new Error('Shader compilation did not finish');
                await api.step(4);
            });
            await Promise.all([settle(moved.page), settle(placed.page)]);
            const start = await picture(placed.page);
            // Running, then with the queue at its stop, then one taken out of the middle and the front one gone; two frames each, so that
            // the second has a first to have moved from.
            const steps = [
                { name: 'running', clock: 0.5 }, { name: 'queued', clock: 3 },
                { name: 'left', clock: 3.1, leave: [1, 9] }, { name: 'moved up', clock: 3.35 },
                // One goes while there is no device to be told, and all of them are on the next.
                ...(test.name === 'lit' ? [{ name: 'device lost', clock: 3.5, leave: [4], lose: true }] : []),
            ];
            for (const step of steps) {
                for (const clock of [step.clock - 1 / 30, step.clock]) {
                    if (step.lose && clock === step.clock) await loseDevice(moved.page);
                    const distances = await moved.page.evaluate(async ({ clock, leave }) => {
                        const { api } = window.__estellaHeadless;
                        api.trafficClock(clock);
                        for (const item of leave) api.trafficLeave(item);
                        return api.trafficDistances();
                    }, { clock, leave: clock === step.clock ? [] : step.leave ?? [] });
                    await placed.page.evaluate(({ poses, distances }) => {
                        const { api } = window.__estellaHeadless;
                        poses.forEach((pose, i) => {
                            if (distances[i] < 0) api.setField(100 + i, 'MeshRenderer', 'enabled', '', false);
                            else api.setField(100 + i, 'Transform', 'position', '', pose.position);
                        });
                    }, { poses: poses(distances), distances });
                    if (clock !== step.clock) await Promise.all([moved, placed].map(({ page }) => page.evaluate(() => window.__estellaHeadless.api.step(1))));
                }
                if (step.lose) await restoreDevice(moved.page);
                const [a, b] = await Promise.all([picture(moved.page), picture(placed.page)]);
                // The motion blur has to be seen, or a picture without it would pass for one with it.
                const plain = sharp.get(`${backend} ${step.name}`);
                let off = 0, worst = 0, changed = 0, blurred = 0;
                for (let i = 0; i < b.rgba.length; i += 4) {
                    const delta = Math.max(...[0, 1, 2].map(c => Math.abs(a.rgba[i + c] - b.rgba[i + c])));
                    worst = Math.max(worst, delta);
                    if (delta > 3) off++;
                    if (Math.max(...[0, 1, 2].map(c => Math.abs(start.rgba[i + c] - b.rgba[i + c]))) > 20) changed++;
                    if (plain && Math.abs(plain[i + 1] - b.rgba[i + 1]) > 20) blurred++;
                }
                if (test.name === 'lit') sharp.set(`${backend} ${step.name}`, b.rgba);
                await save(a, `${backend}-${test.name}-${step.name}-clock`);
                await save(b, `${backend}-${test.name}-${step.name}-entities`);
                report.checks.push({ backend, case: test.name, step: step.name, off, worst, changed, ...(test.name === 'blur' ? { blurred } : {}) });
                console.log(JSON.stringify(report.checks.at(-1)));
            }
            assert.deepEqual([...moved.errors, ...placed.errors], []);
            await Promise.all([moved.page.close(), placed.page.close()]);
        }
    }));
    for (const { reason } of ran) if (reason) throw reason;
    assert.ok(report.checks.every(row => row.changed > 1000), 'The items must be seen to have moved');
    assert.ok(report.checks.every(row => row.off <= SIZE * SIZE * 0.0005), 'Items placed by the clock must be drawn as entities put there are');
    assert.ok(report.checks.every(row => row.step !== 'running' || row.case !== 'blur' || row.blurred > 300), 'What moves must be blurred');
    report.status = 'checks-passed';
} catch (error) {
    report.error = String(error);
    throw error;
} finally {
    await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
