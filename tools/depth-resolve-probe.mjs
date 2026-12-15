// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * Isolate the scene depth blit in GLDevice from the camera and post effects.
 *   node tools/depth-resolve-probe.mjs
 *   node tools/depth-resolve-probe.mjs d3d11 swiftshader
 *
 * Offsets are in pixels from the centre, positive up. Never assume a sample
 * index has the same position on another driver. A nearest-depth resolve,
 * for instance, changes samples when the slope reverses.
 */
import { chromium } from 'playwright';

function probe() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl) throw Error('WebGL2 unavailable');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    const shader = (stage, source) => {
        const s = gl.createShader(stage);
        gl.shaderSource(s, '#version 300 es\n' + source);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
        return s;
    };
    const program = gl.createProgram();
    const vertex = shader(gl.VERTEX_SHADER, `
        uniform vec2 slope;
        void main() {
            vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
            gl_Position = vec4(p, dot(p, slope), 1.0);
        }`);
    gl.attachShader(program, vertex);
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `
        precision highp float;
        uniform highp sampler2D source;
        uniform bool readDepth;
        out vec4 color;
        void main() {
            float z = readDepth ? texelFetch(source, ivec2(gl_FragCoord.xy), 0).r : 0.0;
            float bits = floor(z * 65535.0 + 0.5);
            color = vec4(floor(bits / 256.0), mod(bits, 256.0), 0.0, 255.0) / 255.0;
        }`));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    // The engine can also write fragment depth explicitly (e.g. logarithmic depth).
    // A blit offset measured on raster depth need not apply to that path.
    const explicit = gl.createProgram();
    gl.attachShader(explicit, vertex);
    gl.attachShader(explicit, shader(gl.FRAGMENT_SHADER, 'void main() { gl_FragDepth = gl_FragCoord.z; }'));
    gl.linkProgram(explicit);
    if (!gl.getProgramParameter(explicit, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(explicit));
    const explicitSlope = gl.getUniformLocation(explicit, 'slope');
    gl.useProgram(program);
    gl.disable(gl.DITHER);
    gl.depthFunc(gl.ALWAYS);
    const slope = gl.getUniformLocation(program, 'slope');
    const readDepth = gl.getUniformLocation(program, 'readDepth');
    const check = () => {
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) throw Error('Incomplete depth target ' + status);
    };
    const format = gl.DEPTH24_STENCIL8;
    const dst = gl.createFramebuffer(), tex = gl.createTexture();
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, 4, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    check();

    const src = gl.createFramebuffer(), rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    const counts = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES);
    const results = [];
    for (const samples of new Set([1, ...counts])) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, src);
        if (samples === 1) gl.renderbufferStorage(gl.RENDERBUFFER, format, 4, 4);
        else gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, 4, 4);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, rb);
        check();
        const measure = (x, y, edge = false, writeDepth = false) => {
            gl.bindFramebuffer(gl.FRAMEBUFFER, src);
            gl.bindTexture(gl.TEXTURE_2D, null);
            gl.enable(gl.DEPTH_TEST);
            gl.useProgram(writeDepth ? explicit : program);
            if (!writeDepth) gl.uniform1i(readDepth, 0);
            gl.uniform2f(writeDepth ? explicitSlope : slope, x, y);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            // Simulate a silhouette beside the measured pixel, without altering the pixel itself.
            if (edge) {
                gl.enable(gl.SCISSOR_TEST);
                gl.scissor(2, 0, 2, 4);
                gl.clear(gl.DEPTH_BUFFER_BIT);
                gl.disable(gl.SCISSOR_TEST);
            }
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst);
            gl.blitFramebuffer(0, 0, 4, 4, 0, 0, 4, 4, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.disable(gl.DEPTH_TEST);
            gl.useProgram(program);
            gl.uniform1i(readDepth, 1);
            gl.uniform2f(slope, 0, 0);
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            const bytes = new Uint8Array(12);
            gl.readPixels(0, 1, 3, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
            const error = gl.getError();
            if (error || gl.isContextLost()) throw Error('Depth read failed ' + error);
            return [0, 4, 8].map(i => (bytes[i] * 256 + bytes[i + 1]) / 65535);
        };

        // One pixel along a unit slope spans 1/4 of window depth. At (1,1)
        // the pixel centre is half a pixel below and left of the viewport centre.
        const fit = writeDepth => {
            const residual = (x, y) => 4 * measure(x, y, false, writeDepth)[1] - 2 + 0.5 * (x + y);
            const dx = residual(1, 0), dy = residual(0, 1);
            const errors = [[0, 0], [-1, 0], [0, -1], [.5, .5], [-.5, -.5], [.25, -.75], [-.75, .25]]
                .map(([x, y]) => Math.abs(residual(x, y) - x * dx - y * dy));
            const maxError = Math.max(...errors);
            const fixed = maxError < 0.001 && Math.max(Math.abs(dx), Math.abs(dy)) <= 0.501;
            if (samples === 1 && (!fixed || Math.max(Math.abs(dx), Math.abs(dy)) > 0.001))
                throw Error('Single-sample reference is not centred');
            if (!fixed) return { offset: null, maxError };

            const [left, middle, right] = measure(1, 0, true, writeDepth);
            if (right !== 1 || Math.abs(middle - left - 0.25) > 0.001) throw Error('Invalid depth step');
            // Depth error when moving the sample back to the pixel centre with
            // the slope across the silhouette versus the slope on the same face.
            const edgeError = delta => Math.abs(middle - dx * delta - 0.375);
            const edge = { across: edgeError(right - middle), inward: edgeError(middle - left) };
            if (edge.inward > 0.001) throw Error('Same-face slope did not recover centre depth');
            return { offset: [dx, dy], maxError, edge };
        };
        results.push({ samples, raster: fit(false), explicit: fit(true) });
    }
    return { renderer, results };
}

const drivers = process.argv.slice(2);
for (const driver of drivers.length ? drivers : ['default']) {
    const args = ['--enable-webgl', '--ignore-gpu-blocklist'];
    if (driver !== 'default') args.push('--use-angle=' + driver);
    if (driver === 'swiftshader') args.push('--enable-unsafe-swiftshader');
    const browser = await chromium.launch({ channel: 'chromium', headless: true, args });
    try {
        const page = await browser.newPage();
        console.log(JSON.stringify({ driver, ...await page.evaluate(probe) },
            (_, value) => typeof value === 'number' ? Number(value.toFixed(6)) : value));
    } finally {
        await browser.close();
    }
}
