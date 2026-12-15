// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * Measure shimmer during a slow camera roll on the terrain normal fixture.
 * Run after pnpm render-host with node tools/tests/terrain-motion.e2e.mjs.
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { axisAngle, mulQ } from '../oracle/formulas.mjs';
import { serveHost } from '../lib/staticServer.mjs';
import { requireCurrentEngine } from '../lib/engineBuild.mjs';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const host = path.join(root, 'build/render-host');
const out = path.join(root, 'output/terrain-motion');
requireCurrentEngine(root, path.join(host, 'wasm'));
await mkdir(out, { recursive: true });
const width = 640, height = 360;
const scene = '/scenes/oracle-terrain-rolled-normals.esscene';
const doc = JSON.parse(await readFile(path.join(root, 'fixtures', scene), 'utf8'));
const camera = doc.entities.find(e => e.components.some(c => c.type === 'Camera'));
const centre = camera.components.find(c => c.type === 'Transform').data.rotation;
const poses = Array.from({ length: 9 }, (_, i) => mulQ(centre, axisAngle([0, 0, 1], (i - 4) * 0.025)));

// Work in the browser so only scores cross the Playwright connection.
async function measure({ scene, cameraId, poses, width, height }) {
    const { api } = window.__estellaHeadless;
    await window.__estellaHeadless.ready;
    const loaded = await api.loadScene(scene);
    if (loaded.missing.length) throw Error(JSON.stringify(loaded.missing));
    if ((await api.warm()).timedOut) throw Error('Terrain warmup timed out');
    await api.step(48);
    // The host returns sRGB bytes. Average each 3x3 reference footprint in linear light
    // before measuring the error in display levels.
    const linear = Float64Array.from({ length: 256 }, (_, i) =>
        i <= 10 ? i / (255 * 12.92) : ((i / 255 + 0.055) / 1.055) ** 2.4);
    const encode = c => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
    async function capture(rotation, scale) {
        api.setField(cameraId, 'Transform', 'rotation', 'quat', rotation);
        const shot = await api.captureNextViewportPixels();
        if (shot?.width !== width * scale || shot.height !== height * scale ||
            shot.rgba.length !== width * height * scale * scale * 4) throw Error('Unexpected capture size');
        return shot.rgba;
    }
    const frames = [];
    for (const rotation of poses) frames.push(await capture(rotation, 1));
    const still = await capture(poses.at(-1), 1);
    let drift = 0;
    for (let i = 0; i < still.length; i++) drift += Math.abs(still[i] - frames.at(-1)[i]);
    api.resizeViewport(width * 3, height * 3);
    await api.step(2);
    const residual = new Float32Array(width * height * 3);
    const steps = [];
    for (const [index, rotation] of poses.entries()) {
        const reference = await capture(rotation, 3);
        const frame = frames[index];
        let spatial = 0, temporal = 0, movement = 0, spikes = 0;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const pixel = y * width + x;
            let peak = 0;
            for (let c = 0; c < 3; c++) {
                let sum = 0;
                for (let j = 0; j < 3; j++) {
                    const p = ((3 * y + j) * width * 3 + 3 * x) * 4 + c;
                    sum += linear[reference[p]] + linear[reference[p + 4]] + linear[reference[p + 8]];
                }
                const i = pixel * 4 + c, k = pixel * 3 + c;
                const error = frame[i] - encode(sum / 9);
                spatial += Math.abs(error);
                if (index) {
                    // Subtract real movement: (frame - previous) - (reference - previousReference).
                    const change = Math.abs(error - residual[k]);
                    temporal += change;
                    movement += Math.abs(frame[i] - frames[index - 1][i]);
                    peak = Math.max(peak, change);
                }
                residual[k] = error;
            }
            if (peak > 10) spikes++;
        }
        steps.push({ spatial: spatial / residual.length, temporal: temporal / residual.length,
            movement: movement / residual.length, spikes });
    }
    return { drift: drift / still.length, steps };
}

const server = await serveHost(host);
const browser = await chromium.launch({ channel: 'chromium', headless: true,
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
try {
    for (const backend of process.argv.includes('--webgl-only') ? ['webgl2'] : ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width, height } });
        const errors = [];
        page.on('pageerror', e => errors.push(String(e)));
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        await page.route('**/favicon.ico', r => r.fulfill({ status: 204 }));
        const params = new URLSearchParams({ w: width, h: height, backend, colorSpace: 'linear', msaa: 1,
            quality: JSON.stringify({ mode: 'off', asyncShaderCompile: false }) });
        await page.goto(`http://127.0.0.1:${server.address().port}/?${params}`);
        const result = await page.evaluate(measure, { scene, cameraId: camera.id, poses, width, height });
        await page.close();
        await writeFile(path.join(out, backend + '.json'), JSON.stringify({ ...result, errors }, null, 2));
        assert.deepEqual(errors, []);
        const moving = result.steps.slice(1);
        const spikeRate = moving.reduce((sum, step) => sum + step.spikes, 0) / (width * height * moving.length);
        const temporal = moving.reduce((sum, step) => sum + step.temporal, 0) / moving.length;
        console.log(backend, { temporal, spikeRate, drift: result.drift });
        assert.ok(result.drift < 0.01, 'A stationary camera must give a stable control frame');
        assert.ok(moving.every(step => step.movement > 0.3), 'Camera motion must reach every captured frame');
        assert.ok(result.steps.every(step => step.spatial < 1.15), 'Terrain diverged from the supersampled reference');
        // A spike is a change in residual of more than ten levels in any channel.
        // Principal-axis filtering measured 1.13% on hardware and 1.19% on software GL.
        // Choosing the longer screen derivative instead measured 1.26% on hardware.
        assert.ok(spikeRate < 0.0123, `${backend}: excessive shimmer (${spikeRate})`);
    }
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
