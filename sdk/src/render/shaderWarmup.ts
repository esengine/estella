// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  shaderWarmup.ts
 * @brief Letting the shaders a scene draws with finish compiling before it is shown.
 *
 * With `quality.asyncShaderCompile` a draw whose shader the browser is still compiling is left out, so a scene that opens straight onto its first
 * frame fills in as its shaders are ready. {@link warmShaders} is the other choice: draw the scene's frames out of sight until nothing is
 * compiling any more (behind a loading screen), and open on a complete picture.
 */
import type { App } from '../app/app';
import { engineApi } from '../ecs/bridge/engineApi';
import type { ESEngineModule } from '../wasm';

/** What a warm-up did. */
export interface ShaderWarmup {
    /** Frames drawn out of sight. */
    frames: number;
    /** Milliseconds it took. */
    ms: number;
    /** Shaders still compiling when it stopped: 0 unless it gave up. */
    pending: number;
    /** It stopped because the time was up, not because everything was ready. */
    timedOut: boolean;
    /** A timeout's outstanding shader and scene work, suitable for a host's log. */
    diagnostic?: string;
}

/** @experimental */
export interface ShaderWarmupOptions {
    /** How long to wait for the compiles before giving up and opening anyway. Default 30000. */
    timeoutMs?: number;
    /** Consecutive frames in which nothing was compiling before it counts as done: a frame can ask for a shader the one before did not. Default 3. */
    settleFrames?: number;
    /** Called after each frame with how many shaders are still compiling, and how much the scene's holds say is still to be made. */
    onProgress?: (pending: number, making: number) => void;
}

const holds = new WeakMap<App, Set<() => boolean | number>>();
const warming = new WeakMap<App, number>();

/** @internal Whether the app is drawing hidden startup frames. */
export function isShaderWarming(app: App): boolean {
    return warming.has(app);
}

/**
 * Tells {@link warmShaders} that part of the scene is still being made while `busy` answers true: a ground whose pages are being painted, a field
 * whose cells are being grown. What is made later draws with shaders nothing has asked for yet, and a warm-up that stopped at the first quiet
 * frames opened on a scene that then filled in. A number is how much is left to make (pages, cells: whatever the maker counts in), which
 * a loading screen can show going down; true is one thing of no size. Render on demand also draws while that work is outstanding.
 * Returns what takes the hold away.
 * @experimental
 */
export function holdShaderWarmup(app: App, busy: () => boolean | number): () => void {
    let set = holds.get(app);
    if (!set) holds.set(app, set = new Set());
    set.add(busy);
    return () => { set.delete(busy); };
}

/** @internal How much scene preparation the registered producers still need. */
export function pendingScenePreparation(app: App): number {
    const set = holds.get(app);
    if (!set) return 0;
    let left = 0;
    for (const busy of set) {
        try {
            const n = busy();
            left += n === true ? 1 : typeof n === 'number' && n > 0 ? n : 0;
        } catch { /* a probe that throws holds nothing */ }
    }
    return left;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * How many shaders are still compiling in the background (0 when shaders are not compiled that way).
 * @experimental
 */
export function pendingShaders(source: App | ESEngineModule | null): number {
    const api = source && 'wasmModule' in source ? engineApi(source as App) : (source as ESEngineModule | null);
    return api?.renderer_getPendingShaders?.() ?? 0;
}

/**
 * Waits until no shader is compiling. For a host that asked the engine to ready programs (a scene being prepared) and wants "ready" to be true.
 * @experimental
 */
export function shadersCompiled(module: ESEngineModule | null, timeoutMs = 30000): Promise<boolean> {
    return waitForShaderCompiles(module, timeoutMs);
}

/** @internal Stop polling a renderer once the request that needs it is obsolete. */
export async function waitForShaderCompiles(
    module: ESEngineModule | null, timeoutMs = 30000, isCurrent?: () => boolean,
): Promise<boolean> {
    const start = now();
    while (!isCurrent || isCurrent()) {
        if (!(pendingShaders(module) > 0)) return true;
        if (now() - start > timeoutMs) return false;
        await sleep(8);
    }
    return false;
}

/**
 * Draws the app's frames out of sight until its shaders have finished compiling, so what is shown first is complete.
 *
 * The frames advance the world by a tenth of a millisecond each: they exist to make the renderer ask for the shaders the scene needs (a variant is
 * only asked for when something first draws with it), not to play the game. Meant for a loading screen, before the first visible frame.
 * It also waits for what {@link holdShaderWarmup} says is still being made.
 * @experimental
 */
export async function warmShaders(app: App, options: ShaderWarmupOptions = {}): Promise<ShaderWarmup> {
    const timeoutMs = options.timeoutMs ?? 30000;
    const settle = Math.max(options.settleFrames ?? 3, 1);
    const api = engineApi(app);
    const start = now();
    let frames = 0;
    let quiet = 0;
    let pending = 0;
    let unchanged = 0;
    // Scene holds also apply on hosts that compile shaders synchronously.
    if (!api?.renderer_getPendingShaders && !holds.get(app)?.size) return { frames, ms: 0, pending: 0, timedOut: false };
    warming.set(app, (warming.get(app) ?? 0) + 1);
    try {
        while (quiet < settle) {
            if (app.signal?.aborted) throw app.signal.reason ?? new Error('Shader warm-up cancelled');
            const ms = now() - start;
            if (ms > timeoutMs) {
                pending = pendingShaders(app);
                const left = pendingScenePreparation(app);
                const labels = api?.renderer_getPendingProgramLabels?.().trim();
                const work = `${pending} pending shader(s), ${left} units of scene preparation`;
                const diagnostic = `Startup continued after ${Math.round(ms)} ms of shader warm-up with ${work} remaining.`;
                return { frames, ms, pending, timedOut: true, diagnostic: labels ? `${diagnostic}\n${labels}` : diagnostic };
            }
            await app.stepFrames(1, 1e-4);
            ++frames;
            if (app.signal?.aborted) throw app.signal.reason ?? new Error('Shader warm-up cancelled');
            const previous = pending;
            pending = pendingShaders(app);
            const left = pendingScenePreparation(app);
            options.onProgress?.(pending, left);
            // Quiet is nothing compiling AND nothing still being made that will ask for more.
            quiet = pending === 0 && left === 0 ? quiet + 1 : 0;
            // The browser compiles between tasks. If nothing is being made
            // and the driver has made no progress, polling the queue is enough:
            // drawing the same incomplete scene at 125 Hz competes with it.
            // Probe with another real frame at least every 96 ms, including on
            // backends that advance their queue only at frame boundaries.
            unchanged = left === 0 && pending > 0 && pending === previous ? unchanged + 1 : 0;
            await sleep(8);
            const polls = unchanged > 1 ? 11 : 0;
            for (let i = 0; i < polls && now() - start < timeoutMs && !app.signal?.aborted; i++) {
                if (pendingShaders(app) !== pending || pendingScenePreparation(app) > 0) break;
                await sleep(8);
            }
        }
        return { frames, ms: now() - start, pending: 0, timedOut: false };
    } finally {
        const remaining = (warming.get(app) ?? 1) - 1;
        if (remaining > 0) warming.set(app, remaining);
        else warming.delete(app);
    }
}
