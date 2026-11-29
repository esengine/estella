// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { requireCurrentEngine } from '../lib/engineBuild.mjs';
import { ROOT } from '../lib/repo.mjs';
import { serveHost } from '../lib/staticServer.mjs';
import { builtinMeshTemplate, encodeMesh } from '../../sdk/dist/index.js';

const host = path.join(ROOT, 'build/render-host');
requireCurrentEngine(ROOT, path.join(host, 'wasm'));
const entity = (id, name, transform, type, data) => ({ id, name, parent: null, children: [], visible: true,
    components: [{ type: 'Transform', data: transform }, { type, data }] });
const scene = { version: 4, name: 'Inline mesh pose', entities: [
    entity(0, 'Camera', { position: { x: 0, y: 0, z: 400 } }, 'Camera', {
        projectionType: 1, orthoSize: 200, nearPlane: 1, farPlane: 2000, isActive: true, clearFlags: 3,
    }),
    entity(1, 'Inline mesh', { scale: { x: 1.5, y: 2, z: 3 } }, 'MeshRenderer', {
        opaque: true, lit: false, cullBackfaces: false, color: { r: 0, g: 1, b: 0, a: 1 },
        geometry: { positions: [-30, -20, 30, -20, 30, 20, -30, 20], indices: [0, 1, 2, 0, 2, 3] },
    }),
    entity(2, 'Offscreen mesh with an unused vertex inside the view', { position: { x: 600, y: 0, z: 0 } }, 'MeshRenderer', {
        opaque: true, lit: false, cullBackfaces: false,
        geometry: { positions: [-600, 0, -30, -20, 30, -20, 0, 20], indices: [1, 2, 3] },
    }),
] };
const cube = builtinMeshTemplate('builtin:cube').build();
const validMesh = encodeMesh(cube);
const badIndexMesh = validMesh.slice();
new DataView(badIndexMesh.buffer).setUint16(badIndexMesh.length - 2, cube.vertexCount, true);
const corruptBounds = (offset, value) => {
    const bytes = validMesh.slice();
    new DataView(bytes.buffer, bytes.byteOffset).setFloat32(offset, value, true);
    return bytes;
};
const meshFiles = {
    'valid.esmesh': validMesh,
    'bad-index.esmesh': badIndexMesh,
    'nan.esmesh': corruptBounds(20, NaN),
    'infinite.esmesh': corruptBounds(36, Infinity),
    'reversed.esmesh': corruptBounds(28, cube.aabbMax[2] + 1),
};
const server = await serveHost(host);
const browser = await chromium.launch({ channel: 'chromium', headless: true,
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
try {
    for (const backend of process.argv.includes('--webgl-only') ? ['webgl2'] : ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
        const errors = [];
        let corruptRecoverySource = false;
        page.on('pageerror', error => errors.push(String(error)));
        await page.route('**/scenes/inline-mesh-pose.esscene', route => route.fulfill({ json: scene }));
        await page.route('**/mesh-bounds-check/*.esmesh', route => {
            const file = path.basename(new URL(route.request().url()).pathname);
            const bytes = meshFiles[file === 'valid.esmesh' && corruptRecoverySource ? 'reversed.esmesh' : file];
            return route.fulfill({ contentType: 'application/octet-stream', headers: { 'cache-control': 'no-store' }, body: Buffer.from(bytes) });
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/?w=256&h=256&backend=${backend}`);
        await page.evaluate(async () => { await window.__estellaHeadless.ready; });
        const loaded = await page.evaluate(() => window.__estellaHeadless.api.loadScene('/scenes/inline-mesh-pose.esscene'));
        assert.deepEqual(loaded.missing, []);
        const capture = rotation => page.evaluate(async rotation => {
            const { api } = window.__estellaHeadless;
            api.setField(1, 'Transform', 'rotation', '', rotation);
            await api.step(2);
            if (!await api.waitForShaders()) throw new Error('Shader compilation did not complete');
            await api.step(1);
            const { width, height, rgba } = await api.captureViewportPixels();
            let x0 = width, x1 = -1, y0 = height, y1 = -1;
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                if (rgba[i + 1] <= 200 || rgba[i] >= 20 || rgba[i + 2] >= 20) continue;
                x0 = Math.min(x0, x); x1 = Math.max(x1, x);
                y0 = Math.min(y0, y); y1 = Math.max(y1, y);
            }
            return { width: x1 - x0 + 1, height: y1 - y0 + 1 };
        }, rotation);
        const flat = await capture({ x: 0, y: 0, z: 0, w: 1 });
        assert.ok(flat.width > 10 && flat.height > 10, `${backend}: the unrotated mesh must be visible`);
        const culled = await page.evaluate(async () => {
            const { api } = window.__estellaHeadless;
            api.setCpuProfiling(true);
            await api.step(1);
            const count = api.getCounters()['render.culled'];
            api.setCpuProfiling(false);
            return count;
        });
        assert.ok(culled >= 1, `${backend}: an unindexed vertex must not keep the offscreen mesh in view (culled ${culled})`);
        const pitch = await capture({ x: 0.5, y: 0, z: 0, w: Math.sqrt(0.75) });
        assert.ok(Math.abs(pitch.width - flat.width) <= 1 && Math.abs(pitch.height - flat.height / 2) <= 1,
            `${backend}: pitching the inline mesh 60° should halve its height: ${JSON.stringify({ flat, pitch })}`);
        const yaw = await capture({ x: 0, y: 0.5, z: 0, w: Math.sqrt(0.75) });
        assert.ok(Math.abs(yaw.width - flat.width / 2) <= 1 && Math.abs(yaw.height - flat.height) <= 1,
            `${backend}: turning the inline mesh 60° should halve its width: ${JSON.stringify({ flat, yaw })}`);
        const roll = await capture({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 });
        assert.deepEqual(roll, { width: flat.height, height: flat.width });
        await page.evaluate(() => window.__estellaHeadless.api.setField(1, 'MeshRenderer', 'mesh', '', 65000));
        const fallback = await capture({ x: 0.5, y: 0, z: 0, w: Math.sqrt(0.75) });
        assert.deepEqual(fallback, pitch, `${backend}: an unavailable mesh asset should use the pitched inline geometry`);
        const upload = file => page.evaluate(async file => {
            try { return await window.__estellaHeadless.loadMeshAsset(`/mesh-bounds-check/${file}`); }
            catch (error) { return String(error); }
        }, file);
        for (const file of ['nan.esmesh', 'infinite.esmesh', 'reversed.esmesh']) {
            assert.match(String(await upload(file)), /invalid local bounds/, `${backend}: ${file} should be refused`);
        }
        assert.match(String(await upload('bad-index.esmesh')), /index .*out of range/, `${backend}: an invalid index should be refused`);
        const meshes = () => page.evaluate(() => window.__estellaHeadless.device.meshes());
        const beforeUpload = new Set((await meshes()).map(m => m.handle));
        assert.equal(await upload('valid.esmesh'), 2, `${backend}: a valid asset should replace both inline meshes`);
        if (backend === 'webgl2') {
            const resident = (await meshes()).find(m => !beforeUpload.has(m.handle));
            assert.equal(resident?.realized, true);
            assert.ok(await page.evaluate(() => window.__estellaHeadless.device.lose()));
            await page.waitForFunction(() => window.__estellaHeadless.device.contextLost());
            await page.evaluate(async () => { await window.__estellaHeadless.api.step(1); });
            assert.ok(await page.evaluate(() => window.__estellaHeadless.device.restore()));
            await page.waitForFunction(() => !window.__estellaHeadless.device.contextLost());
            assert.ok(await page.evaluate(() => window.__estellaHeadless.device.recover()));

            corruptRecoverySource = true;
            assert.equal(await page.evaluate(() => window.__estellaHeadless.device.recoverFull()), false);
            assert.deepEqual((await meshes()).find(m => m.handle === resident.handle), { handle: resident.handle, realized: false });
            corruptRecoverySource = false;
            assert.equal(await page.evaluate(() => window.__estellaHeadless.device.recoverFull()), true);
            assert.deepEqual((await meshes()).find(m => m.handle === resident.handle), resident);
        }
        assert.deepEqual(errors, []);
        console.log(JSON.stringify({ backend, flat, pitch, yaw, roll, fallback }));
        await page.close();
    }
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
