// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    nativeRuntime.ts
 * @brief   Boots the same App over the native core and platform.
 */

import { constructApp, setAppSurfaceSize, type App } from '../../app/app';
import { World } from '../world';
import { inputPlugin } from '../../input/input';
import { prefabsPlugin } from '../../prefab/prefabServer';
import { breakablePlugin } from '../../breakable/breakable';
import { sceneManagerPlugin } from '../../scene/scenePlugin';
import { headlessBasePlugins } from '../../runtime/webAppFactory';
import { presentationBasePlugins, inBuildOrder } from '../../app/pluginSets';
import { entryPlugins } from '../../runtime/entryPlugins';
import { ensureBuiltinComponentsRegistered } from '../component';
import { installNativePlatform, type NativeBridge } from '../../platform/native';
import { createNativeRegistry } from './nativeRegistry';
import { NativeMemoryProvider } from './memoryProvider';
import type { NativeComposition } from './BuiltinBridge';
import { createNativeResourceManager } from './nativeResourceManager';
import { COMPOSITION_BINDINGS, HOST_FLAGS, REGISTRY_BINDINGS, TEXT_BINDINGS, hasTextBindings, hasRendererBindings } from './nativeBindings';
import { createNativeRendererBackend, nativeSurfaceSize } from './nativeRenderer';
import { createNativeEngineApi } from './nativeEngineApi.generated';
import { setNativeEngineApi, engineApi } from './engineApi';
import { createNativeHeap } from './nativeHeap';
import { createNativeSideModules } from './nativeSideModules';
import { initPostProcessAPI } from '../../postprocess';
import { initDrawAPI } from '../../render/draw';
import { initGeometryAPI } from '../../render/geometry';
import { initMaterialAPI } from '../../render/material';
import type { ESEngineModule } from '../../wasm';
import { log } from '../../util/logger';
import { setRendererBackend } from '../../render/renderer';
import { RenderPipeline } from '../../render/renderPipeline';
import { cameraPlugin } from '../../camera/CameraPlugin';
import { applyAppOptions, applyColorSpace, applyFrameOptions, type RenderOptions } from '../../app/renderOptions';
import { UICameraInfo } from '../../ui/core/ui-camera-info';
import { ScreenLayout } from '../../ui/core/screen-layout';
import { ScreenOverlay, defaultScreenOverlay } from '../../ui/core/screen-overlay';
import { bindResourceBudgets, DEFAULT_UI_CAMERA_INFO } from '../../app/corePlugin';
import { uiPlugin } from '../../ui/ui-plugin';
import { setNativeTextSubmit } from '../../ui/text/submit';
import { initResourceManager } from '../../wasm/resourceManager';
import { Assets as AssetsClass } from '../../asset/Assets';
import { installAssets } from '../../asset/AssetPlugin';
import { FileSystemBackend } from '../../asset/Backend';
import { platformLoadImagePixels } from '../../platform';

/**
 * Create a World bound to the native core. `scope` is where the host installed its
 * bindings (the QuickJS global object on a device; a plain object in tests). The
 * returned World is the real SDK World — the game script authors entities and
 * components through it, and the native host reads the resulting ECS each frame.
 */
/**
 * The composition seam over the host's two bindings. The epoch is a view over the
 * engine's own word, so a producer STORES rather than calling.
 *
 * A host binding neither leaves the seam absent; `assertNativeBindings` says so at
 * boot rather than at the first frame that does not move.
 */
