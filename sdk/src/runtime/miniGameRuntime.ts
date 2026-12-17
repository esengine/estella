// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    miniGameRuntime.ts
 * @brief   Boot for the mini-game platform family (WeChat, Douyin, or a vendor a game brings).
 *
 * Written against the platform seam, never a vendor global, so a new vendor boots on this
 * file unchanged; the per-vendor divergence lives in the adapter's `instantiateWasm`.
 */

import { createWebApp } from './webAppFactory';
import type { RenderOptions } from '../app/renderOptions';
import { bootPercent, bootSink, type BootStage } from './bootStages';
import { markIdentDone, playIdent, type IdentRun } from './ident';
import type { ESEngineModule } from '../wasm';
import { initRuntime } from './runtimeLoader';
import { instantiateWasmModule } from '../wasm/instantiateModule';
import { runGameStartup, type GameStartup } from './gameStartup';
import { runtimeProjectSettings, type RuntimeProjectSettings } from './projectSettings';
import { applyBuildRuntimeConfig, type RuntimeBuildConfig } from '../defaults';
import { getPlatform, platformInstantiateWasm } from '../platform';
import { MiniGamePlatformAdapter } from '../platform/minigame';
import {
    loadPackagedAssetIndex, createPackagedAssetSource, applyAssetRefResolvers,
    registerPackagedSideModules, glContextAttributes, packagedAppOptions, loadPackagedSceneList, startPackagedRendering,
} from './packagedRuntime';
import { createMiniGameSideModuleHost, type MiniGameSideModuleFactories, type MiniGameSideModuleBinary } from '../sideModules';
import { startDebugChannel } from './debugChannelHook';
import type { DebugChannelConfig } from './debugChannelProtocol';
import type { PackagedGameConfig } from './packagedRuntime';
import { log } from '../util/logger';
import { Schedule, defineSystem } from '../ecs/system';
import type { App, Plugin } from '../app/app';

/**
 * WebGL1 extensions WebGL2 made core, withheld as the spec requires. Emscripten swaps in any
 * that answers, and vivo's WebGL2 answers OES_vertex_array_object, then hangs on createVertexArray.
 */
const CORE_IN_WEBGL2 = new Set(['OES_vertex_array_object', 'ANGLE_instanced_arrays', 'WEBGL_draw_buffers']);

export function hideCoreExtensions(gl: WebGLRenderingContext): void {
    const getExtension = gl.getExtension.bind(gl);
    (gl as { getExtension: (name: string) => unknown }).getExtension =
        (name: string) => (CORE_IN_WEBGL2.has(name) ? null : getExtension(name));
}

/** A mini-game console prints a thrown object as `[object Object]`, so it is made into text here. */
function describeError(e: unknown): string {
    if (e instanceof Error) return `${e.name}: ${e.message}`;
    if (e && typeof e === 'object') {
        const o = e as { message?: unknown; errMsg?: unknown };
        if (typeof o.message === 'string') return o.message;
        if (typeof o.errMsg === 'string') return o.errMsg;
        try { return JSON.stringify(e); } catch { /* fall through */ }
    }
    return String(e);
}

// =============================================================================
// Public API
// =============================================================================

export interface MiniGameRuntimeConfig extends RenderOptions, RuntimeProjectSettings {
    /** Reuse the bundled project's registrations on each start. */
    projectPlugin?: Plugin;
    engineFactory: (opts: unknown) => Promise<ESEngineModule>;
    /** Package-relative path of the engine wasm; the exporter passes the twin of the glue it shipped. */
    engineWasmPath: string;
    ident?: boolean;
    /** How long the intro plays, in ms. */
    identMs?: number;
    /** One loading line in place of the English stage labels. */
    loadingText?: string;
    sceneNames: string[];
    /** Package-relative files indexed by logical scene name. */
    sceneFiles?: readonly { name: string; path: string }[];
    firstScene: string;
    runtimeConfig?: RuntimeBuildConfig;
    /** id → emscripten factory (`require('./wasm/<file>.js')`), exactly the modules the scene needs;
     *  read through {@link createMiniGameSideModuleHost}. */
    sideModuleFactories?: MiniGameSideModuleFactories;
    /** Suffix the export staged those binaries under (e.g. `.wasm.br`). Declared, not guessed: the package has one binary per module. */
    sideModuleSuffix?: string;
    /** Binary locations that differ from wasm/<file> plus the default suffix. */
    sideModuleBinaries?: Readonly<Record<string, MiniGameSideModuleBinary>>;
    /**
     * Where the binaries of staged project modules (`.esengine/modules/<id>/`) sit. A factory is only the glue;
     * a mini-game instantiates from a package path. Built-in ids need no entry.
     */
    sideModules?: Array<{ id: string; file: string; globalName?: string }>;
    /** Paths of the AOT-compiled twins this build staged. Paths, not bytes: WXWebAssembly compiles only package files. */
    aot?: PackagedGameConfig['aot'];
    debugChannel?: DebugChannelConfig;
    /** The CDN root remote groups resolve against, and the key an applied update is stored under. */
    hotUpdate?: PackagedGameConfig['hotUpdate'];
}

