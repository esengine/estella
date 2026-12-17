// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    playableHost.ts
 * @brief   The exported playable ad's host: the whole game in one self-contained .html, nothing fetched.
 *
 * The engine glue, wasm, assets and scenes arrive as inlined globals; the glue (ESM) runs as a blob module. Boots the
 * same shipping runtime as the web build via initPlayableRuntime.
 */
import { instantiateWasmModule, runGameStartup, type GameStartup } from 'esengine';
import type { ModelBakesFile } from '../modeling/loadBakeFile';
import { attachModelBakes, createModelBakes, sizeLimit, type ModelBakes } from './modelBakes';
import {
  Assets, createWebApp, setEditorMode, setPlayMode, initPlayableRuntime, createEmbeddedSideModuleHost,
  packagedAppOptions, packagedRuntimeInit, glContextAttributes,
} from 'esengine';
import type { SceneData, EmbeddedSideModuleRegistry, EmbeddedSideModuleEntry } from 'esengine';
import type { ESEngineModule as EngineModule } from 'esengine/wasm';
import type { PackagedRuntimeFields } from '../project/runtimeConfig';
import { inflateRaw } from './inflate';
import { canvasSurfaceSize, watchCanvasSurface } from './canvasSurface';
import { attachSplash, showBootError } from '../export/splash';

type EngineFactory = (opts?: Record<string, unknown>) => Promise<EngineModule>;
// Inlined by exportPlayable as <script> globals, kept out of the bundle so the large
// blobs are not parsed as code. Each payload is raw-deflated, then base64.
interface PackedBytes { z: string; n: number }
declare const __ENGINE_GLUE__: PackedBytes;
declare const __ENGINE_WASM__: PackedBytes;
declare const __SIDE_MODULES__: Record<string, { glue: PackedBytes; wasm: PackedBytes }>;
declare const __GAME_ASSETS__: Record<string, string | (PackedBytes & { m: string })>;
declare const __GAME_PATHMAP__: Record<string, string>;
/** Texture import settings of what is inlined; absent with none and in older exports. */
declare const __GAME_MANIFEST__: Parameters<typeof initPlayableRuntime>[0]['manifest'];
/** Atlas frame placements; absent without atlases and in older exports. */
declare const __GAME_CATALOG__: Parameters<typeof initPlayableRuntime>[0]['catalog'];
declare const __GAME_SCENES__: PackedBytes;
declare const __GAME_FIRST__: string;
declare const __GAME_READY__: 'after-ident' | undefined;
declare const __GAME_MODEL_BAKES__: PackedBytes | undefined;
declare const __GAME_BAKE_WORKER__: PackedBytes | undefined;
/** The project's settings in game.config.json's shape, as one global so a new setting needs no new name.
 *  Absent fields are their defaults. */
declare const __GAME_RUNTIME__: PackagedRuntimeFields;

/** Splash weights per stage: nothing is fetched, and nearly all of the wait is the scene's assets. */
const PLAYABLE_WEIGHTS = { config: 1, scripts: 1, manifest: 1, scene: 1, engine: 8, app: 6, assets: 80, ready: 2 } as const;
/** Shares of the assets stage for loading and shader compiling; the rest is the world being prepared. */
const LOAD_SHARE = 0.3, COMPILE_SHARE = 0.25;
/** Time for the uncounted loading stretch to cover about two thirds of its share. */
const LOAD_EASE_MS = 5000;

function decodeBase64(b64: string): Uint8Array {
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let raw = '';
  for (let at = 0; at < bytes.length; at += 32768) raw += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(raw);
}

function inlinedAssets(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(__GAME_ASSETS__)) out[key] = typeof value === 'string' ? value : `data:${value.m};base64,${encodeBase64(unpack(value))}`;
  return out;
}

function unpack(p: PackedBytes): Uint8Array {
  return inflateRaw(decodeBase64(p.z), p.n);
}

const unpackText = (p: PackedBytes): string => new TextDecoder().decode(unpack(p));

