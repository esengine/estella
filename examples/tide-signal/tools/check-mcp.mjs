// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { ROOT } from '../../../tools/lib/repo.mjs';
import { serveDir } from '../../../tools/lib/staticServer.mjs';
import { readPNG } from '../../../tools/lib/png.mjs';
import { createExecEndpoint } from '../../../desktop/shared/execEndpoint.mjs';

const desktop = path.join(ROOT, 'desktop');
const project = path.join(ROOT, 'examples/tide-signal');
const wasm = path.resolve(process.argv[2] ?? path.join(ROOT, 'build/wasm/web'));
const require = createRequire(path.join(desktop, 'package.json'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const stage = await mkdtemp(path.join(tmpdir(), 'tide-signal-mcp-'));
const close = server => server && new Promise(resolve => server.close(resolve));
let browser, server, endpoint, client;

try {
    await build({
        entryPoints: [path.join(desktop, 'src/headless.ts')],
        outfile: path.join(stage, 'host.js'),
        bundle: true, format: 'esm', platform: 'browser',
        alias: { '@': path.join(desktop, 'src') },
    });
    const manifest = {};
    for (const directory of ['art', 'audio']) {
        const assets = path.join(project, 'assets', directory);
        for (const file of await readdir(assets)) {
            if (!file.endsWith('.meta')) continue;
            const { uuid } = JSON.parse(await readFile(path.join(assets, file), 'utf8'));
            manifest[uuid] = `/assets/${directory}/${file.slice(0, -5)}`;
        }
    }
    server = await serveDir(stage, { route: rel => {
        if (!rel) return { body: '<!doctype html><script type="module" src="/host.js"></script>' };
        if (rel === 'asset-paths.json') return { body: JSON.stringify(manifest), type: 'application/json' };
        if (rel.startsWith('assets/')) return { root: project, rel };
        if (rel.startsWith('wasm/')) return { root: wasm, rel: rel.slice(5) };
    } });
    browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
    const page = await browser.newPage();
    page.on('pageerror', error => console.error(error));
    await page.goto(`http://127.0.0.1:${server.address().port}/?w=960&h=540`);
    await page.waitForFunction(() => !!window.__estellaHeadless);
    await page.evaluate(() => window.__estellaHeadless.ready);

    // Real MCP stdio front and shared renderer surface. Only the browser
    // transport stands in for Electron's executeJavaScript bridge.
    const token = randomUUID();
    endpoint = await createExecEndpoint({
        token,
        policy: () => ({ allowWrites: true }),
        async run({ root, op, method, args, js }) {
            if (root === 'editor' || op) throw new Error('operation requires the desktop project host');
            if (js) return page.evaluate(js);
            return page.evaluate(({ method, args }) => window.__estellaHeadless.api[method](...args),
                { method, args: args ?? [] });
        },
    });
    const discovery = path.join(stage, 'mcp-endpoint.json');
    await writeFile(discovery, JSON.stringify({ port: endpoint.address().port, token, pid: process.pid }));
    client = new Client({ name: 'tide-signal', version: '1.0.0' });
    await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [path.join(desktop, 'scripts/editor-mcp.mjs'), '--attach', discovery],
        cwd: desktop,
        stderr: 'pipe',
    }));
    const call = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        assert(!result.isError, `${name}: ${JSON.stringify(result.content)}`);
        return result.content[0];
    };
    const json = async (name, args) => JSON.parse((await call(name, args)).text);
    assert((await client.listTools()).tools.some(tool => tool.name === 'get_scene_tree'));
    const loaded = await json('load_scene', { sceneUrl: '/assets/scenes/station.esscene', manifestUrl: '/asset-paths.json' });
    assert(loaded.entities >= 20);
    assert.deepEqual(loaded.missing, []);
    const found = await json('search_entities', { name: 'Station runner', component: 'Transform' });
    assert.equal(found.total, 1);
    const { entity } = found.entities[0];
    const component = 'Transform';
    const field = 'position.x';
    const getX = async () => {
        const { text } = await call('get_field_value', { entity, component, field });
        return text === undefined ? null : JSON.parse(text);
    };
    const original = await json('get_field_value', { entity, component, field: 'position' });
    await call('set_field', { entity, component, field, value: -334 });
    const changed = await json('get_field_value', { entity, component, field: 'position' });
    assert.notDeepEqual(changed, original);
    assert.equal(await getX(), -334, 'the same field path must read back the write');
    const serialized = await json('serialize_scene');
    assert.equal(serialized.entities.find(row => row.id === entity).components
        .find(row => row.type === component).data.position.x, -334);
    await call('undo');
    assert.deepEqual(await json('get_field_value', { entity, component, field: 'position' }), original);
    await call('redo');
    assert.equal(await getX(), -334);
    await call('undo');
    assert.deepEqual(await json('get_field_value', { entity, component, field: 'position' }), original);
    const settings = await json('search_entities', { name: 'Wave director', component: 'StationWaves' });
    assert.equal(settings.total, 1);
    const wave = { entity: settings.entities[0].entity, component: 'StationWaves', field: 'batch' };
    await call('set_field', { ...wave, value: 400 });
    assert.equal(await json('get_field_value', wave), 400);
    await call('undo');
    assert.equal(await json('get_field_value', wave), 18);
    const cameraResults = await json('search_entities', { name: 'Camera', component: 'FollowTarget' });
    assert.equal(cameraResults.total, 1);
    const follow = { entity: cameraResults.entities[0].entity, component: 'FollowTarget', field: 'deadzone' };
    assert.equal(await json('get_field_value', follow), 54);
    await call('set_field', { ...follow, value: 72 });
    const focus = await json('search_entities', { name: 'Focus cue', component: 'AudioSource' });
    assert.equal(focus.total, 1, JSON.stringify(focus));
    const gain = { entity: focus.entities[0].entity, component: 'AudioSource', field: 'volume' };
    await call('set_field', { ...gain, value: 0.5 });
    const saved = await json('serialize_scene');
    await writeFile(path.join(stage, 'edited.esscene'), JSON.stringify(saved));
    const reopened = await json('load_scene', { sceneUrl: '/edited.esscene', manifestUrl: '/asset-paths.json' });
    assert.equal(reopened.entities, loaded.entities);
    assert.deepEqual(reopened.missing, []);
    assert.equal(await json('get_field_value', follow), 72, 'reopened camera keeps the authored dead zone');
    assert.equal(await json('get_field_value', gain), 0.5, 'reopened authoring data preserves the audio edit');
    await call('step', { frames: 2 });
    const shot = await call('capture_viewport');
    assert.equal(shot.mimeType, 'image/png');
    const pixels = readPNG(Buffer.from(shot.data, 'base64'));
    assert.equal(pixels.w, 960);
    assert.equal(pixels.h, 540);
    console.log('Tide Signal MCP: discovery, load, assets, search, field round trip, wave and audio authoring, serialized scene reopen, undo/redo and capture passed.');
} finally {
    await client?.close();
    await browser?.close();
    await Promise.all([close(endpoint), close(server)]);
    await rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