function nativeTransformComposition(scope: Record<string, unknown>) {
    const buffer = scope[REGISTRY_BINDINGS.transformEpoch];
    const ensure = scope[REGISTRY_BINDINGS.ensureComposed];
    if (typeof buffer !== 'function' || typeof ensure !== 'function') return undefined;
    const bytes = (buffer as () => ArrayBuffer | null)();
    if (!bytes) return undefined;
    // The arena never moves, unlike a growable wasm heap, so one view lasts.
    // The epoch, and after it the count of writes that left no stamp; an older host hands over the first word only.
    const epoch = new Uint32Array(bytes, 0, Math.min(2, bytes.byteLength >>> 2));
    const track = scope[COMPOSITION_BINDINGS.setChangeTracking];
    const last = scope[COMPOSITION_BINDINGS.compositionChanges];
    const reports = typeof track === 'function' && typeof last === 'function'
        && typeof scope[COMPOSITION_BINDINGS.takeChanges] === 'function';
    return {
        epoch,
        ensure: () => { (ensure as () => void)(); },
        // A host too old to report the delta simply has no third half, and every
        // consumer of it rebuilds instead.
        setChangeTracking: reports ? (on: boolean) => { (track as (v: boolean) => void)(on); } : undefined,
        compositionChanges: reports ? () => (last as () => NativeComposition)() : undefined,
        takeChanges: reports ? () => { (scope[COMPOSITION_BINDINGS.takeChanges] as () => void)(); } : undefined,
    };
}

export function createNativeWorld(
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): World {
    // Idempotent: register every engine component so a scene can't silently drop one
    // (the native entry does this too, but keep the boot self-contained for hosts /
    // tests that call this directly).
    ensureBuiltinComponentsRegistered();

    const world = new World();
    world.connectCpp(createNativeRegistry(scope), undefined, {
        memory: new NativeMemoryProvider(scope),
        transformComposition: nativeTransformComposition(scope),
    });
    return world;
}

/** Boot the same App class over the native core and platform. The host owns the frame loop: `app.tick(dt)`. */
export function createNativeApp(
    bridge: NativeBridge,
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
    options?: RenderOptions,
): App {
    ensureBuiltinComponentsRegistered();
    // Route the SDK platform to the host before any plugin builds (inputPlugin binds
    // getPlatform().bindInputEvents in build()).
    installNativePlatform(bridge);

    return constructApp(app => {
        app.connectCpp(createNativeRegistry(scope), undefined, {
            memory: new NativeMemoryProvider(scope),
            transformComposition: nativeTransformComposition(scope),
        });
        // The optional subsystems (physics today) come from the host binary rather than
        // a fetched wasm side module, through the same acquirer the web realms use — so
        // the runtime's own self-gating installs them without knowing the difference.
        app.setSideModules(createNativeSideModules(scope), { owned: true });
        // The web build order: frame, assets, gameplay. Native assets replace assetPlugin, which wires the wasm heap.
        installNativeEngine(scope);
        // What the project declares about its frame, at the same moments the web app applies it (renderOptions.ts).
        const api = engineApi(app);
        if (api) applyColorSpace(api, options);
        installNativeRenderer(app, scope);
        if (api) applyFrameOptions(api, options);
        installNativeAssets(app, scope);
        installNativeUI(app, scope);
        app.addPlugin(inputPlugin);
        app.addPlugin(prefabsPlugin);
        app.addPlugin(breakablePlugin);
        app.addPlugin(sceneManagerPlugin);
        app.addPlugins(headlessBasePlugins());
        // The same presentation plugins as web, reaching the core through `engineApi(app)`.
        installNativeCoreApis(app);
        // Ordered with the base set, exactly as the web factory does it: every
        // optional subsystem reaches an App through `entryPlugins`, and a factory
        // that names a couple of them by hand ships a device the rest never reach.
        app.addPlugins(inBuildOrder([...presentationBasePlugins(), ...entryPlugins()]));
        applyAppOptions(app, options);
    });
}

/** Connect the draw, geometry, material and post-process APIs corePlugin would, only where the core has them. */
function installNativeCoreApis(app: App): void {
    const engine = engineApi(app);
    if (!engine) return;
    const module = engine as unknown as ESEngineModule;
    if (typeof engine.draw_begin === 'function') initDrawAPI(module);
    if (typeof engine.geometry_create === 'function') initGeometryAPI(module);
    // Materials feed both custom .esshader assets and every post-process pass
    // (its effect shaders compile through material_compileEsshader), so this
    // precedes the post-process wiring below.
    if (typeof engine.material_compileEsshader === 'function') {
        initMaterialAPI(engine);
    } else {
        log.info('material', 'not available — this engine core was built without it');
    }
    if (typeof engine.postprocess_init === 'function') {
        initPostProcessAPI(engine);
    } else {
        log.info('postprocess', 'not available — this engine core was built without it');
    }
}