/**
 * The inlined side-module registry, each decoded on first use: the export carries what the content could reach,
 * which a run may never touch (basis alone is 1 MB before deflating).
 */
function unpackSideModules(): EmbeddedSideModuleRegistry {
  if (typeof __SIDE_MODULES__ === 'undefined') return {};
  const registry: Record<string, EmbeddedSideModuleEntry> = {};
  for (const [id, packed] of Object.entries(__SIDE_MODULES__)) {
    Object.defineProperty(registry, id, {
      enumerable: true,
      configurable: true,
      get(): EmbeddedSideModuleEntry {
        const entry = { glue: unpackText(packed.glue), wasm: unpack(packed.wasm) };
        // Overwrite the getter, so acquiring a module twice inflates it once.
        Object.defineProperty(registry, id, { value: entry, enumerable: true, configurable: true });
        return entry;
      },
    });
  }
  return registry as EmbeddedSideModuleRegistry;
}

async function boot(startup: GameStartup): Promise<void> {
  // Older exports carry no settings global.
  const runtimeConfig: PackagedRuntimeFields =
    typeof __GAME_RUNTIME__ !== 'undefined' ? __GAME_RUNTIME__ : {};
  // Nothing is fetched, so the stages a web build spends on the network are passed at once.
  const splash = attachSplash(document, PLAYABLE_WEIGHTS);
  for (const stage of ['config', 'scripts', 'manifest', 'scene'] as const) splash.reach(stage);
  // Paint the splash before inflating and compiling the engine holds this thread.
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const resize = (): void => {
    const { width, height } = canvasSurfaceSize(canvas);
    canvas.width = width;
    canvas.height = height;
  };
  const stopResize = watchCanvasSurface(canvas, resize);
  const resizeAdopted = startup.onFailure(stopResize);
  resize();

  if (!__ENGINE_GLUE__?.n || !__ENGINE_WASM__?.n) throw new Error('Engine runtime not inlined — re-export the playable.');
  const blobUrl = URL.createObjectURL(new Blob([unpackText(__ENGINE_GLUE__)], { type: 'text/javascript' }));
  const revokeGlue = () => URL.revokeObjectURL(blobUrl);
  const glueAdopted = startup.onFailure(revokeGlue);
  const { default: createEngine } = (await import(/* @vite-ignore */ blobUrl)) as { default: EngineFactory };
  const wasmBytes = unpack(__ENGINE_WASM__);
  const module = await instantiateWasmModule(createEngine,
    imports => WebAssembly.instantiate(wasmBytes.buffer as ArrayBuffer, imports), { canvas });
  const rendererAdopted = startup.onFailure(() => module.shutdownRenderer?.());

  splash.reach('engine');

  // ?headless preserves the drawing buffer: readPixels after a composite otherwise reads
  // an undefined buffer, and a working playable captures as pure black.
  const headless = new URLSearchParams(location.search).has('headless');
  const gl = canvas.getContext('webgl2', glContextAttributes(headless)) as WebGL2RenderingContext | null;
  if (!gl) throw new Error('WebGL2 is not available.');
  const glHandle = module.GL.registerContext(gl, { majorVersion: 2, minorVersion: 0, enableExtensionsByDefault: true });

  const app = startup.createApp(() => createWebApp(module, {
    renderSurface: { kind: 'gl-context', handle: glHandle },
    ...packagedAppOptions(runtimeConfig),
    getViewportSize: () => ({ width: canvas.width, height: canvas.height }),
    // Unpacked here rather than in the SDK: the transport is this page's business.
    sideModules: createEmbeddedSideModuleHost(unpackSideModules()),
    ownsSideModules: true,
  }));
  rendererAdopted();
  app.signal.addEventListener('abort', stopResize, { once: true });
  app.signal.addEventListener('abort', revokeGlue, { once: true });
  resizeAdopted();
  glueAdopted();
  setEditorMode(false);
  setPlayMode(true);
  splash.reach('app');
  splash.busy();

  // The cooked web host's capture hook: reading the framebuffer is the only way to tell
  // a playable that renders from one that boots and draws nothing.
  if (headless) {
    const playable = {
      capture(): { width: number; height: number; rgba: Uint8Array } {
        const w = canvas.width, h = canvas.height;
        const rgba = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        return { width: w, height: h, rgba };
      },
    };
    const probe = window as unknown as { __estellaPlayable?: unknown };
    probe.__estellaPlayable = playable;
    app.signal.addEventListener('abort', () => { if (probe.__estellaPlayable === playable) delete probe.__estellaPlayable; }, { once: true });
  }

  // Loading is one runtime call with no count, so the bar eases toward its share by the clock.
  // Shaders and world-making are counted against the most seen pending at once.
  const loadStarted = performance.now();
  const loading = setInterval(() => {
    splash.within('assets', LOAD_SHARE * (1 - Math.exp(-(performance.now() - loadStarted) / LOAD_EASE_MS)));
  }, 200);
  startup.onFailure(() => clearInterval(loading));
  let mostCompiling = 0, mostMaking = 0;
  const warming = (pending: number, making: number): void => {
    clearInterval(loading);
    mostCompiling = Math.max(mostCompiling, pending);
    mostMaking = Math.max(mostMaking, making);
    const compiled = mostCompiling > 0 ? 1 - pending / mostCompiling : 1;
    const made = mostMaking > 0 ? 1 - making / mostMaking : 1;
    splash.within('assets', LOAD_SHARE + COMPILE_SHARE * compiled + (1 - LOAD_SHARE - COMPILE_SHARE) * made);
    splash.busy();
  };
  let bakes: ModelBakes | null = null;
  if (typeof __GAME_MODEL_BAKES__ !== 'undefined' && typeof __GAME_BAKE_WORKER__ !== 'undefined' && __GAME_MODEL_BAKES__ && __GAME_BAKE_WORKER__) {
    const worker = URL.createObjectURL(new Blob([unpack(__GAME_BAKE_WORKER__) as BlobPart], { type: 'text/javascript' }));
    app.signal.addEventListener('abort', () => URL.revokeObjectURL(worker), { once: true });
    bakes = createModelBakes(JSON.parse(unpackText(__GAME_MODEL_BAKES__)) as ModelBakesFile, worker, sizeLimit(location.search), navigator.hardwareConcurrency || 4);
    attachModelBakes(app.signal, bakes);
    bakes.refreshWith(async (path) => {
      const assets = app.getResource(Assets);
      const texture = assets.getTexture(path);
      if (texture) await assets.resizeTexture(texture.handle, 0);
    });
  }
  const served = bakes;
  await initPlayableRuntime({
    app,
    module,
    canvas,
    assets: inlinedAssets(),
    ...(served ? { serve: (source) => served.serve(source) } : {}),
    assetPathMap: typeof __GAME_PATHMAP__ !== 'undefined' ? __GAME_PATHMAP__ : undefined,
    manifest: typeof __GAME_MANIFEST__ !== 'undefined' ? __GAME_MANIFEST__ : undefined,
    catalog: typeof __GAME_CATALOG__ !== 'undefined' ? __GAME_CATALOG__ : undefined,
    scenes: JSON.parse(unpackText(__GAME_SCENES__)) as Array<{ name: string; data: SceneData }>,
    firstScene: __GAME_FIRST__,
    quality: runtimeConfig.quality,
    // The web host's warm-up condition.
    ...(runtimeConfig.quality?.asyncShaderCompile && runtimeConfig.quality.prewarmShaders
      ? { prewarmShaders: { timeoutMs: runtimeConfig.quality.prewarmTimeoutMs, onProgress: warming } } : {}),
    onBeforeRun: () => { clearInterval(loading); splash.reach('assets'); splash.reach('ready'); splash.done(); },
    ...(typeof __GAME_READY__ !== 'undefined' && __GAME_READY__ === 'after-ident' ? { readyAfter: splash.gone() } : {}),
    ...packagedRuntimeInit(runtimeConfig),
  });
}

runGameStartup(boot).catch((err) => {
  console.error('[playable] boot failed', err);
  showBootError(err);
});
