// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    playableRuntime.ts
 * @brief   Playable ad runtime initialization (single-HTML builds).
 *
 * Side modules are not wired here: the host page hands `createWebApp` a
 * {@link createEmbeddedSideModuleHost} built from the inlined registry.
 */
import type { App } from '../app/app';
import { setAppHostPaused } from '../app/hostPause';
import type { ESEngineModule } from '../wasm';
import { initRuntime } from './runtimeLoader';
import { applyPackagedRenderDemand, catalogForModel, type PackagedGameConfig } from './packagedRuntime';
import { runtimeProjectSettings, type RuntimeProjectSettings } from './projectSettings';
import { warmShaders } from '../render/shaderWarmup';
import { log } from '../util/logger';
import type { RuntimeAssetSource } from './runtimeAssets';
import { EmbeddedBackend } from '../asset/Backend';
import { platformLoadImagePixels } from '../platform/base';
import { assetRefId, normalizeAssetPathSeparators, UUID_REF_PREFIX } from '../asset/AssetRegistry';
import { ManifestModel, type AddressableManifest } from '../asset/AddressableManifest';
import { Catalog, type CatalogData } from '../asset/Catalog';
import type { SceneData } from '../scene/scene';
import { Audio, setAudioHostSuspended } from '../audio/Audio';
import { Input, inputEventCallbacks } from '../input/input';
import { playableAdBridge } from './playableCta';
import { VideoPlayer } from '../video/VideoAPI';

export interface PlayableRuntimeConfig extends RuntimeProjectSettings {
    app: App;
    module: ESEngineModule;
    canvas: HTMLCanvasElement;
    assets: Record<string, string>;
    /**
     * Logical path → embedded-asset key (`@uuid:<id>`), applied as aliases onto `assets`
     * so path-style refs resolve to the inlined data without duplicating it.
     */
    assetPathMap?: Record<string, string>;
    scenes: Array<{ name: string; data: SceneData }>;
    firstScene: string;
    /** Bitmask of render layers (0..31) that y-sort within the layer (Project Settings → Rendering). */
    ySortLayers?: number;
    /** Bitmask of render layers (0..31) that resolve by real depth (2.5D). */
    depthLayers?: number;
    /** Bitmask of render layers (0..31) drawn at full resolution after post-processing. */
    fullResolutionLayers?: number;
    manifest?: AddressableManifest | null;
    /** Where each atlas-packed frame sits on its page; without it a packed sprite draws the whole page. */
    catalog?: CatalogData;
    /** The packaged project's frame policy, applied after startup warm-up. */
    quality?: PackagedGameConfig['quality'];
    /** Draw the first scene with the canvas hidden until its shaders compile, waiting at most `timeoutMs`. */
    prewarmShaders?: { timeoutMs?: number; /** After each hidden frame: shaders still compiling, scene parts still to make. */ onProgress?: (pending: number, making: number) => void };
    /** Called just before the loop starts; where a page removes its start screen. */
    onBeforeRun?: () => void;
    readyAfter?: Promise<void>;
    /** Wraps the inlined source, so a host can answer for assets the file does not carry. */
    serve?: (source: RuntimeAssetSource) => RuntimeAssetSource;
}

function decodeDataUrlBinary(dataUrl: string): Uint8Array {
    const raw = atob(dataUrl.split(',')[1]);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
        bytes[i] = raw.charCodeAt(i);
    }
    return bytes;
}

