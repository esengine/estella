// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    gameHost.ts
 * @brief   The exported game's runtime host, bundled by exportGame into a self-contained game.js.
 *
 * Boots the same shipping runtime the editor's play realm uses, but loads the scene and asset
 * manifest from the cooked files next to index.html, so the shipped game is what the editor played.
 */
import {
  createWebApp, setEditorMode, setPlayMode, Assets, Ads, extendPlatform, getPlatform,
  indexPackagedManifest, loadPackagedScenes, createPackagedAssetSource, applyAssetRefResolvers, initRuntime,
  HttpBackend, fetchDecodePixels, registerPackagedSideModules,
  packagedAppOptions, startPackagedRendering, packagedRuntimeInit, Transform, SceneManager, UINode,
  acquireWebGPUDevice, CharacterController3D, AnimatorController,
  Animator, TPC_SPEED, TPC_GROUNDED, Particle,
  AnimatorRootMotion, Playthrough, Name,
  worldResidencyReport, worldCellDocumentPath, PostProcess, Renderer, Audio, Camera,
  getComponentRegistry, BakesRes,
  startDebugChannel, glContextAttributes, pendingShaders, getResourceStats, textureRecipeStats, TextureStreamingRes,
  mountVRButton,
} from 'esengine';
import { installDevicePreview } from './devicePreviewClient';
import { canvasSurfaceSize, watchCanvasSurface } from './canvasSurface';
declare const __ESTELLA_LAN_PREVIEW__: boolean;

/**
 * The registry's entry for a component this host only reads, or null where the subsystem is not
 * shipped. Looked up by name: importing it would put its subsystem in every package, for a probe
 * the verifier calls rather than something the game needs.
 */
function optionalDef(name: string): never | null {
  return (getComponentRegistry().get(name) as never | undefined) ?? null;
}

function countOfIn(app: { world: { getEntitiesWithComponents(c: never[]): readonly unknown[] } }, name: string): number {
  const def = optionalDef(name);
  return def === null ? 0 : app.world.getEntitiesWithComponents([def]).length;
}

function optionalEntities(app: { world: { getEntitiesWithComponents(c: never[]): readonly number[] } },
                          name: string): readonly number[] {
  const def = optionalDef(name);
  return def === null ? [] : app.world.getEntitiesWithComponents([def]);
}

function optionalRead(app: { world: { has(e: number, c: never): boolean; get(e: number, c: never): unknown } },
                      entity: number, name: string): Record<string, never> | null {
  const def = optionalDef(name);
  if (def === null || !app.world.has(entity, def)) return null;
  return app.world.get(entity, def) as Record<string, never>;
}
import type {
  SceneData, AddressableManifest, PackagedGameConfig, RenderSurfaceSource,
} from 'esengine';
import type { ESEngineModule } from 'esengine/wasm';
import { attachSplash, showBootError, type Splash } from '../export/splash';
import { instantiateWasmModule, runGameStartup, type GameStartup } from 'esengine';
import type { ModelBakesFile } from '../modeling/loadBakeFile';
import { attachModelBakes, createModelBakes, sizeLimit } from './modelBakes';
import { countedStream, engineDownloadTotal } from './engineDownload';
import { initializePoki, type PokiSdk } from './pokiProfile';
import { initializeCrazyGames, type CrazyGamesSdk } from './crazyGamesProfile';
import { initializeYouTube, type YouTubeSdk } from './youtubeProfile';

/**
 * Fetch the engine binary through a counted stream and hand that same stream to the compiler, so
 * the splash sees the bytes. Re-wrapping the body keeps `instantiateStreaming`; buffering it first
 * would slow down the very download the bar measures.
 */