/**
 * The host's loading indicator, driven by the shared boot stages; the only progress surface, since the canvas is the GL
 * surface. Every call is optional: a boot never fails on its indicator.
 */
export function hostProgress(global: {
    showLoading?: (o: { title: string; mask?: boolean; complete?: () => void }) => void;
    hideLoading?: () => void;
}, text?: string) {
    const done: BootStage[] = [];
    let finished = false;
    const hide = (): void => {
        try { global.hideLoading?.(); } catch { /* as above */ }
    };
    const say = (): void => {
        try {
            global.showLoading?.({
                title: `${text ? `${text} ` : ''}${bootPercent(done)}%`,
                mask: true,
                complete: () => { if (finished) hide(); },
            });
        } catch { /* an indicator must not take the boot down with it */ }
    };
    say();
    return {
        reach(stage: BootStage): void {
            if (finished || done.includes(stage)) return;
            done.push(stage);
            say();
        },
        /** Some hosts apply a queued show after the hide. Dismiss each show that
         *  reports completion after boot ends, independently of earlier calls. */
        finish(): void {
            if (finished) return;
            finished = true;
            hide();
        },
    };
}

/** What a WeChat EmscriptenGLX context carries. */
export interface GlxContext { isWebGL2: boolean; platform: number; ctxid: number }
export type GlxModule = { ccall(name: string, ret: string | null, args: string[], values: unknown[]): unknown; wxContextGlobal?: GlxContext };

type ContextEvents = {
    addEventListener?(type: string, listener: (event: { preventDefault?(): void }) => void): void;
    removeEventListener?(type: string, listener: (event: { preventDefault?(): void }) => void): void;
};

export interface ScreenIdent extends IdentRun {
    usable(timeoutMs?: number): Promise<void>;
}

export function startIdent(canvas: { width: number; height: number; getContext(type: string, attributes?: unknown): unknown } & ContextEvents, ms?: number): ScreenIdent | null {
    try {
        const gl = canvas.getContext('webgl2', glContextAttributes()) as WebGL2RenderingContext | null;
        if (!gl) return null;
        const host = globalThis as { requestAnimationFrame?: (step: () => void) => unknown };
        const size = (): { width: number; height: number } => ({ width: canvas.width, height: canvas.height });
        const frame = (step: () => void): void => {
            if (typeof host.requestAnimationFrame === 'function') host.requestAnimationFrame(step);
            else setTimeout(step, 16);
        };
        let run = playIdent(gl, size, frame, undefined, ms);
        if (!run) return null;
        let stopped = false;
        const waiting: (() => void)[] = [];
        const onLost = (event: { preventDefault?(): void }): void => {
            event.preventDefault?.();
            run?.stop();
            run = null;
        };
        const onRestored = (): void => {
            if (!stopped) run = playIdent(gl, size, frame, undefined, ms);
            for (const resolve of waiting.splice(0)) resolve();
        };
        canvas.addEventListener?.('webglcontextlost', onLost);
        canvas.addEventListener?.('webglcontextrestored', onRestored);
        const finished = run.finished;
        return {
            finished,
            usable(timeoutMs = 10_000) {
                if (!gl.isContextLost()) return Promise.resolve();
                return new Promise((resolve) => {
                    waiting.push(resolve);
                    setTimeout(resolve, timeoutMs);
                });
            },
            stop() {
                if (stopped) return;
                stopped = true;
                run?.stop();
                run = null;
                canvas.removeEventListener?.('webglcontextlost', onLost);
                canvas.removeEventListener?.('webglcontextrestored', onRestored);
            },
        };
    } catch {
        return null;
    }
}

