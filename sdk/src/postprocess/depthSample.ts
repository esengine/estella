// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { awaitReadback, READBACK_FAILED, READBACK_READY } from '../render/readback';
import type { ESEngineModule } from '../wasm';

type Offset = readonly [number, number];
const centre: Offset = [0, 0];
const devices = new WeakMap<WebGL2RenderingContext, { generation: number; offsets: Map<number, Offset> }>();

/** Six unit-square ramps: +X, -X, +Y, -Y and two diagonals. A min-depth blit
 * changes samples with slope and must not be treated as a fixed displacement. */
export function fitDepthSample(z: number[]): Offset {
    const [x, y] = [z[0] - 0.5, z[2] - 0.5];
    const predicted = [x, -x, y, -y, (x + y) / 2, (x - y) / 2];
    if (!predicted.every((p, i) => Math.abs(z[i] - 0.5 - p) < 0.001)) return centre;
    return [x, y].every(v => Math.abs(v) < 0.001) ? centre : [x, y];
}

type Host = Pick<ESEngineModule, 'GL' | 'postprocess_effectiveMsaaSamples' | 'renderer_deviceGeneration'>;

/** Only the active WebGL2 scene context. WebGPU has its own nearest-depth resolve.
 * A new device generation may have a different sample pattern on the same canvas. */
export function depthSampleOffset(host: Partial<Host>, requestFrame?: () => void): Offset {
    const gl = host.GL?.currentContext?.GLctx;
    if (!gl || !('texStorage2D' in gl)) return centre;
    const samples = host.postprocess_effectiveMsaaSamples?.() ?? 1;
    if (samples < 2) return centre;
    const generation = host.renderer_deviceGeneration?.() ?? 0;
    let device = devices.get(gl);
    if (device?.generation !== generation) {
        device = { generation, offsets: new Map() };
        devices.set(gl, device);
    }
    const cache = device.offsets;
    const found = cache.get(samples);
    if (found) return found;
    // During calibration render with the existing centre convention. Partial
    // WebGL implementations without asynchronous readback keep that fallback.
    cache.set(samples, centre);
    void measure(gl, samples).then(offset => {
        if (offset === centre || devices.get(gl) !== device || gl.isContextLost()) return;
        cache.set(samples, offset);
        requestFrame?.();
    }, () => { /* Unsupported context. Keep the centre convention. */ });
    return centre;
}