export async function initPlayableRuntime(config: PlayableRuntimeConfig): Promise<void> {
    const { app, module, scenes, firstScene } = config;

    // The playable boot pre-creates the app, so layers are applied here rather than through createWebApp options.
    if (config.ySortLayers) module.renderer_setYSortLayers?.(config.ySortLayers >>> 0);
    if (config.depthLayers) module.renderer_setDepthLayers?.(config.depthLayers >>> 0);
    if (config.fullResolutionLayers) module.renderer_setFullResolutionLayers?.(config.fullResolutionLayers >>> 0);

    // Alias both spellings the cook may emit onto the same data-URL strings.
    const assets = { ...config.assets };
    const keyToPath = new Map<string, string>();
    for (const [logical, key] of Object.entries(config.assetPathMap ?? {})) {
        const data = assets[key];
        if (!data) continue;
        assets[logical] ??= data;
        assets[`/${logical}`] ??= data;
        // First logical path wins.
        const id = assetRefId(key);
        const ref = id ? UUID_REF_PREFIX + id : key;
        if (!keyToPath.has(ref)) keyToPath.set(ref, logical);
    }

    // `resolveRef` yields a logical path, not the bare @uuid key, so consumers that derive
    // sibling paths work (a Spine atlas names its pages relative to its own directory).
    const backend = new EmbeddedBackend(assets);
    const model = config.manifest && Object.keys(config.manifest.groups).length
        ? ManifestModel.fromJson(config.manifest) : undefined;
    const catalog = config.catalog ? Catalog.fromJson(config.catalog) : model && catalogForModel(model);
    const embeddedPath = (ref: string): string => {
        const uuid = assetRefId(ref);
        const portable = normalizeAssetPathSeparators(ref);
        const key = uuid !== null ? UUID_REF_PREFIX + uuid : portable.replace(/^(?:\.\/|\/(?!\/))/, '');
        return keyToPath.get(key) ?? (backend.has(key) ? key : backend.has(portable) ? portable : ref);
    };
    const resolveRefToPath = (ref: string) => catalog?.getAtlasFrame(ref)?.atlas ?? embeddedPath(ref);
    const inlined: RuntimeAssetSource = {
        backend,
        resolveRef: resolveRefToPath,
        resolveAddress: ref => model?.recordForRef(ref)?.asset.address ?? embeddedPath(ref),
        decodePixels: (path, _flip, maxEdge) => platformLoadImagePixels(backend.resolveUrl(path), maxEdge),
        listAssetPaths: () => Object.keys(assets),
        // The manifest still ships, carrying texture import settings as in other packaged realms.
        textureImportSettings: model?.textureImportLookup(),
        spineCulling: model?.spineCullingLookup(),
    };

    const source = config.serve ? config.serve(inlined) : inlined;

    if (app.hasResource(Audio)) {
        app.getResource(Audio).setAssetResolver((ref: string) => {
            const path = embeddedPath(ref);
            if (!backend.has(path)) return null;
            return decodeDataUrlBinary(backend.resolveUrl(path)).buffer as ArrayBuffer;
        });
    }

    // A video ref must resolve to its inlined data URL. The scene loader rebinds this per
    // load; binding it here too covers a play() before the first scene.
    if (app.hasResource(VideoPlayer)) {
        app.getResource(VideoPlayer).setRefResolver((ref) => backend.resolveUrl(resolveRefToPath(ref)));
    }

    await initRuntime({
        app,
        module,
        source,
        scenes,
        firstScene,
        ...runtimeProjectSettings(config),
        aspectRatio: config.canvas.width / config.canvas.height,
        manifest: model,
        catalog,
    });

    const bridge = playableAdBridge();
    if (bridge?.onActive) {
        const owner = {};
        let release: (() => void) | undefined;
        app.addPlugin({
            name: 'playable-network-lifecycle',
            build() {
                release = bridge.onActive!(active => {
                    setAppHostPaused(app, owner, !active);
                    if (app.hasResource(Input)) inputEventCallbacks(app.getResource(Input)).onInputCancel?.();
                    if (app.hasResource(Audio)) setAudioHostSuspended(app.getResource(Audio), owner, !active);
                });
            },
            cleanup() {
                release?.();
                setAppHostPaused(app, owner, false);
                if (app.hasResource(Audio)) setAudioHostSuspended(app.getResource(Audio), owner, false);
            },
        });
    }
    if (config.prewarmShaders) {
        // A playable has no splash, so the canvas itself is hidden and the page background shows.
        const style = config.canvas.style;
        const shown = style.visibility;
        style.visibility = 'hidden';
        try {
            const warmed = await warmShaders(app, { timeoutMs: config.prewarmShaders.timeoutMs, onProgress: config.prewarmShaders.onProgress });
            if (warmed.diagnostic) log.warn('playable', warmed.diagnostic);
        } catch (e) {
            log.warn('playable', 'shader warm-up failed', e);
        } finally {
            style.visibility = shown;
        }
    }
    applyPackagedRenderDemand(app, config);
    // A start screen that a throwing callback left up would cover the game for good.
    try { config.onBeforeRun?.(); } catch (e) { log.warn('playable', 'onBeforeRun failed', e); }
    await app.run();
    await config.readyAfter;
    bridge?.ready?.();
}
