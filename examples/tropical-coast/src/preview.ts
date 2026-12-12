// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { type App, BakesRes, pendingShaders, Quality, Renderer, TerrainsRes, WatersRes } from 'esengine';

// Only the opt-in offline host owns this clock. In the editor, the game and
// the headless test driver, Estella's normal frame source remains in control.
export function previewClock(app: App): () => boolean {
    if (typeof window === 'undefined' || window.parent === window || window.name !== 'estella-coast-preview') {
        return () => false;
    }
    const send = (data: unknown) => window.parent.postMessage(data, '*');
    window.addEventListener('keydown', e => {
        if (e.key === 'Escape') send('coast:stop');
    }, { capture: true, signal: app.signal });
    window.addEventListener('webglcontextlost', fail, { capture: true, signal: app.signal });
    let waiting = true, stable = 0, phase = '';
    let ticket = 0, timer = 0, last = -Infinity, draws = 0;
    let gl: WebGL2RenderingContext | null = null, fence: WebGLSync | null = null;
    let compiling = 0;
    function progress(message: string) {
        if (!waiting || message === phase) return;
        phase = message;
        send({ type: 'coast:phase', message });
    }
    function fail() {
        ++ticket;
        window.clearTimeout(timer);
        send('coast:error');
    }
    function gpuReady(): boolean {
        if (!gl || !fence) return !Renderer.framePending();
        const result = gl.clientWaitSync(fence, 0, 0);
        if (result === gl.TIMEOUT_EXPIRED) return false;
        gl.deleteSync(fence);
        fence = null;
        if (result === gl.WAIT_FAILED) { fail(); return false; }
        return true;
    }
    function loading(now: number): boolean {
        const jobs = app.hasResource(BakesRes) ? app.getResource(BakesRes) : null;
        const waters = app.hasResource(WatersRes) ? app.getResource(WatersRes) : null;
        const ground = app.hasResource(TerrainsRes) && app.getResource(TerrainsRes).preparing;
        if (jobs?.active.length) {
            const water = jobs.active.find(job => job.label === 'Baking the water');
            progress(water ? '计算岸线与水深 ' + Math.floor(water.progress * 100) + '%' : '准备海床和植被');
            // Continue CPU jobs even while the GPU is working. A real draw
            // still has to publish materials and consume completed jobs.
            jobs.advanceJobs(5);
            // An active water bake publishes its result on a later frame.
            // Give slow devices time to compute it without repeatedly drawing
            // the entire coast. Periodically pump any other scene work.
            if (water && draws >= (ground ? 5 : 3) && now - last < 12000) return true;
        } else if (compiling) progress('编译着色器，剩余 ' + compiling + ' 个');
        else progress(waters && !waters.empty ? '绘制浪花与反射' : '加载地形与材质');
        const next = draws < 4 ? 67 : waters?.baking && !ground ? 360 : compiling ? 225 : 80;
        return now - last < next;
    }
    app.setFrameSource({
        request(step) {
            const id = ++ticket;
            const poll = () => {
                if (id !== ticket || app.signal.aborted) return;
                if (document.hidden) { send('coast:stop'); return; }
                const now = performance.now();
                if ((waiting && loading(now)) || !gpuReady() || now - last < 1000 / 30) {
                    if (id === ticket) timer = window.setTimeout(poll, waiting ? 14 : 5);
                    return;
                }
                last = now;
                step(now);
            };
            timer = window.setTimeout(poll, 4);
            return id;
        },
        cancel(id) {
            if (id === ticket) { ++ticket; window.clearTimeout(timer); }
        },
    });
    app.onFrameEnd(() => {
        draws++;
        if (!gl && draws === 1) gl = document.querySelector('canvas')?.getContext('webgl2') ?? null;
        if (gl) {
            if (gl.isContextLost()) { fail(); return; }
            fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
            if (!fence) { fail(); return; }
            gl.flush();
        }
        if (!waiting) return;
        const waters = app.hasResource(WatersRes) ? app.getResource(WatersRes) : null;
        const quality = app.hasResource(Quality) ? app.getResource(Quality) : null;
        const preparing = app.hasResource(TerrainsRes) && app.getResource(TerrainsRes).preparing;
        compiling = pendingShaders(app);
        if (!waters || waters.baking || waters.empty || !quality || preparing || compiling ||
            (app.hasResource(BakesRes) && app.getResource(BakesRes).active.length)) {
            stable = 0;
            return;
        }
        if (++stable < 3) return;
        const p = quality.profile;
        if (quality.report().level !== 'high' || !p.waterDisplacement || !p.waterWavelets || !p.waterMirror ||
            !p.waterCaustics || p.waterWaves !== 8 || p.waterReflectionSteps !== 20) { fail(); return; }
        waiting = false;
        send('coast:ready');
    });
    app.signal.addEventListener('abort', () => {
        ++ticket;
        window.clearTimeout(timer);
        if (fence && gl) gl.deleteSync(fence);
        fence = null;
    }, { once: true });
    return () => waiting;
}
