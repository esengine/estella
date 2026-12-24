// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    camera-state.e2e.mjs
 * @brief   What the renderer keeps for a camera from frame to frame: it goes when the camera does, and is no other camera's.
 *
 * Run: node tools/tests/camera-state.e2e.mjs [--webgl-only]. Pictures and a report go to output/camera-state.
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
const out = path.join(root, 'output/camera-state');
const SIZE = 256;

// Each keeps something of its own for a camera: a temporal picture, light gathered in 2D and in voxels, the last frame's motion, the
// depth grid that hides what is behind it.
const RELOADED = [
    { name: 'taa', scene: '/scenes/oracle-sky-disocclusion-during-taa.esscene' },
    { name: 'radiance-2d', scene: '/scenes/radiance2d-bounce.esscene', manifest: '/scenes/radiance2d-bounce.textures.json' },
    { name: 'voxel-gi', scene: '/scenes/gi-room-voxel.esscene', manifest: '/scenes/gi-room-voxel.textures.json' },
    { name: 'motion-blur', scene: '/scenes/oracle-motion-blur-occlusion.esscene' },
    { name: 'depth-occlusion', scene: '/scenes/depth-occlusion.esscene', quality: { mode: 'high', depthOcclusion: true } },
];
/** Reloads before the count is taken as what the scene holds, and after. */
const SETTLE = 3, AGAIN = 6;