async function loadEngineWasm(url: string, imports: WebAssembly.Imports, splash: Splash | null, engineBytes?: number) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Engine download failed (${res.status}): ${url}`);
  const total = engineDownloadTotal(res.headers, engineBytes);
  const source = total > 0 && res.body
    ? new Response(countedStream(res.body, total, (f) => splash?.within('engine', f)), {
      headers: { 'content-type': 'application/wasm' },
    })
    : res;
  return WebAssembly.instantiateStreaming(source, imports);
}

async function boot(startup: GameStartup): Promise<void> {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  // Null on a page without one: a boot shows a start screen but never depends on it.
  const splash = attachSplash();
  // With ?headless the build keeps its drawing buffer and exposes a readback, so a
  // driver can prove the shipped runtime rendered the cooked scene.
  const headless = new URLSearchParams(location.search).has('headless');
  let workerResize: ((w: number, h: number) => void) | null = null;
  let surfaceWidth = 1, surfaceHeight = 1;
  const resize = () => {
    ({ width: surfaceWidth, height: surfaceHeight } = canvasSurfaceSize(canvas));
    if (workerResize) workerResize(surfaceWidth, surfaceHeight);
    else { canvas.width = surfaceWidth; canvas.height = surfaceHeight; }
  };
  const stopResize = watchCanvasSurface(canvas, resize);
  const resizeAdopted = startup.onFailure(stopResize);
  resize();

  const cfg = (await (await fetch('./game.config.json')).json()) as PackagedGameConfig;
  splash?.reach('config');
  const youtube = cfg.webChannel === 'youtube'
    ? initializeYouTube((window as unknown as { ytgame?: YouTubeSdk }).ytgame, (message, error) => console.warn(message, error))
    : null;
  if (youtube) {
    startup.onFailure(() => youtube.dispose());
    await youtube.waitActive();
    // A painted loading screen qualifies as the first frame; it precedes cloud loading.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await youtube.waitActive();
    youtube.firstFrameReady();
    await youtube.load();
    const fetchFromHost = getPlatform().fetch.bind(getPlatform());
    extendPlatform({ ...youtube.storage, onAudioMute: youtube.onAudioMute, submitScore: youtube.submitScore,
      fetch: async (url, options) => {
        await youtube.waitActive(); const response = await fetchFromHost(url, options); await youtube.waitActive(); return response;
      },
    });
    document.documentElement.dataset.webSdkReady = String(youtube.provider !== null);
  }
  const poki = cfg.webChannel === 'poki'
    ? await initializePoki((window as unknown as { PokiSDK?: PokiSdk }).PokiSDK, (message, error) => console.warn(message, error))
    : null;
  const crazyGames = cfg.webChannel === 'crazygames'
    ? await initializeCrazyGames((window as unknown as { CrazyGames?: { SDK: CrazyGamesSdk } }).CrazyGames?.SDK, (message, error) => console.warn(message, error), 10000, cfg.leaderboardEncryptionKey)
    : null;
  if (crazyGames) {
    extendPlatform({ ...crazyGames.storage, onAudioMute: crazyGames.onAudioMute, submitScore: crazyGames.submitScore });
    document.documentElement.dataset.webSdkReady = String(crazyGames.provider !== null);
  }
  // Before the engine boots, so a boot that fails is still heard by the editor.
  if (cfg.debugChannel) startDebugChannel(cfg.debugChannel);
  await youtube?.waitActive();

  // The config says whether this build has project scripts, so a load failure is
  // fatal; swallowing it would boot an empty world.
  if (cfg.scripts) {
    const url = new URL(`./${cfg.scripts}`, import.meta.url).href;
    try {
      await import(/* @vite-ignore */ url);
    } catch (err) {
      const cause = err instanceof Error ? err : new Error(String(err));
      // Logged as well as thrown: a rejected boot is observable to automation
      // through either, and only one of them survives a host that awaits this.
      console.error(`[estella] project scripts failed to load (${url})`, cause);
      throw new Error(
        `[estella] startup failed: project scripts "${cfg.scripts}" did not load — ${cause.message}`,
        { cause },
      );
    }
  }
  splash?.reach('scripts');
  // Before anything acquires: makes the project's side modules staged in wasm/ resolvable.
  registerPackagedSideModules(cfg);
  // The same asset index the WeChat and native runtimes read, so every packaged
  // realm shares one asset model.
  const index = indexPackagedManifest(
    (await (await fetch('./asset-manifest.json')).json()) as AddressableManifest,
  );
  splash?.reach('manifest');
  // ?scene=<name> boots that scene instead of the entry, so a conformance harness can
  // drive a fixture in the real package. Unknown names are refused.
  const wanted = new URLSearchParams(location.search).get('scene');
  await youtube?.waitActive();
  const selection = await loadPackagedScenes(cfg, index, '__play', wanted);
  await youtube?.waitActive();

  splash?.reach('scene');
  const wasmBase = new URL('./wasm/', import.meta.url).href; // relative → mount-path agnostic
  // A host with no WebAssembly gets the engine built as plain JavaScript when the
  // build carries it; `?engine=js` forces it, for testing in a browser with wasm.
  const engineAsJs = (typeof WebAssembly === 'undefined'
    || new URLSearchParams(location.search).get('engine') === 'js') && cfg.engineJs === true;
  if (typeof WebAssembly === 'undefined' && !engineAsJs) {
    throw new Error('This browser has no WebAssembly, and this build carries no JavaScript engine '
      + '(Project Settings → Web → "Run without WebAssembly", packaging.platforms.web.engineJs).');
  }
  // A headset takes a WebGL layer from the page's own context, so VR draws on this
  // thread with WebGL2. Headless pins WebGL2 too, which is how VR is checked without one.
  const vr = cfg.vr === true && !engineAsJs;
  if (vr && cfg.threadedRendering === true) console.info('[estella] VR: drawing on the page thread (a headset cannot take a threaded renderer).');
  const threaded = cfg.threadedRendering === true && !vr && !engineAsJs && !headless
    && globalThis.crossOriginIsolated === true
    && typeof SharedArrayBuffer !== 'undefined' && typeof Worker !== 'undefined'
    && typeof canvas.transferControlToOffscreen === 'function';
  const engineName = threaded ? 'esengine-threaded' : 'esengine';
  const { default: createModule } = (await import(
    /* @vite-ignore */ `${wasmBase}${engineAsJs ? 'esengine.asm.js' : engineName + '.js'}`)) as {
    default: (options?: Record<string, unknown>) => Promise<ESEngineModule>;
  };
  if (engineAsJs) console.info('[estella] engine: JavaScript build (no WebAssembly)');
  // The device must exist before the module reads it. `?headless` pins WebGL2 because
  // capture reads the frame through the GL context; `?headless&webgpu` times WebGPU and
  // gives up capture. The JavaScript engine has no WebGPU build.
  if (vr && cfg.renderBackend === 'webgpu') console.info('[estella] VR: drawing with WebGL2 (a headset cannot take WebGPU in this browser yet).');
  const measuresWebGPU = headless && new URLSearchParams(location.search).has('webgpu');
  const wantsWebGPU = (headless ? measuresWebGPU : cfg.renderBackend === 'webgpu') && !vr && !engineAsJs;
  const gpu = await acquireWebGPUDevice(wantsWebGPU && !threaded ? 'webgpu' : 'webgl2',
    (m) => console.error(m));
  if (wantsWebGPU && !threaded && !gpu.device) console.warn(`[estella] WebGPU unavailable (${gpu.reason}) — using WebGL2.`);
  // The GLSL-to-WGSL translator, loaded only when drawing through WebGPU.
  if (gpu.device) {
    const device = gpu.device as { destroy(): void };
    startup.onFailure(() => device.destroy());
    await import('esengine/wgsl');
  }

  const moduleOptions = {
    canvas,
    locateFile: (p: string) => `${wasmBase}${p}`,
    print: (t: string) => console.log(t),
    printErr: (t: string) => console.error(t),
    ...(gpu.device ? { preinitializedWebGPUDevice: gpu.device } : {}),
  };
  const module = engineAsJs ? await createModule(moduleOptions) : await instantiateWasmModule(createModule,
    imports => loadEngineWasm(`${wasmBase}${engineName}.wasm`, imports, splash, threaded ? undefined : cfg.engineBytes), moduleOptions);
  const rendererAdopted = startup.onFailure(() => module.shutdownRenderer?.());

  splash?.reach('engine');

  let gl: WebGL2RenderingContext | null = null;
  let renderSurface: RenderSurfaceSource;
  if (threaded) {
    workerResize = (w, h) => module.renderThread_resizeSurface?.(w, h);
    const kind = await Renderer.prepareThreadedSurface(module, wantsWebGPU ? 'webgpu' : 'webgl2', false, cfg.colorSpace);
    if (kind === 'threaded-webgpu') await import('esengine/wgsl');
    renderSurface = { kind };
  } else if (gpu.device) {
    canvas.id ||= 'canvas';
    renderSurface = { kind: 'webgpu', canvasSelector: `#${canvas.id}` };
  } else {
    gl = canvas.getContext('webgl2', glContextAttributes(headless)) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available.');
    renderSurface = {
      kind: 'gl-context',
      handle: module.GL.registerContext(gl, { majorVersion: 2, minorVersion: 0, enableExtensionsByDefault: true }),
    };
  }

  const app = startup.createApp(() => createWebApp(module, {
    renderSurface,
    ...packagedAppOptions(cfg),
    getViewportSize: () => ({ width: surfaceWidth, height: surfaceHeight }),
    wasmBaseUrl: wasmBase.replace(/\/$/, ''), // SDK appends "/<file>" — no trailing slash
  }));
  rendererAdopted();
  app.signal.addEventListener('abort', stopResize, { once: true });
  resizeAdopted();
  if (poki?.provider) app.getResource(Ads)?.setProvider(poki.provider);
  if (crazyGames?.provider) app.getResource(Ads)?.setProvider(crazyGames.provider);
  if (youtube) app.addPlugin({ name: 'YouTubeHost', build(host) {
    if (youtube.provider) host.getResource(Ads)?.setProvider(youtube.provider);
    let release: (() => void) | null = null;
    const off = youtube.onPause(paused => {
      if (paused && !release) release = host.holdExecution();
      else if (!paused && release) { const finish = release; release = null; finish(); }
    });
    this.cleanup = () => { off(); release?.(); youtube.dispose(); };
  } });
  splash?.reach('app');
  setEditorMode(false);
  setPlayMode(true);

  let markBooted: (() => void) | null = null;
  if (headless) {
    let statsOn = false;
    // A frame source that never fires: a paused game still draws menus, and a driver
    // measuring queue completion needs those draws too. stepFrames ticks directly.
    const parked = { request: () => 0, cancel: () => {} };
    let manualFrames = false;
    const PREWARM_WORDS = 15;
    const PREPARE_WORDS = 11;

    /** The production readying's result words. No key set: that is the oracle's job. */
    const readPrepare = (heap: Uint32Array, ptr: number): Record<string, number> => {
      const o = heap.subarray(ptr >> 2, (ptr >> 2) + PREPARE_WORDS);
      return {
        claimValid: o[0],
        asks: o[1], compiles: o[2], materialAsks: o[3], materialCompiles: o[4],
        digestLo: o[5], digestHi: o[6],
        programEpoch: o[7] + o[8] * 0x100000000,
        deviceGeneration: o[9] + o[10] * 0x100000000,
      };
    };
    /** The oracle's result words. The digest covers both program paths; the device generation
     *  guards the stamp and is never part of the claim itself. */
    const readPrewarm = (heap: Uint32Array, ptr: number): Record<string, number> => {
      const o = heap.subarray(ptr >> 2, (ptr >> 2) + PREWARM_WORDS);
      return {
        asks: o[0], compiles: o[1], uniqueKeys: o[2],
        materialAsks: o[3], materialCompiles: o[4],
        keysLo: o[5], keysHi: o[6], keysLo2: o[7], keysHi2: o[8],
        digestLo: o[9], digestHi: o[10],
        programEpoch: o[11] + o[12] * 0x100000000,
        deviceGeneration: o[13] + o[14] * 0x100000000,
      };
    };

    /**
     * Ready the shader programs a resident cell's meshes will ask for, drawing none of them.
     * Turning the camera would ready them too, but with every other first-sight effect mixed in.
     */
    const prewarmMeshVariants = (cell: string): Record<string, number> => {
      const rows = (worldResidencyReport(app).cellRows ?? {})[cell];
      if (!rows || rows.length === 0) throw new Error(`[estella] no resident cell "${cell}"`);
      const entities = new Uint32Array(rows.map((r) => r.entity));
      const m = module as unknown as {
        _malloc(n: number): number;
        _free(p: number): void;
        HEAPU32: Uint32Array;
        engine_prewarmMeshVariants(registry: unknown, entitiesPtr: number, count: number,
                                   outPtr: number): void;
      };
      const entityPtr = m._malloc(entities.length * 4);
      const outPtr = m._malloc(PREWARM_WORDS * 4);
      try {
        m.HEAPU32.set(entities, entityPtr >> 2);
        // Times the call alone: reading the counts back is the probe's cost, not readiness.
        const began = performance.now();
        m.engine_prewarmMeshVariants(app.world.getCppRegistry(), entityPtr, entities.length,
                                     outPtr);
        const ms = performance.now() - began;
        return { ms, entities: entities.length, ...readPrewarm(m.HEAPU32, outPtr) };
      } finally {
        m._free(entityPtr);
        m._free(outPtr);
      }
    };

    /**
     * The production path: readiness from the cell's document and the assets its preparation
     * decoded, no entity consulted. Comparing it with prewarmMeshVariants checks that suffices.
     */
    const prepareMeshPrograms = async (cell: string): Promise<Record<string, number>> => {
      const path = worldCellDocumentPath(app, cell);
      if (path === undefined) throw new Error(`[estella] no cooked cell "${cell}"`);
      const doc = (await (await fetch(`./${path}`)).json()) as SceneData;
      const assets = app.getResource(Assets);
      // Preparation's own channel, so these are its handles rather than a second decode.
      const resolved = await assets.preloadSceneAssets(doc);
      assets.resolveSceneAssetPaths(doc, resolved);
      const rows: number[] = [];
      for (const entity of doc.entities) {
        const parts = (entity as { components?: Array<{ type: string; data: Record<string, unknown> }> }).components;
        const renderer = parts?.find((c) => c.type === 'MeshRenderer');
        if (!renderer) continue;
        const skin = parts?.find((c) => c.type === 'MeshSkin');
        const joints = (skin?.data.joints as unknown[] | undefined)?.length ?? 0;
        rows.push(Number(renderer.data.mesh) || 0, renderer.data.lit ? 1 : 0,
                  Number(renderer.data.normalMap) || 0, joints,
                  Number(renderer.data.material) || 0);
      }
      const m = module as unknown as {
        _malloc(n: number): number;
        _free(p: number): void;
        HEAPU32: Uint32Array;
        engine_prepareMeshPrograms(rowsPtr: number, count: number, outPtr: number): void;
      };
      const rowsPtr = m._malloc(rows.length * 4);
      const outPtr = m._malloc(PREPARE_WORDS * 4);
      try {
        m.HEAPU32.set(rows, rowsPtr >> 2);
        const began = performance.now();
        m.engine_prepareMeshPrograms(rowsPtr, rows.length / 5, outPtr);
        const ms = performance.now() - began;
        return { ms, entities: rows.length / 5, ...readPrepare(m.HEAPU32, outPtr) };
      } finally {
        m._free(rowsPtr);
        m._free(outPtr);
      }
    };

    const cooked: Record<string, unknown> = {
      /**
       * False until the first scene is in and the boot (and any shader warm-up) has finished. A
       * driver that measures waits for this; stepping in a tight loop without yielding keeps the
       * boot from ever finishing.
       */
      booted: false,
      /** Programs still compiling in the background; draws that need them are skipped until 0. */
      pendingShaders: () => pendingShaders(app),
      capture(): { width: number; height: number; rgba: Uint8Array } {
        const w = canvas.width, h = canvas.height;
        const rgba = new Uint8Array(w * h * 4);
        if (!gl) throw new Error('capture reads a WebGL2 frame; this page draws through WebGPU');
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        return { width: w, height: h, rgba };
      },
      /** Systems running as compiled code; zero in an interpreted package, whose frames look identical. */
      compiledSystems(): number {
        return app.compiledSystemCount;
      },
      /**
       * Which systems run compiled, and how many twin calls happened. Positions cannot tell: the
       * closure a twin replaced moves the entity to the same place.
       */
      compiled(): { installed: readonly string[]; calls: number } {
        return app.compiledSystems;
      },

      /**
       * World positions of the named entities, for a driver that has to play rather than look:
       * walking a route needs "am I there yet", which frame counts cannot answer.
       */
      probe(names: string[] = [], groundReach = 0): {
        scene: string | null;
        transitioning: boolean;
        at: Record<string, { x: number; y: number; z?: number; w?: number; h?: number; text?: string; groundY?: number }>;
      } {
        const at: Record<string, { x: number; y: number; z?: number; w?: number; h?: number; text?: string; groundY?: number }> = {};
        // Sample both above and below the joint, so an ankle sunk into a slope is observable too.
        const ground = groundReach > 0 && Number.isFinite(groundReach)
          ? app.getResourceByName('Physics3D') as import('esengine/physics3d').Physics3DQueries | null | undefined
          : null;
        for (const name of names) {
          const entity = app.world.findEntityByName(name);
          if (entity === null || !app.world.has(entity, Transform)) continue;
          // World, not local: for anything parented (every UI node) the local offset
          // answers a different question.
          const t = app.world.get(entity, Transform);
          const p = t.worldPosition ?? t.position;
          at[name] = { x: p.x, y: p.y, z: p.z ?? 0 };
          if (ground) {
            const hit = ground.raycast({ x: p.x, y: p.y + groundReach, z: p.z ?? 0 }, { x: 0, y: -2 * groundReach, z: 0 });
            if (hit) at[name]!.groundY = hit.y;
          }
          const text = optionalRead(app, entity, 'Text');
          if (typeof text?.content === 'string') at[name].text = text.content;
          // A node's size can carry the value the game computed (a spectrum bar's height).
          if (app.world.has(entity, UINode)) {
            const node = app.world.get(entity, UINode);
            at[name].w = node.width?.value;
            at[name].h = node.height?.value;
          }
        }
        const scenes = app.hasResource(SceneManager) ? app.getResource(SceneManager) : null;
        // A scene arrives entity by entity; `transitioning` tells a polling driver
        // that a missing name may only be not loaded yet.
        return { scene: scenes?.getActive() ?? null, transitioning: scenes?.isTransitioning() ?? false, at };
      },
      /**
       * Who the world still holds, for a driver that lost sight of its goal: `probe` cannot tell
       * despawned from renamed from alive without a Transform.
       */
      census(limit = 24): {
        entities: number;
        named: string[];
        alive: { name: string; hp: number }[];
      } {
        const named: string[] = [];
        const alive: { name: string; hp: number }[] = [];
        for (const e of app.world.getEntitiesWithComponents([Name])) {
          const n = app.world.get(e, Name).value;
          if (named.length < limit) named.push(n);
          const hp = optionalRead(app, e, 'Health');
          if (hp !== null && alive.length < limit) alive.push({ name: n, hp: hp.current as never });
        }
        return { entities: app.world.getAllEntities().length, named, alive };
      },
      /**
       * What an autonomous character is doing. Read-only on purpose: a driver that could set the
       * state would answer its own question, so a chase still has to be caused by play.
       */
      ai(enemyName: string): {
        found: boolean;
        state: string;
        animator: string;
        visible: boolean;
        distance: number;
        hasTarget: boolean;
        target: { x: number; y: number; z: number } | null;
        askedVelocity: { x: number; z: number } | null;
        realVelocity: { x: number; z: number } | null;
        lunge: { x: number; z: number } | null;
        position: { x: number; y: number; z: number } | null;
        attackId: number;
        health: number;
      } {
        const blank = {
          found: false, state: '', animator: '', visible: false, distance: 0, hasTarget: false,
          target: null, askedVelocity: null, realVelocity: null, lunge: null, position: null,
          attackId: 0, health: 0,
        };
        const enemy = app.world.findEntityByName(enemyName);
        const hunter = enemy === null ? null : optionalRead(app, enemy, 'Hunter');
        if (enemy === null || hunter === null) return blank;
        // Composed placement is stale until asked; between frames it would disagree
        // with the distance below.
        app.world.ensureTransformsComposed();

        const sight = optionalRead(app, enemy, 'Perception');
        const agent = optionalRead(app, enemy, 'NavAgent');
        const body = app.world.has(enemy, CharacterController3D)
          ? app.world.get(enemy, CharacterController3D) : null;
        const root = app.world.has(enemy, AnimatorRootMotion)
          ? app.world.get(enemy, AnimatorRootMotion) : null;
        const t = app.world.has(enemy, Transform) ? app.world.get(enemy, Transform) : null;
        const p = t ? (t.worldPosition ?? t.position) : null;
        return {
          found: true,
          state: hunter.state,
          animator: app.world.has(enemy, Animator)
            ? app.world.get(enemy, Animator).currentState : '',
          visible: sight?.visible ?? false,
          // On the ground plane, as the hunter decides; zero when nothing is seen,
          // since the target fields are then stale.
          distance: sight?.visible && p
            ? Math.hypot(sight.targetX - p.x, sight.targetZ - (p.z ?? 0)) : 0,
          hasTarget: agent?.hasTarget ?? false,
          target: agent ? { x: agent.targetX, y: agent.targetY, z: agent.targetZ } : null,
          askedVelocity: body ? { x: body.velocity.x, z: body.velocity.z } : null,
          realVelocity: body ? { x: body.realVelocity.x, z: body.realVelocity.z } : null,
          // The attack's root-motion rate, which has already overwritten or cleared
          // the steering velocity above.
          lunge: root?.active && root.deltaTime > 0
            ? { x: root.deltaPosition.x / root.deltaTime, z: root.deltaPosition.z / root.deltaTime }
            : null,
          position: p ? { x: p.x, y: p.y, z: p.z ?? 0 } : null,
          attackId: optionalRead(app, enemy, 'MeleeAttack')?.attackId ?? 0,
          health: optionalRead(app, enemy, 'Health')?.current ?? 0,
        };
      },
      /**
       * The live attack instance and every named target's health. Read-only, so damage still has
       * to come from the keyboard.
       */
      combat(attackerName: string, targetNames: string[] = []): {
        attack: { id: number; hitCount: number; state: string } | null;
        targets: Record<string, { health: number; max: number }>;
      } {
        const targets: Record<string, { health: number; max: number }> = {};
        for (const name of targetNames) {
          const entity = app.world.findEntityByName(name);
          const health = entity === null ? null : optionalRead(app, entity, 'Health');
          if (health === null) continue;
          targets[name] = { health: health.current as never, max: health.max as never };
        }
        const attacker = app.world.findEntityByName(attackerName);
        const melee = attacker === null ? null : optionalRead(app, attacker, 'MeleeAttack');
        if (attacker === null || melee === null) return { attack: null, targets };
        return {
          attack: {
            id: melee.attackId,
            hitCount: melee.hitCount,
            state: app.world.has(attacker, Animator)
              ? app.world.get(attacker, Animator).currentState : '',
          },
          targets,
        };
      },
      /**
       * Live particle count per named emitter: the far end of a clip-event-to-effect chain, which
       * a unit test stops short of.
       */
      particles(names: string[] = []): Record<string, number> {
        const out: Record<string, number> = {};
        if (!app.hasResource(Particle)) return out;
        const api = app.getResource(Particle);
        for (const name of names) {
          const entity = app.world.findEntityByName(name);
          if (entity === null) continue;
          out[name] = api.getAliveCount(entity);
        }
        return out;
      },
      /**
       * A third-person character's position, physics result and animator inputs: pixels cannot
       * say whether a ramp was climbed, and a unit test sees the request rather than the result.
       */
      gameplay(playerName: string, cameraName?: string): {
        found: boolean;
        position: { x: number; y: number; z: number } | null;
        realVelocity: { x: number; y: number; z: number } | null;
        askedVelocity: { x: number; y: number; z: number } | null;
        grounded: boolean;
        animator: { speed: number; grounded: boolean; state: string } | null;
        camera: { x: number; y: number; z: number } | null;
        cameraDistance: number | null;
      } {
        const blank = {
          found: false, position: null, realVelocity: null, askedVelocity: null,
          grounded: false, animator: null, camera: null, cameraDistance: null,
        };
        const player = app.world.findEntityByName(playerName);
        if (player === null || !app.world.has(player, Transform)) return blank;

        const t = app.world.get(player, Transform);
        const p = t.worldPosition ?? t.position;
        const position = { x: p.x, y: p.y, z: p.z ?? 0 };

        let realVelocity = null;
        let askedVelocity = null;
        let grounded = false;
        if (app.world.has(player, CharacterController3D)) {
          const c = app.world.get(player, CharacterController3D);
          realVelocity = { x: c.realVelocity.x, y: c.realVelocity.y, z: c.realVelocity.z };
          askedVelocity = { x: c.velocity.x, y: c.velocity.y, z: c.velocity.z };
          grounded = c.isOnFloor;
        }

        let animator = null;
        if (app.hasResource(AnimatorController) && app.world.has(player, Animator)) {
          const ctrl = app.getResource(AnimatorController);
          animator = {
            speed: ctrl.getFloat(player, TPC_SPEED),
            grounded: ctrl.getBool(player, TPC_GROUNDED),
            state: app.world.get(player, Animator).currentState,
          };
        }

        let camera = null;
        let cameraDistance = null;
        const eye = cameraName ? app.world.findEntityByName(cameraName)
          : (optionalEntities(app, 'ThirdPersonCamera')[0] ?? null);
        if (eye !== null && eye !== undefined && app.world.has(eye, Transform)) {
          const ct = app.world.get(eye, Transform);
          const cp = ct.worldPosition ?? ct.position;
          camera = { x: cp.x, y: cp.y, z: cp.z ?? 0 };
          cameraDistance = Math.hypot(cp.x - position.x, cp.y - position.y,
                                      (cp.z ?? 0) - position.z);
        }

        return { found: true, position, realVelocity, askedVelocity, grounded,
                 animator, camera, cameraDistance };
      },
      /**
       * Advance the world by `frames` steps of exactly `dt`, wall clock ignored; otherwise two
       * launches of one package disagree by more than a real bug would.
       */
      async step(frames = 1, dt = 1 / 60): Promise<void> {
        await app.stepFrames(frames, dt);
      },
      /**
       * Hand the clock to the driver: `step` alone lets the world advance by the round trip's wall
       * time between calls. `manualFrames` also takes over the browser's frame source until
       * unpaused; without it, paused UI keeps redrawing as it does for a player.
       */
      setPaused(paused: boolean, options?: { manualFrames?: boolean }): void {
        app.setPaused(paused);
        const manual = paused && options?.manualFrames === true;
        if (manualFrames !== manual) {
          manualFrames = manual;
          app.setFrameSource(manual ? parked : null);
        }
      },
      /** A copy of the game's own Playthrough facts (checkpoints, victory), which only the game holds. */
      facts(): Record<string, string | number | boolean> {
        if (!app.hasResource(Playthrough)) return {};
        return { ...app.getResource(Playthrough).facts };
      },
      /**
       * A path between two named entities over the game's own navigation grid, so a driver does
       * not steer into walls and the route survives re-authoring.
       */
      pathBetween(fromName: string, toName: string): Array<{ x: number; y: number; z?: number }> | null {
        // `Nav` is a resource, not a component: optionalDef's registry never holds it.
        const nav = app.getResourceByName('Nav') as
          { findWorldPath(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): Array<{ x: number; y: number; z?: number }> | null } | undefined;
        if (!nav) return null;
        const ends = [fromName, toName].map((name) => {
          const entity = app.world.findEntityByName(name);
          if (entity === null || !app.world.has(entity, Transform)) return null;
          const p = app.world.get(entity, Transform).position;
          return { x: p.x, y: p.y, z: p.z };
        });
        if (!ends[0] || !ends[1]) return null;
        return nav.findWorldPath(ends[0], ends[1]);
      },
      /** Turns off the profiler that render(), gpu() and costs() engage, so a frame costs what a player's does. */
      quiet(): void {
        module.engine_setCpuProfiling?.(false);
      },
      /** While on, every frame counts component writes made without a change stamp. */
      changeAudit(enabled: boolean): void {
        app.world.setChangeAudit(enabled);
      },
      changeAuditTotal(): number {
        return app.world.changeAuditTotal();
      },
      /** What the last frame drew: draw calls, GPU draws, triangles, meshes and what culling left out. */
      drawn(): Record<string, number> {
        return { ...Renderer.getStats() };
      },
      /**
       * The last frame's renderer counters: work a picture cannot show. Engaging the profiler is
       * what fills them, so a package that is only played pays nothing.
       */
      render(): Record<string, number> {
        module.engine_setCpuProfiling?.(true);
        try {
          return JSON.parse(module.engine_getCounters?.() ?? '{}') as Record<string, number>;
        } catch {
          return {};
        }
      },
      /**
       * GPU time as `graph` and `pass/<name>` per render-graph pass. The device answers a few
       * frames late, so a value is the newest finished frame's. Engaging the profiler turns the
       * per-pass timers on.
       */
      gpu(detail = false): Record<string, number> {
        // Per-shader segments of the scene pass, read by the engine each profiled frame.
        (module as unknown as { esGpuDetail?: boolean }).esGpuDetail = detail;
        module.engine_setCpuProfiling?.(true);
        try {
          return JSON.parse(module.engine_getGpuScopes?.() ?? '{}') as Record<string, number>;
        } catch {
          return {};
        }
      },
      /**
       * The capability decisions the shipping renderer committed to, asked of the frame that drew
       * rather than of the editor's account of what a build would do.
       */
      renderFacts(): Record<string, unknown> {
        const post = app.hasResource(PostProcess) ? app.getResource(PostProcess) : null;
        return {
          backend: gpu.device || renderSurface.kind === 'threaded-webgpu' ? 'webgpu' : 'webgl2',
          msaa: { requested: cfg.msaaSamples ?? null, ...(post?.msaaCapability() ?? {}) },
          hdr: post?.hdrFormat() ?? null,
          texture: app.getResource(Assets)?.textureFormatReport() ?? null,
        };
      },
      /**
       * A frame's LOD, light-cap and shadow-atlas decisions for one named entity, through the same
       * Renderer API the editor's panels use.
       */
      decisions(name: string, view?: number): Record<string, unknown> | null {
        const entity = app.world.findEntityByName(name);
        if (entity === null) return null;
        // A LOD level belongs to a view: view 0 has no record and answers null.
        const camera = view ?? [...app.world.getEntitiesWithComponents([Camera])][0] ?? 0;
        return {
          entity,
          view: camera,
          lod: Renderer.lodInspect(camera >>> 0, entity),
          light: Renderer.lightStatus(entity),
          shadow: Renderer.shadowStatus(entity),
        };
      },
      /** What the package carries beside what the shipping runtime ended up with. */
      configFacts(busNames: string[] = []): Record<string, unknown> {
        const audio = app.hasResource(Audio) ? app.getResource(Audio) : null;
        const names = new Set([...busNames, ...(cfg.audioConfig?.buses ?? []).map((b) => b.name)]);
        return {
          carried: { audioConfig: cfg.audioConfig ?? null },
          audio: audio ? {
            maxVoices: audio.maxVoices,
            buses: Object.fromEntries([...names].map((n) => [n, {
              volume: audio.getBusVolume(n), muted: audio.isBusMuted(n),
            }])),
          } : null,
        };
      },
      /** Put a named entity's transform where a probe says (rotation as x, y, z, w): a camera walked by a driver. */
      setPose(name: string, position: readonly number[], rotation: readonly number[]): boolean {
        const entity = app.world.findEntityByName(name);
        if (entity === null || !app.world.has(entity, Transform)) return false;
        app.world.update(entity, Transform, (t) => {
          t.position = { x: position[0]!, y: position[1]!, z: position[2]! };
          t.rotation = { x: rotation[0]!, y: rotation[1]!, z: rotation[2]!, w: rotation[3]! };
        });
        return true;
      },
      /**
       * Resize one named entity, so a LOD decision is driven without moving the camera: walking
       * changes distance and projected size together and would hide a distance-based selector.
       */
      setScale(name: string, s: number): boolean {
        const entity = app.world.findEntityByName(name);
        if (entity === null || !app.world.has(entity, Transform)) return false;
        app.world.update(entity, Transform, (t) => {
          t.scale.x = s; t.scale.y = s; t.scale.z = s;
        });
        return true;
      },
      /**
       * The renderer's device generation and program epoch. Narrow on purpose: recovery
       * correctness is the renderer's own tests' job; this asks what an old readiness claim is worth.
       */
      device(): Record<string, number | boolean> {
        const m = module as unknown as {
          renderer_deviceGeneration?(): number;
          renderer_programEpoch?(): number;
        };
        return {
          generation: m.renderer_deviceGeneration?.() ?? -1,
          programEpoch: m.renderer_programEpoch?.() ?? -1,
          lost: gl ? gl.isContextLost() : false,
          // The CPU copies the device keeps to restore content after a loss.
          retainedBytes: getResourceStats()?.retainedBytes ?? -1,
        };
      },
      textureStreaming(): Record<string, number | boolean> {
        const streaming = app.hasResource(TextureStreamingRes) ? app.getResource(TextureStreamingRes) : null;
        return {
          enabled: streaming?.enabled ?? false,
          streamed: streaming?.textures.size ?? 0,
          moves: streaming?.moves ?? 0,
          restoring: streaming?.restoring.size ?? 0,
          failures: streaming?.failures ?? 0,
        };
      },
      loseDevice(): boolean {
        const ext = gl?.getExtension('WEBGL_lose_context') as
          { loseContext(): void; restoreContext(): void } | null;
        if (!ext) return false;
        ext.loseContext();
        // Stands in for the browser handing the context back. The engine's recovery
        // is AssetPlugin's; driving it here would test the harness.
        setTimeout(() => ext.restoreContext(), 50);
        return true;
      },

      /** The render-program claim a cell holds, read through the residency report. */
      readiness(cell: string): Record<string, number> | null {
        const claim = worldResidencyReport(app).renderClaims?.[cell];
        return claim ? { ...claim } : null;
      },

      /**
       * What residency did and what the subsystems still hold: a far cell not drawn and one that
       * does not exist look identical from a camera. Read-only; nothing here loads a cell.
       */
      streaming(): Record<string, unknown> {
        const report = worldResidencyReport(app);
        // By name: importing the 3D physics side module would ship it to every game.
        const physics = app.getResourceByName('Physics3DRuntime') as {
          bodies: Map<number, unknown>;
          characters: Map<number, unknown>;
          joints: Map<number, unknown>;
        } | undefined;
        let stalePhysics = 0;
        for (const rows of [physics?.bodies, physics?.characters, physics?.joints]) {
          for (const entity of rows?.keys() ?? []) {
            if (!app.world.valid(entity)) stalePhysics++;
          }
        }
        return {
          ...report,
          // Tells "the cell brought no bodies" from "physics never loaded".
          physicsUp: physics !== undefined,
          physicsBodies: physics?.bodies.size ?? 0,
          physicsCharacters: physics?.characters.size ?? 0,
          // Physics rows for entities the world no longer has: a leaky teardown shows only here.
          stalePhysics,
          navAgents: countOfIn(app, 'NavAgent'),
          hunters: countOfIn(app, 'Hunter'),
          entities: app.world.entityCount(),
        };
      },
      /**
       * What the last frame cost, by system. A cell's load runs between frames on no system timer;
       * registering what it spawned shows here on the frames after.
       */
      costs(): {
        on: boolean;
        systems: Array<{ name: string; ms: number; domain: string }>;
        scopes: Array<{ name: string; ms: number; system: string; remainder: string }>;
        native: Record<string, number>;
      } {
        // Engaged once, both halves: re-enabling swaps the maps the frame just filled,
        // and without the C++ switch the renderer shows no cost inside itself.
        if (!statsOn) {
          app.enableStats();
          (app.wasmModule as { engine_setCpuProfiling?: (on: boolean) => void } | null)
            ?.engine_setCpuProfiling?.(true);
          statsOn = true;
        }
        const costs = app.getFrameCosts();
        if (!costs) return { on: false, systems: [], scopes: [], native: {} };
        let native: Record<string, number> = {};
        try {
          const raw = (app.wasmModule as { engine_getCpuScopes?: () => string } | null)
            ?.engine_getCpuScopes?.();
          if (raw) native = JSON.parse(raw) as Record<string, number>;
        } catch { /* a frame with no scopes reports none */ }
        // Every system, not the dearest few, so the caller can see how much of the frame
        // is explained. Scopes nest inside systems: never add the two lists together.
        return {
          on: true,
          systems: [...costs.systems]
            .map((s) => ({ name: s.name, ms: s.ms, domain: s.domain }))
            .sort((a, b) => b.ms - a.ms),
          scopes: [...costs.scopes]
            .map((s) => ({ name: s.name, ms: s.ms, system: s.system, remainder: s.remainder }))
            .sort((a, b) => b.ms - a.ms),
          native,
        };
      },
      /** Drive a hot update against a served manifest. Rebinding visuals is the game's job (Assets.onInvalidate),
       *  so a driver settles frames before re-capturing. */
      async applyRemoteUpdate(manifestUrl: string, remoteRoot?: string) {
        const assets = app.getResource(Assets);
        const plan = await assets.checkForUpdate({ manifestUrl, remoteRoot });
        const result = await assets.applyUpdate();
        return {
          changed: plan.changedAssets.length + plan.reconfiguredAssets.length, applied: result.ok, failed: result.failed.length,
          stages: result.stages, revision: result.revision,
        };
      },
      updateStatus: () => app.getResource(Assets).updateStatus(),
      /** The engine's counters as the last frame left them (render.shadow.*, render.draws...): profiling on, as {@link costs} turns it. */
      counters(): Record<string, number> {
        const m = app.wasmModule as { engine_setCpuProfiling?: (on: boolean) => void; engine_getCounters?: () => string } | null;
        if (!statsOn) { app.enableStats(); m?.engine_setCpuProfiling?.(true); statsOn = true; }
        try { return JSON.parse(m?.engine_getCounters?.() ?? '{}') as Record<string, number>; } catch { return {}; }
      },
      /** What the engine is still baking in the background (the world laying itself out, plants growing): empty once it has caught up. */
      bakes(): readonly { label: string; progress: number }[] {
        return app.hasResource(BakesRes) ? app.getResource(BakesRes).active : [];
      },
      recipes: () => textureRecipeStats(),
      /** The shader programs still compiling, one a line (id and what it is): what a frame that waits on the compile queue waits for. */
      pendingPrograms(): string {
        const m = app.wasmModule as { renderer_getPendingProgramLabels?: () => string } | null;
        return m?.renderer_getPendingProgramLabels?.() ?? '';
      },
    };
    // Each behind its own export: preparing a cell ships, while the live-entity
    // oracle that judges it exists only in a probe build.
    const has = (name: string): boolean =>
      typeof (module as unknown as Record<string, unknown>)[name] === 'function';
    if (has('engine_prepareMeshPrograms')) cooked.prepareMeshPrograms = prepareMeshPrograms;
    if (has('engine_prewarmMeshVariants')) cooked.prewarmMeshVariants = prewarmMeshVariants;
    const probe = window as unknown as { __estellaCooked?: unknown };
    probe.__estellaCooked = cooked;
    markBooted = () => { cooked.booted = true; };
    app.signal.addEventListener('abort', () => { if (probe.__estellaCooked === cooked) delete probe.__estellaCooked; }, { once: true });
  }
  // Cross-origin images taint a canvas, so a cooked build decodes through fetch
  // rather than the platform's Image path.
  const packaged = createPackagedAssetSource(index, {
    backend: new HttpBackend({ baseUrl: '' }),
    decodePixels: (path, _flip, maxEdge) => fetchDecodePixels(path, maxEdge),
  });
  let source = packaged;
  if (cfg.modelBakes) {
    const bakes = createModelBakes(
      (await (await fetch(`./${cfg.modelBakes.recipes}`)).json()) as ModelBakesFile,
      new URL(cfg.modelBakes.worker, location.href).href, sizeLimit(location.search), navigator.hardwareConcurrency || 4,
    );
    attachModelBakes(app.signal, bakes);
    bakes.refreshWith(async (path) => {
      const assets = app.getResource(Assets);
      const texture = assets.getTexture(path);
      if (texture) await assets.resizeTexture(texture.handle, 0);
    });
    source = bakes.serve(packaged);
  }
  applyAssetRefResolvers(app, packaged.resolveRef!);
  await initRuntime({
    app,
    module,
    source,
    // The path, not the bytes: on a mini-game only the platform seam knows how to read it.
    manifest: index.model,
    catalog: index.catalog,
    remoteRoot: cfg.hotUpdate?.remoteRoot,
    persistUpdateKey: cfg.hotUpdate?.persistUpdateKey,
    ...selection,
    aspectRatio: surfaceWidth / surfaceHeight,
    ...packagedRuntimeInit(cfg),
  });
  poki?.loaded();
  crazyGames?.loaded();
  splash?.reach('assets');
  // The first scene may draw behind the splash until background shaders are ready.
  // That warm-up has no stage of its own and can be most of a boot, so it reports busy.
  await startPackagedRendering(app, cfg, 'game', { onProgress: () => splash?.busy() });
  // Before run(): it may hand control to the emscripten loop and never return.
  splash?.reach('ready');
  splash?.done();
  markBooted?.();
  if (youtube) {
    let sent = false;
    const offFrame = app.onFrameEnd(() => {
      if (sent) return; sent = true; offFrame();
      const ready = async () => {
        while (document.getElementById('es-splash')) await new Promise<void>(resolve => setTimeout(resolve, 30));
        await youtube.gameReady();
      };
      void ready().catch(error => console.warn('[YouTube] Ready notification failed', error));
    });
  }
  if (typeof __ESTELLA_LAN_PREVIEW__ !== 'undefined' && __ESTELLA_LAN_PREVIEW__) installDevicePreview(app, cfg.scripts);
  if (vr) mountVRButton(app);
  await app.run();
}

runGameStartup(boot).catch((err) => {
  console.error('[game] boot failed', err);
  showBootError(err);
});