/**
 * The web `Assets` class over the native ResourceManager, host filesystem and pixel decode. No KTX2 or import
 * settings yet.
 */
/**
 * The web `CameraPlugin` + `RenderPipeline` over the native core, gated on the full renderer surface; the host
 * keeps only the swapchain.
 */
function installNativeEngine(scope: Record<string, unknown>): void {
    // Engine entry points under their wasm names, with the host arena as heap.
    setNativeEngineApi({ ...createNativeEngineApi(scope), ...(createNativeHeap(scope) ?? {}) });
}

function installNativeRenderer(app: App, scope: Record<string, unknown>): void {
    if (!hasRendererBindings(scope)) return;
    setRendererBackend(createNativeRendererBackend(scope));
    app.setPipeline(new RenderPipeline());
    app.insertResource(UICameraInfo, { ...DEFAULT_UI_CAMERA_INFO });
    app.insertResource(ScreenLayout, { ...ScreenLayout._default });
    app.insertResource(ScreenOverlay, defaultScreenOverlay());
    // The viewport is read per frame, so a rotation reaches the projection without
    // anyone pushing a resize event.
    app.addPlugin(cameraPlugin(() => nativeSurfaceSize(scope)));
    // The same answer for anyone else who asks — the debug channel's screenshot
    // read nothing here and reported a host that "did not say what size it draws at".
    setAppSurfaceSize(app, () => nativeSurfaceSize(scope));
    // Tell the host to stop drawing its fallback frame: from here the pipeline
    // above opens and closes every pass, and a second one would clear over it.
    scope[HOST_FLAGS.ownsFrame] = true;
}

/** Install the same `uiPlugin` as web over the engine api. */
function installNativeUI(app: App, scope: Record<string, unknown>): void {
    if (!hasTextBindings(scope)) {
        // Named, because what this drops is the whole UI plugin — layout, masks,
        // interaction, focus — and a host missing one binding looks from the frame
        // like a scene that simply has no UI in it.
        const missing = Object.values(TEXT_BINDINGS).filter((n) => typeof scope[n] !== 'function');
        log.warn('native', `no UI: this host binds no ${missing.join(', ')}, and the UI plugin `
            + 'owns layout and interaction as well as text');
        return;
    }

    // The generated `renderer_submitTextBatch`, same arguments as the wasm call with typed arrays for heap pointers.
    const submit = scope[TEXT_BINDINGS.submitTextBatch] as (
        vertices: Float32Array, vertexCount: number, indices: Uint16Array, indexCount: number,
        textureId: number, transform: Float32Array, entity: number, layer: number,
        depth: number, glyphMode: number, cullBit: number,
    ) => void;
    setNativeTextSubmit((vertices, vertexCount, indices, textureId, transform, entity, layer, depth, mode, cullBit) => {
        submit(vertices, vertexCount, indices, indices.length, textureId, transform,
               entity, layer, depth, mode, cullBit);
    });
    app.addPlugin(uiPlugin);
}

function installNativeAssets(app: App, scope: Record<string, unknown>): void {
    // The host's es_* texture bindings back the SDK's resource surface, so
    // requireResourceManager() resolves for the whole asset path.
    initResourceManager(createNativeResourceManager(scope));
    app.signal.addEventListener('abort', bindResourceBudgets(), { once: true });

    const assets = AssetsClass.create({
        backend: new FileSystemBackend(),
        module: null,   // no wasm heap on native — the RM takes bytes directly
    });
    // Textures take the Path-2 pixel-decode route: the platform decodes the image
    // to RGBA (bridge.loadImagePixels), then TextureLoader uploads through the
    // native ResourceManager's createTextureFromBytes. `flip` is applied on upload.
    assets.getTextureLoader().setPixelDecoder((path, _flip, maxEdge) => platformLoadImagePixels(path, maxEdge));
    // The same binding the web and packaged factories make: references dropped
    // with their entity, and asset paths written at run time loaded into handles.
    installAssets(app, assets);
}