requireCurrentEngine(root, path.join(host, 'wasm'));
await mkdir(out, { recursive: true });
const server = await serveHost(host);
const browser = await chromium.launch({ channel: 'chromium', headless: true,
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
const report = { status: 'failed', reloaded: [], split: [], previewed: [] };

async function open(backend, quality) {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.route('**/favicon.ico', route => route.fulfill({ status: 204 }));
    const query = quality ? `&quality=${encodeURIComponent(JSON.stringify(quality))}` : '';
    await page.goto(`http://127.0.0.1:${server.address().port}/?w=${SIZE}&h=${SIZE}&backend=${backend}${query}`);
    await page.evaluate(() => window.__estellaHeadless.ready);
    return { page, errors };
}

async function reload(backend, { name, scene, manifest, quality }) {
    const { page, errors } = await open(backend, quality);
    const counts = await page.evaluate(async ({ scene, manifest, times }) => {
        const { api } = window.__estellaHeadless;
        await api.loadScene(scene, manifest);
        await api.step(2);
        if (!await api.waitForShaders()) throw new Error('Shader compilation did not finish');
        const counts = [];
        for (let i = 0; i < times; i++) {
            await api.reloadScene(scene);
            for (let frame = 0; frame < 6; frame++) {
                await api.step(1);
                // What the GPU answers comes between two frames.
                await new Promise(resolve => setTimeout(resolve, 4));
            }
            counts.push(api.liveObjects());
        }
        return counts;
    }, { scene, manifest, times: SETTLE + AGAIN });
    const row = { backend, name, textures: counts.map(c => c.textures), renderTargets: counts.map(c => c.renderTargets), bytes: counts.map(c => c.bytes) };
    report.reloaded.push(row);
    console.log(JSON.stringify(row));
    assert.deepEqual(errors, []);
    for (const kind of ['textures', 'renderTargets', 'buffers', 'programs']) {
        assert.ok(counts.slice(SETTLE).every(c => c[kind] <= counts[SETTLE - 1][kind]), `${backend} ${name}: ${kind} grow with every reload`);
    }
    await page.close();
}

/** Two cameras side by side with a temporal effect: each half is the picture its camera draws when the other is not there. */
async function split(backend) {
    const scene = JSON.parse(await readFile(path.join(root, 'fixtures/scenes/camera-split-3d.esscene'), 'utf8'));
    const { sin, cos } = Math, FLOORS = { 'Left Floor': { r: 1, g: 0.1, b: 0.1, a: 1 }, 'Right Floor': { r: 0.1, g: 0.1, b: 1, a: 1 } };
    // Turned, so that every edge is one the effect has to smooth from many frames.
    for (const e of scene.entities) for (const c of FLOORS[e.name] ? e.components : []) {
        if (c.type === 'MeshRenderer') c.data = { ...c.data, color: FLOORS[e.name] };
        if (c.type === 'Transform') c.data = { ...c.data, scale: { x: 1, y: 0.1, z: 1 }, rotation: { x: 0, y: sin(0.15), z: 0, w: cos(0.15) } };
    }
    scene.entities.push({ id: 900, name: 'Look', parent: null, children: [], visible: true, components: [{ type: 'Transform', data: {} },
        { type: 'PostProcessVolume', data: { isGlobal: true, priority: 0, weight: 1, effects: [{ type: 'taa', enabled: true, uniforms: { u_blend: 0.05 } }] } }] });
    const picture = async (name, without) => {
        const { page, errors } = await open(backend);
        const entities = scene.entities.filter(e => e.name !== without);
        await page.route('**/scenes/split.esscene', route => route.fulfill({ json: { ...scene, entities } }));
        const image = await page.evaluate(async () => {
            const { api } = window.__estellaHeadless;
            await api.loadScene('/scenes/split.esscene');
            await api.step(2);
            if (!await api.waitForShaders()) throw new Error('Shader compilation did not finish');
            await api.step(30);
            const image = await api.captureNextViewportPixels();
            return { width: image.width, height: image.height, rgba: Array.from(image.rgba) };
        });
        assert.deepEqual(errors, []);
        const png = new PNG({ width: image.width, height: image.height }), bytes = Buffer.from(image.rgba), stride = image.width * 4;
        for (let y = 0; y < image.height; y++) bytes.copy(png.data, y * stride, (image.height - y - 1) * stride, (image.height - y) * stride);
        await writeFile(path.join(out, `${backend}-split-${name}.png`), PNG.sync.write(png));
        await page.close();
        return image;
    };
    const [both, left, right] = await Promise.all([picture('both'), picture('left', 'Right'), picture('right', 'Left')]);
    const row = { backend, halves: [left, right].map((alone, half) => {
        let off = 0, worst = 0, smoothed = 0;
        for (let y = 0; y < both.height; y++) for (let x = half * both.width / 2; x < (half + 1) * both.width / 2; x++) {
            const i = (y * both.width + x) * 4, delta = Math.max(...[0, 1, 2].map(c => Math.abs(both.rgba[i + c] - alone.rgba[i + c])));
            worst = Math.max(worst, delta);
            if (delta > 3) off++;
            const colour = alone.rgba[i + half * 2];
            if (colour > 40 && colour < 215) smoothed++;
        }
        return { off, worst, smoothed };
    }) };
    report.split.push(row);
    console.log(JSON.stringify(row));
    for (const half of row.halves) {
        assert.ok(half.smoothed > 50, 'The effect must have edges to smooth for this to say anything');
        assert.ok(half.off <= half.smoothed * 0.05, `${backend}: a camera's picture is made from what another remembered: ${JSON.stringify(row)}`);
    }
}

/** A flat view beside a 3D one: what the 3D one waits for from the GPU still comes, and hides what stands behind the near things. */
async function besideFlat() {
    const scene = JSON.parse(await readFile(path.join(root, 'fixtures/scenes/depth-occlusion.esscene'), 'utf8'));
    scene.entities.push({ id: 901, name: 'Map', parent: null, children: [], visible: true, components: [{ type: 'Transform', data: { position: { x: 0, y: 0, z: 500 } } },
        { type: 'Camera', data: { projectionType: 1, orthoSize: 5, nearPlane: 0.1, farPlane: 1000, isActive: true, priority: 5, viewport: { x: 0.75, y: 0, z: 0.25, w: 0.25 } } }] });
    const { page, errors } = await open('webgpu', { mode: 'high', depthOcclusion: true });
    await page.route('**/scenes/flat.esscene', route => route.fulfill({ json: scene }));
    const seen = await page.evaluate(async () => {
        const { api } = window.__estellaHeadless;
        api.setCpuProfiling(true);
        await api.loadScene('/scenes/flat.esscene');
        await api.step(2);
        if (!await api.waitForShaders()) throw new Error('Shader compilation did not finish');
        let blocks = 0;
        for (let frame = 0; frame < 60; frame++) {
            await api.step(1);
            blocks = Math.max(blocks, api.getCounters()['render.cull.depthBlocks'] ?? 0);
            await new Promise(resolve => setTimeout(resolve, 4));
        }
        return blocks;
    });
    report.besideFlat = seen;
    console.log(JSON.stringify({ besideFlat: seen }));
    assert.deepEqual(errors, []);
    assert.ok(seen > 0, 'The 3D view never had its depth back while a flat one was drawn beside it');
    await page.close();
}

/** A small picture of a camera beside the screen, as the editor's preview takes: the screen's own targets stay as they are. */
async function previewed(backend) {
    const { page, errors } = await open(backend);
    const seen = await page.evaluate(async backend => {
        const { api } = window.__estellaHeadless;
        const scene = await (await fetch('/scenes/depth-occlusion.esscene')).json();
        const camera = scene.entities.find(e => e.components.some(c => c.type === 'Camera')).id;
        await api.loadScene('/scenes/depth-occlusion.esscene');
        const refresh = async () => {
            await api.step(1);
            if (!await api.captureCameraPreviewPixels(camera, { width: 96, height: 54 })) throw new Error('The camera was not drawn');
        };
        await refresh();
        await api.step(2);
        if (!await api.waitForShaders()) throw new Error('Shader compilation did not finish');
        for (let i = 0; i < 3; i++) await refresh();
        const device = backend === 'webgpu' ? GPUDevice.prototype : WebGL2RenderingContext.prototype, real = device.createTexture;
        let made = 0;
        device.createTexture = function (...given) { made++; return real.apply(this, given); };
        for (let i = 0; i < 10; i++) await refresh();
        return { made, drawn: api.liveObjects().textures };
    }, backend);
    report.previewed.push({ backend, ...seen });
    console.log(JSON.stringify({ backend, previewed: seen }));
    assert.deepEqual(errors, []);
    // The picture itself is made anew by the host each time: its colour, and its depth.
    assert.ok(seen.made <= 20, `${backend}: a small picture of a camera made the screen's targets again (${seen.made} textures in ten)`);
    await page.close();
}

try {
    // The two backends at once: they share nothing but the browser.
    const ran = await Promise.allSettled((process.argv.includes('--webgl-only') ? ['webgl2'] : ['webgl2', 'webgpu']).map(async backend => {
        const failed = [];
        for (const check of [() => split(backend), () => previewed(backend), ...(backend === 'webgpu' ? [besideFlat] : []), ...RELOADED.map(scene => () => reload(backend, scene))]) await check().catch(error => failed.push(error));
        if (failed.length) throw new AggregateError(failed, failed.map(String).join('\n'));
    }));
    for (const { reason } of ran) if (reason) throw reason;
    report.status = 'checks-passed';
} catch (error) {
    report.error = String(error);
    throw error;
} finally {
    await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