// Neither linking nor reading the six resolved depths should wait on the GPU.
// Only the synchronous draw below borrows the renderer's state.
async function measure(g: WebGL2RenderingContext, samples: number): Promise<Offset> {
    if (!g.fenceSync || !g.isSync || !g.getBufferSubData || !g.clientWaitSync || g.isContextLost()) return centre;
    const restore: (() => void)[] = [];
    try {
        const program = g.createProgram();
        if (!program) return centre;
        restore.push(() => g.deleteProgram(program));
        const attach = (type: number, src: string) => {
            const shader = g.createShader(type);
            if (!shader) return;
            restore.push(() => g.deleteShader(shader));
            g.shaderSource(shader, '#version 300 es\n' + src);
            g.compileShader(shader);
            g.attachShader(program, shader);
        };
        attach(g.VERTEX_SHADER, `
            uniform bool encode;
            const vec2 slopes[6] = vec2[6](vec2(1,0),vec2(-1,0),vec2(0,1),vec2(0,-1),vec2(.5,.5),vec2(.5,-.5));
            void main() {
                if (encode) {
                    gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
                    return;
                }
                int i = gl_VertexID / 6, j = gl_VertexID % 6;
                vec2 p = vec2(j == 1 || j >= 4 ? 1. : -1., j == 2 || j == 3 || j == 5 ? 1. : -1.);
                gl_Position = vec4((2. * float(i) + 1. + p.x) / 6. - 1., p.y, dot(p, slopes[i]), 1.);
            }`);
        attach(g.FRAGMENT_SHADER, `
            precision highp float;
            uniform bool encode;
            uniform highp sampler2D depths;
            out vec4 color;
            void main() {
                float z = encode ? texelFetch(depths, ivec2(gl_FragCoord.xy), 0).r : 0.;
                float bits = floor(z * 65535. + .5);
                color = vec4(floor(bits / 256.), mod(bits, 256.), 0., 255.) / 255.;
            }`);
        g.linkProgram(program);
        const parallel = g.getExtension('KHR_parallel_shader_compile');
        if (parallel && await awaitReadback(() => {
            if (g.isContextLost() || !g.isProgram(program)) return READBACK_FAILED;
            return g.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) ? READBACK_READY : 0;
        }, 10000) !== READBACK_READY) return centre;
        if (!g.getProgramParameter(program, g.LINK_STATUS)) return centre;
        const buffer = g.createBuffer();
        if (!buffer) return centre;
        restore.push(() => g.deleteBuffer(buffer));
        const fence = drawRamps(g, program, samples, buffer);
        if (!fence) return centre;
        restore.push(() => g.deleteSync(fence));
        g.flush();
        const status = await awaitReadback(() => {
            if (g.isContextLost() || !g.isSync(fence)) return READBACK_FAILED;
            const state = g.clientWaitSync(fence, 0, 0);
            if (state === g.WAIT_FAILED) return READBACK_FAILED;
            return state === g.TIMEOUT_EXPIRED ? 0 : READBACK_READY;
        }, 10000);
        if (status !== READBACK_READY) return centre;
        const bytes = new Uint8Array(24);
        const pack = g.getParameter(g.PIXEL_PACK_BUFFER_BINDING);
        g.bindBuffer(g.PIXEL_PACK_BUFFER, buffer);
        try { g.getBufferSubData(g.PIXEL_PACK_BUFFER, 0, bytes); }
        finally { g.bindBuffer(g.PIXEL_PACK_BUFFER, pack); }
        return fitDepthSample(Array.from({ length: 6 }, (_, i) => (bytes[4 * i] * 256 + bytes[4 * i + 1]) / 65535));
    } finally {
        for (const undo of restore.reverse()) undo();
    }
}