/** Starts the linked GLX in the order WeChat's guide gives: whether there is a context, then its buffers and GL state. */
export function startGlx(module: GlxModule, glx: GlxContext | undefined): void {
    module.ccall('glxInit', null, ['bool'], [!!glx]);
    if (!glx || module.wxContextGlobal !== undefined) return;
    module.wxContextGlobal = { ...glx };
    module.ccall('glxInitBufferDataAndGlState', null, ['number', 'number'], [glx.isWebGL2 ? 2 : 1, glx.platform]);
}

export function initMiniGameRuntime(config: MiniGameRuntimeConfig): Promise<void> {
    return runGameStartup(startup => bootMiniGame(config, startup));
}

async function bootMiniGame(config: MiniGameRuntimeConfig, startup: GameStartup): Promise<void> {
    // Before the engine boots, so a boot that fails is still heard by the editor.
    if (config.debugChannel) startDebugChannel(config.debugChannel);
    // Before the app exists, so a plugin that acquires during build finds them.
    registerPackagedSideModules({ sideModules: config.sideModules });
    // The family adapter owns the host global; boot refuses to guess at one.
    const adapter = getPlatform();
    if (!(adapter instanceof MiniGamePlatformAdapter)) {
        throw new Error(
            '[ESEngine] initMiniGameRuntime requires a mini-game platform — call ' +
            'setPlatform(new MiniGamePlatformAdapter(profile)) (or installMiniGamePlatform(profile)) first.',
        );
    }
    const tag = adapter.name;
    const canvas = adapter.createScreenCanvas();
    const ident = config.ident ? startIdent(canvas, config.identMs) : null;
    markIdentDone(ident === null);
    if (ident) {
        try { (adapter.host as { hideLoading?: () => void }).hideLoading?.(); } catch (e) { log.warn(tag, `hideLoading threw: ${String(e)}`); }
    }
    const reached: BootStage[] = [];
    let booted = false;
    // A start screen of the project's own is told how far the boot is; the host's indicator stays quiet.
    const own = bootSink();
    let toast = hostProgress(ident || own ? {} : adapter.host, config.loadingText);
    const progress = {
        reach(stage: BootStage): void { reached.push(stage); toast.reach(stage); own?.report(bootPercent(reached) / 100); },
        finish(): void { booted = true; toast.finish(); },
    };
    startup.onFailure(() => { progress.finish(); ident?.stop(); });
    if (ident) {
        void ident.finished.then(() => {
            if (booted) return;
            toast = hostProgress(adapter.host, config.loadingText);
            for (const stage of reached) toast.reach(stage);
        });
    }
    progress.reach('config');
    progress.reach('scripts');

    const index = await loadPackagedAssetIndex();
    const { model: manifestModel, catalog } = index;
    progress.reach('manifest');

    const module = await instantiateWasmModule(config.engineFactory, async imports => {
        try { return await platformInstantiateWasm(config.engineWasmPath, imports); }
        catch (error) {
            log.error(tag, `WASM instantiation failed: ${describeError(error)}`);
            throw error;
        }
    }, { canvas });
    const rendererAdopted = startup.onFailure(() => module.shutdownRenderer?.());
    progress.reach('engine');
    if (ident) {
        await ident.finished;
        await ident.usable();
        ident.stop();
    }

    // EmscriptenGLX batches GL calls to the host; used only when both the engine build and the host support it.
    const glxLinked = typeof (module as { _glxInit?: unknown })._glxInit === 'function';
    const hostEnv = (adapter.host as { env?: { isSupportEmscriptenGLX?: boolean } }).env;
    const wantGlx = glxLinked && hostEnv?.isSupportEmscriptenGLX === true;
    const gl = canvas.getContext(wantGlx ? 'wxwebgl2' : 'webgl2', glContextAttributes()) as WebGLRenderingContext | null;
    if (!gl) {
        // The renderer is GLSL ES 3.0; a WebGL1 context would only show a black screen.
        const offersWebGL1 = canvas.getContext('webgl') !== null;
        throw new Error(offersWebGL1
            ? 'This host offers only WebGL1, and the engine renders on WebGL2 — the game cannot start here'
            : 'Failed to create a WebGL2 context');
    }

    const glx = (gl as { emscriptenGLX?: GlxContext }).emscriptenGLX;
    if (glxLinked) startGlx(module as unknown as GlxModule, glx);
    log.info(tag, glx ? 'rendering through EmscriptenGLX' : `rendering through WebGL2${glxLinked ? ' (this host offers no EmscriptenGLX)' : ''}`);

    hideCoreExtensions(gl);
    const glHandle = module.GL.registerContext(gl, {
        majorVersion: 2,
        minorVersion: 0,
        enableExtensionsByDefault: true,
    });
    if (glx) (module as unknown as GlxModule).ccall('glxUpdateContextId', 'number', ['number'], [glx.ctxid]);

    const app = startup.createApp(() => createWebApp(module, {
        renderSurface: { kind: 'gl-context', handle: glHandle, glx: glx !== undefined },
        ...packagedAppOptions(config),
        getViewportSize: () => ({
            width: canvas.width,
            height: canvas.height,
        }),
        sideModules: config.sideModuleFactories
            ? createMiniGameSideModuleHost(config.sideModuleFactories, config.sideModuleSuffix, config.sideModuleBinaries)
            : undefined,
        ownsSideModules: true,
    }));
    rendererAdopted();

    if (config.runtimeConfig) {
        applyBuildRuntimeConfig(app, config.runtimeConfig);
    }

    const source = createPackagedAssetSource(index);
    applyAssetRefResolvers(app, source.resolveRef!);

    const sceneFiles = config.sceneFiles ?? config.sceneNames.map(name => ({ name, path: `scenes/${name}.json` }));
    const selection = await loadPackagedSceneList(sceneFiles, index, config.firstScene);

    // The manifest goes through initRuntime, not the pre-init Assets resource, which initRuntime
    // replaces; only then does `Assets.loadGroup` keep working across scene switches.
    progress.reach('assets');
    await initRuntime({
        app,
        projectPlugin: config.projectPlugin,
        module,
        source,
        manifest: manifestModel,
        catalog,
        ...selection,
        ...runtimeProjectSettings(config),
        aspectRatio: canvas.width / canvas.height,
        ...(config.aot ? { aot: config.aot } : {}),
        ...(config.debugChannel ? { debugChannel: config.debugChannel } : {}),
        remoteRoot: config.hotUpdate?.remoteRoot,
        persistUpdateKey: config.hotUpdate?.persistUpdateKey,
    });

    await startPackagedRendering(app, config, tag);

    progress.reach('ready');
    // Before run(), which may hand control to the engine's loop and not return.
    progress.finish();
    own?.done();
    reportFirstFrame(app, adapter.host as { launchSuccess?: () => void });
    if (ident) {
        const drawn = countDraws(gl);
        startup.onFailure(() => drawn.release());
        let seen = 0, frames = 0;
        const off = app.onFrameEnd(() => {
            if (drawn.count === seen) return;
            seen = drawn.count;
            if (++frames < 3) return;
            off();
            drawn.release();
            markIdentDone(true);
        });
    }
    await app.run();
}

