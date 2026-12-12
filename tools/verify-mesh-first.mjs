// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Exercise both the unused material and the first real use of its batch program.
// The small post-process pass requests the original program without a mesh variant.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { serveHost } from './lib/staticServer.mjs';

const server = await serveHost(path.resolve(process.argv[2] ?? 'build/wasm/web'));
let browser;
try {
    browser = await chromium.launch({ headless: true, channel: 'chromium',
        args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    await page.route(url, route => route.fulfill({ contentType: 'text/html',
        body: '<link rel="icon" href="data:,"><canvas id="canvas" width="16" height="16"></canvas>' }));
    await page.goto(url);
    const result = await page.evaluate(async () => {
        const { default: factory } = await import('/esengine.js');
        const canvas = document.getElementById('canvas');
        const m = await factory({ canvas });
        if (!m.initRenderer()) throw Error('WebGL2 unavailable');
        m.renderer_init(16, 16);
        const gl = canvas.getContext('webgl2');
        let submissions = 0;
        const original = gl.shaderSource;
        gl.shaderSource = function(shader, src) {
            if (src.includes('meshFirstTint')) submissions++;
            return original.call(this, shader, src);
        };
        m.renderer_setAsyncShaderCompile(true);
        const rm = m.getResourceManager();
        const source = `#pragma shader "On demand"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_MESH_FIRST
#pragma fragment
precision highp float;
in vec2 v_texCoord;
out vec4 fragColor;
vec3 meshFirstTint() { return vec3(0.0, 1.0, 0.0); }
void main() { fragColor = vec4(meshFirstTint(), 1.0); }
#pragma end
`;
        const compile = text => {
            const handle = m.material_compileEsshader(text, '');
            if (!handle) throw Error('Shader creation failed');
            return handle;
        };
        const unused = compile(source);
        m.renderer_getPendingShaders();
        rm.releaseShader(unused);
        const pass = compile(source);
        const beforeUse = submissions;
        if (!m.postprocess_init(16, 16)) throw Error('Postprocessing unavailable');
        m.postprocess_addPass('demand', pass);
        const pixel = new Uint8Array(4);
        const registry = new m.Registry();
        const matrix = m._malloc(64);
        m.HEAPF32.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], matrix / 4);
        for (let i = 0; i < 80; i++) {
            m.renderer_beginFrame(i / 60);
            m.renderer_setViewport(0, 0, 16, 16);
            m.postprocess_begin();
            m.renderer_begin(matrix, 0, 3, 1, 0, 0, 1, 0, 0, 16, 16);
            m.renderer_submitAll(registry, 0, 0, 16, 16);
            m.renderer_flush();
            m.renderer_end();
            m.postprocess_end();
            m.renderer_endFrame();
            gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            if (pixel[1] > 250 && !m.renderer_getPendingShaders()) break;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        const afterUse = submissions;
        m._free(matrix);
        registry.delete();
        m.postprocess_shutdown();
        rm.releaseShader(pass);
        const ordinary = compile(source.replace('#pragma feature ES_MESH_FIRST', ''));
        const eager = submissions;
        rm.releaseShader(ordinary);
        m.renderer_setAsyncShaderCompile(false);
        const immediate = compile(source);
        rm.releaseShader(immediate);
        m.shutdownRenderer();
        return { beforeUse, afterUse, eager, total: submissions, rgb: [...pixel.slice(0, 3)] };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(result, { beforeUse: 0, afterUse: 1, eager: 2, total: 3, rgb: [0, 255, 0] });
    console.log('Mesh-first shader checks passed', result);
} finally {
    await browser?.close();
    server.close();
}