function drawRamps(g: WebGL2RenderingContext, program: WebGLProgram, samples: number, buffer: WebGLBuffer): WebGLSync | null {
    if (g.getParameter(g.TRANSFORM_FEEDBACK_ACTIVE)) return null;
    const restore: (() => void)[] = [];
    const save = (key: number, put: (value: any) => void) => {
        const old = g.getParameter(key);
        restore.push(() => put(old));
    };
    try {
        const src = g.createFramebuffer(), dst = g.createFramebuffer(), rb = g.createRenderbuffer();
        const tex = g.createTexture(), vao = g.createVertexArray();
        restore.push(() => {
            g.deleteFramebuffer(src); g.deleteFramebuffer(dst); g.deleteRenderbuffer(rb);
            g.deleteTexture(tex); g.deleteVertexArray(vao);
        });
        if (!src || !dst || !rb || !tex || !vao) return null;
        save(g.DRAW_FRAMEBUFFER_BINDING, v => g.bindFramebuffer(g.DRAW_FRAMEBUFFER, v));
        save(g.READ_FRAMEBUFFER_BINDING, v => g.bindFramebuffer(g.READ_FRAMEBUFFER, v));
        save(g.RENDERBUFFER_BINDING, v => g.bindRenderbuffer(g.RENDERBUFFER, v));
        save(g.VERTEX_ARRAY_BINDING, v => g.bindVertexArray(v));
        save(g.CURRENT_PROGRAM, v => g.useProgram(v));
        save(g.VIEWPORT, v => g.viewport(v[0], v[1], v[2], v[3]));
        save(g.DEPTH_WRITEMASK, v => g.depthMask(v));
        save(g.DEPTH_FUNC, v => g.depthFunc(v));
        save(g.DEPTH_RANGE, v => g.depthRange(v[0], v[1]));
        // MRT may use distinct masks and blend enables on the surface attachments.
        const indexed = g.getExtension('OES_draw_buffers_indexed');
        const mask = (r: boolean, green: boolean, b: boolean, a: boolean) => indexed
            ? indexed.colorMaskiOES(0, r, green, b, a) : g.colorMask(r, green, b, a);
        save(g.COLOR_WRITEMASK, v => mask(v[0], v[1], v[2], v[3]));
        if (g.isEnabled(g.BLEND)) {
            restore.push(() => indexed ? indexed.enableiOES(g.BLEND, 0) : g.enable(g.BLEND));
            if (indexed) indexed.disableiOES(g.BLEND, 0);
            else g.disable(g.BLEND);
        }
        save(g.ACTIVE_TEXTURE, v => g.activeTexture(v));
        g.activeTexture(g.TEXTURE0);
        save(g.TEXTURE_BINDING_2D, v => g.bindTexture(g.TEXTURE_2D, v));
        save(g.SAMPLER_BINDING, v => g.bindSampler(0, v));
        for (const cap of [g.CULL_FACE, g.SCISSOR_TEST, g.STENCIL_TEST, g.DITHER, g.DEPTH_TEST,
            g.SAMPLE_ALPHA_TO_COVERAGE, g.SAMPLE_COVERAGE, g.POLYGON_OFFSET_FILL, g.RASTERIZER_DISCARD]) {
            const enabled = g.isEnabled(cap);
            restore.push(() => enabled ? g.enable(cap) : g.disable(cap));
            if (enabled) g.disable(cap);
        }
        g.useProgram(program);
        g.bindVertexArray(vao);
        g.viewport(0, 0, 6, 1);
        g.bindSampler(0, null);
        g.bindTexture(g.TEXTURE_2D, null);
        g.bindFramebuffer(g.FRAMEBUFFER, src);
        g.bindRenderbuffer(g.RENDERBUFFER, rb);
        g.renderbufferStorageMultisample(g.RENDERBUFFER, samples, g.DEPTH24_STENCIL8, 6, 1);
        g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, rb);
        if (g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) return null;
        g.enable(g.DEPTH_TEST);
        g.depthRange(0, 1);
        g.depthMask(true);
        g.depthFunc(g.ALWAYS);
        g.drawArrays(g.TRIANGLES, 0, 36);
        g.bindFramebuffer(g.DRAW_FRAMEBUFFER, dst);
        g.bindTexture(g.TEXTURE_2D, tex);
        g.texStorage2D(g.TEXTURE_2D, 1, g.DEPTH24_STENCIL8, 6, 1);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
        g.framebufferTexture2D(g.DRAW_FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.TEXTURE_2D, tex, 0);
        if (g.checkFramebufferStatus(g.DRAW_FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) return null;
        g.blitFramebuffer(0, 0, 6, 1, 0, 0, 6, 1, g.DEPTH_BUFFER_BIT, g.NEAREST);
        g.bindFramebuffer(g.FRAMEBUFFER, src);
        g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, null);
        g.renderbufferStorage(g.RENDERBUFFER, g.RGBA8, 6, 1);
        g.framebufferRenderbuffer(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.RENDERBUFFER, rb);
        if (g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) return null;
        g.disable(g.DEPTH_TEST);
        mask(true, true, true, true);
        g.uniform1i(g.getUniformLocation(program, 'encode'), 1);
        g.drawArrays(g.TRIANGLES, 0, 3);
        save(g.PIXEL_PACK_BUFFER_BINDING, v => g.bindBuffer(g.PIXEL_PACK_BUFFER, v));
        g.bindBuffer(g.PIXEL_PACK_BUFFER, buffer);
        g.bufferData(g.PIXEL_PACK_BUFFER, 24, g.STREAM_READ);
        for (const key of [g.PACK_ROW_LENGTH, g.PACK_SKIP_PIXELS, g.PACK_SKIP_ROWS]) {
            save(key, v => g.pixelStorei(key, v));
            g.pixelStorei(key, 0);
        }
        g.readPixels(0, 0, 6, 1, g.RGBA, g.UNSIGNED_BYTE, 0);
        return g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE, 0);
    } finally {
        for (const undo of restore.reverse()) undo();
    }
}