const DRAWS = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'blitFramebuffer'] as const;

export function countDraws(gl: object): { readonly count: number; release(): void } {
    const target = gl as Record<string, unknown>;
    const own = new Map<string, unknown>();
    const counter = {
        count: 0,
        release(): void {
            for (const name of DRAWS) {
                if (own.has(name)) target[name] = own.get(name);
                else delete target[name];
            }
        },
    };
    for (const name of DRAWS) {
        const original = target[name];
        if (typeof original !== 'function') continue;
        if (Object.prototype.hasOwnProperty.call(target, name)) own.set(name, original);
        target[name] = (...args: unknown[]): unknown => {
            counter.count++;
            return (original as (...a: unknown[]) => unknown).apply(gl, args);
        };
    }
    return counter;
}

/**
 * Tells the host the first screen rendered, once, at the end of the first frame. Bilibili's review
 * requires `bl.launchSuccess`; hosts without such a call are skipped.
 */
export function reportFirstFrame(app: Pick<App, 'addSystemToSchedule'>, host: { launchSuccess?: () => void }): void {
    if (typeof host.launchSuccess !== 'function') return;
    let told = false;
    app.addSystemToSchedule(Schedule.Last, defineSystem([], () => {
        if (told) return;
        told = true;
        try { host.launchSuccess!(); } catch (e) { log.warn('runtime', `launchSuccess threw: ${String(e)}`); }
    }, { name: 'ReportFirstFrame' }));
}
