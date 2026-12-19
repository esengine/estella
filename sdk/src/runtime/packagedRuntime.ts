// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    packagedRuntime.ts
 * @brief   The asset assembly every packaged realm (mini-game, native, cooked web) shares, plus `game.config.json`.
 *
 * The addressable manifest resolves refs to staged paths and builds the catalog. The code is
 * DOM-free and transport-free; the platform layer decides how bytes arrive.
 */

import type { QualityConfig } from '../render/quality';
import type { SkinCacheConfig } from '../render/skinCache';
import type { DebugChannelConfig } from './debugChannelProtocol';
import { platformReadTextFile, platformLoadImagePixels } from '../platform';
import { ManifestModel, type AddressableManifest } from '../asset/AddressableManifest';
import { Catalog, atlasCatalogFields, type CatalogEntry } from '../asset/Catalog';
import { FileSystemBackend, type Backend } from '../asset/Backend';
import type { ParsedTextureImportSettings } from '../asset/textureImportSettings';
import type { SpineCullingRect } from '../asset/spineImportSettings';
import { Audio } from '../audio/Audio';
import { parseThemeOverrides } from '../ui/theme/tokens';
import { VideoPlayer } from '../video/VideoAPI';
import type { App } from '../app/app';
import { warmShaders } from '../render/shaderWarmup';
import { log } from '../util/logger';
import type { RuntimeAssetSource } from './runtimeAssets';
import type { RuntimeInitConfig } from './runtimeLoader';
import { parseSceneJson } from '../scene/sceneFormat';
import { registerSideModule } from '../sideModules/registry';
import type { AotModuleConfig } from '../ecs/aot/AotSystems';
import { runtimeProjectSettings, type RuntimeProjectSettings } from './projectSettings';

/** The package omits the default dark theme and encodes overrides as hex colors. */
interface PackagedProjectSettings extends Omit<RuntimeProjectSettings, 'uiThemeOverrides'> {
    uiTheme?: 'light';
    uiThemeColors?: Record<string, string>;
}

/** `game.config.json`: the contract between the export that writes it and every runtime that reads it. */
export interface PackagedGameConfig extends PackagedProjectSettings {
    /** External Web distribution SDK selected by this export. */
    webChannel?: 'poki' | 'crazygames' | 'youtube';
    /** Public client encryption key for invited CrazyGames leaderboards; never a server API key. */
    leaderboardEncryptionKey?: string;
    /**
     * The graphics API a native host draws through, read by the host before any script runs: 'gles' (OpenGL ES 3 through
     * EGL) or 'webgpu' (Dawn on Vulkan). Absent, the host chooses: GLES on an Android below 12, Dawn elsewhere.
     */
    nativeGraphics?: 'gles' | 'webgpu';
    /** Project-relative path of the scene the game boots into. */
    entryScene: string;
    /** Every switchable scene (SceneManager name + cooked path); includes the entry. */
    scenes?: Array<{ name: string; path: string }>;
    /** Scenes the cook cut into cells, with their manifests; not in `scenes`, since a game never switches to a cell. */
    worlds?: Array<{ scene: string; manifest: string }>;
    /**
     * The project's bundled code, payload-relative. Absent means none, which is how a host tells "no
     * project script" from "the project script failed to load".
     */
    scripts?: string;
    /** Bitmask of render layers (0..31) that y-sort within the layer. */
    ySortLayers?: number;
    /** Bitmask of render layers (0..31) that resolve by real depth (2.5D). */
    depthLayers?: number;
    /** Bitmask of render layers (0..31) drawn at full resolution after post-processing. */
    fullResolutionLayers?: number;
    /** Project color space — 'linear' boots the linear-light pipeline. */
    colorSpace?: 'gamma' | 'linear';
    /** The curve the frame applies on the way to the display; absent = none. */
    outputTransform?: 'none' | 'aces' | 'neutral';
    /** Scene-target multisampling; absent ⇒ 4. The device clamps it to its capability. */
    msaaSamples?: number;
    /** The compute skin cache; absent ⇒ on, every mesh, 128 MB. */
    asyncCompute?: boolean;
    skinCache?: SkinCacheConfig;
    quality?: QualityConfig;
    /** GPU backend the build asks for; absent ⇒ WebGL2. A request for
     *  'webgpu' falls back where the machine cannot serve one. */
    renderBackend?: 'webgl2' | 'webgpu';
    threadedRendering?: boolean;
    /** Offer WebXR VR: an Enter VR button where the browser can present, drawn by the WebGL2 renderer a headset layer takes. */
    vr?: boolean;
    /** Design resolution and scale mode that letterbox the main camera without a UI Canvas; absent = no fit. */
    screenFit?: { designWidth: number; designHeight: number; scaleMode: number; matchWidthOrHeight: number };
    /** Its presence makes the runtime try to bring up a Steam client. */
    steamAppId?: number;
    /** The engine binary's decompressed size, for the boot bar: a compressing host's Content-Length undercounts. */
    engineBytes?: number;
    /** The package carries the engine built as plain JavaScript (wasm/esengine.asm.js),
     *  which the page loads where there is no WebAssembly. */
    engineJs?: boolean;
    /** The CDN root `remote`-group assets resolve against, and the storage key an applied update persists under. */
    hotUpdate?: { remoteRoot?: string; persistUpdateKey?: string };
    /**
     * Project-supplied native modules (`.esengine/modules/<id>/`) the export staged. Declared, since a mini-game
     * cannot list a directory and a playable has none; every transport resolves them like built-ins.
     */
    sideModules?: Array<{ id: string; file: string; globalName?: string }>;
    /** Package-relative paths to the compiled systems and their ABI manifest, when any were compiled. */
    aot?: AotModuleConfig;
    /** Where the editor that made this development build listens. Never written by a shipping export. */
    debugChannel?: DebugChannelConfig;
    /** Models shipped as recipes to bake on load: the file listing them, and the worker script that bakes one. */
    modelBakes?: { recipes: string; worker: string };
}

/** The packaged realm's resolved asset index — manifest, catalog, resolution. */
export interface PackagedAssetIndex {
    manifest: AddressableManifest;
    model: ManifestModel;
    /** Logical → staged mapping for loaders' inner refs; absent when assets are staged under logical paths. */
    catalog?: Catalog;
    /** Resolve any ref spelling (`@uuid:`, logical, "/"-rooted) to a staged path. */
    resolvePath(ref: string): string;
    /** The logical source path for any ref spelling, staged path included; recovers the directory a content-addressed rename hid. */
    addressOf(ref: string): string | null;
    /** Every staged asset path, for content-driven discovery (locale tables). */
    assetPaths(): string[];
    /** How a texture is sampled and 9-sliced, for any ref spelling. */
    textureImport(ref: string): ParsedTextureImportSettings | undefined;
    /** The culling bound shipped for a skeleton-atlas pair, for any ref spelling. */
    spineCulling(skeleton: string, atlas: string): SpineCullingRect | undefined;
}

/**
 * Registers the project modules this build staged so `sideModules.acquire(id)` resolves them. Each realm calls it
 * after reading its config and before anything acquires; the realms read config too differently to share a boot.
 */
export function registerPackagedSideModules(config: Pick<PackagedGameConfig, 'sideModules'>): void {
    for (const m of config.sideModules ?? []) {
        if (!m?.id || !m.file) continue;
        registerSideModule(m.id, m.globalName ? { file: m.file, globalName: m.globalName } : { file: m.file });
    }
}

/**
 * The attributes every host creates the engine's WebGL2 context with. Stencil is requested because
 * sprite masks need it; `preserveDrawingBuffer` is for a harness that reads a frame back.
 */
export function glContextAttributes(preserveDrawingBuffer = false): WebGLContextAttributes {
    return {
        alpha: false,
        antialias: true,
        depth: true,
        stencil: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer,
    };
}

/**
 * The options an App must be built with (shaders compile against the colour space; layer masks are set before
 * the first frame). Hosts spread this one projection so a new config field reaches every realm.
 */
export function packagedAppOptions(
    config: Pick<PackagedGameConfig,
        'ySortLayers' | 'depthLayers' | 'fullResolutionLayers' | 'colorSpace' | 'outputTransform' | 'screenFit'
        | 'msaaSamples' | 'quality' | 'skinCache' | 'asyncCompute'>,
): {
    ySortLayers?: number;
    depthLayers?: number;
    fullResolutionLayers?: number;
    colorSpace?: 'gamma' | 'linear';
    outputTransform?: 'none' | 'aces' | 'neutral';
    msaaSamples?: number;
    asyncCompute?: boolean;
    skinCache?: SkinCacheConfig;
    quality?: QualityConfig;
    screenFit?: PackagedGameConfig['screenFit'];
} {
    return {
        ySortLayers: config.ySortLayers,
        depthLayers: config.depthLayers,
        ...(config.fullResolutionLayers ? { fullResolutionLayers: config.fullResolutionLayers } : {}),
        colorSpace: config.colorSpace,
        outputTransform: config.outputTransform,
        msaaSamples: config.msaaSamples,
        ...(config.asyncCompute !== undefined ? { asyncCompute: config.asyncCompute } : {}),
        ...(config.skinCache ? { skinCache: config.skinCache } : {}),
        quality: config.quality,
        screenFit: config.screenFit,
    };
}

type PackagedBootFields = Pick<PackagedGameConfig, 'uiTheme' | 'steamAppId' | 'screenFit' | 'aot' | 'debugChannel'>;

/** @experimental Apply the package's frame policy after any startup warm-up. */
export function applyPackagedRenderDemand(app: App, config: Pick<PackagedGameConfig, 'quality'>): void {
    if (config.quality?.renderOnDemand) {
        app.pipeline?.demand.enable({ tailFrames: config.quality.renderOnDemandTail });
    }
}

/**
 * @experimental Runs between the first scene and the loop: an optional hidden shader warm-up, then the frame policy.
 * Editor Play runs it too, so on-demand rendering behaves as in the build. Hosts that cover the canvas wrap the warm-up themselves.
 */
export async function startPackagedRendering(
    app: App, config: Pick<PackagedGameConfig, 'quality'>, tag: string,
    warm: { onProgress?: (pending: number, making: number) => void } = {},
): Promise<void> {
    if (config.quality?.asyncShaderCompile && config.quality.prewarmShaders) {
        try {
            const warmed = await warmShaders(app, { timeoutMs: config.quality.prewarmTimeoutMs, onProgress: warm.onProgress });
            if (warmed.diagnostic) log.warn(tag, warmed.diagnostic);
        } catch (error) {
            log.warn(tag, 'shader warm-up failed', error);
        }
    }
    applyPackagedRenderDemand(app, config);
}

/** The {@link initRuntime} arguments a packaged config declares, applied to a live app; the twin of {@link packagedAppOptions}. */
export function packagedRuntimeInit(
    config: PackagedProjectSettings & PackagedBootFields,
): RuntimeProjectSettings & PackagedBootFields {
    return {
        ...runtimeProjectSettings(config),
        uiTheme: config.uiTheme,
        uiThemeOverrides: parseThemeOverrides(config.uiThemeColors),
        steamAppId: config.steamAppId,
        // Also in packagedAppOptions: the camera fit is construction state, but the window is sized on a live app.
        screenFit: config.screenFit,
        aot: config.aot,
        debugChannel: config.debugChannel,
    };
}

export function catalogFromManifest(manifest: AddressableManifest): Catalog | undefined {
    return catalogForModel(ManifestModel.fromJson(manifest));
}

/**
 * Assets with an `address` get a catalog buildPath, since content-addressed packs rename files. Atlas-packed
 * frames also register frame/uv under every ref spelling a scene can use.
 */
export function catalogForModel(model: ManifestModel): Catalog | undefined {
    const entries: Record<string, CatalogEntry> = Object.create(null);
    let tagged = false;
    for (const { key: uuid, asset } of model.entries()) {
        tagged ||= !!asset.labels?.length;
        const md = asset.metadata;
        const atlasFields = md?.atlasFrame && md.atlasPageWidth && md.atlasPageHeight
            ? atlasCatalogFields(
                { page: md.atlasPage, frame: md.atlasFrame, pageWidth: md.atlasPageWidth, pageHeight: md.atlasPageHeight, ...(md.atlasTrim ? { trim: md.atlasTrim } : {}) },
                asset.path,
            )
            : null;
        const tail = asset.streamTail ? { streamTail: asset.streamTail } : {};
        if (atlasFields || asset.streamTail) {
            entries[`@uuid:${uuid}`] = { type: asset.type, buildPath: asset.path, ...(atlasFields ?? {}), ...tail };
        }
        // A texture with a small copy is found by whatever spelling a load uses, the build path among them.
        if (asset.streamTail && model.assetByPath(asset.path) === asset) entries[asset.path] = { type: asset.type, buildPath: asset.path, ...tail };
        if (!asset.address || asset.address === asset.path) continue;
        entries[asset.address] = { type: asset.type, buildPath: asset.path, ...(atlasFields ?? {}), ...tail };
        entries[`/${asset.address}`] = { type: asset.type, buildPath: asset.path, ...(atlasFields ?? {}), ...tail };
    }
    return Object.keys(entries).length || tagged
        ? Catalog.fromJson({ version: 1, entries }).withManifestLabels(model) : undefined;
}

/** Read + index the packaged addressable manifest through the platform's reader. */
export async function loadPackagedAssetIndex(
    manifestPath = 'asset-manifest.json',
): Promise<PackagedAssetIndex> {
    const manifest = JSON.parse(await platformReadTextFile(manifestPath)) as AddressableManifest;
    return indexPackagedManifest(manifest);
}

/** Register the selected document under its own scene name and leave its siblings on disk until requested. */
export async function loadPackagedScenes(
    config: Pick<PackagedGameConfig, 'entryScene' | 'scenes' | 'worlds'>,
    index: Pick<PackagedAssetIndex, 'resolvePath'>, fallbackName: string, requested?: string | null,
): Promise<Pick<RuntimeInitConfig, 'scenes' | 'firstScene'>> {
    const declared = config.scenes ?? [];
    const entry = declared.find(scene => scene.path === config.entryScene) ?? { name: fallbackName, path: config.entryScene };
    const available = [entry, ...declared.filter(scene => scene.name !== entry.name)];
    return loadPackagedSceneList(available, index, requested || entry.name, config.worlds);
}

/** @internal Resolve scene files through the package index and read only the selected scene. */
export async function loadPackagedSceneList(
    available: readonly { name: string; path: string }[],
    index: Pick<PackagedAssetIndex, 'resolvePath'>,
    firstScene: string,
    worldFiles?: PackagedGameConfig['worlds'],
): Promise<Pick<RuntimeInitConfig, 'scenes' | 'firstScene'>> {
    const selected = available.find(scene => scene.name === firstScene);
    if (!selected) throw new Error(`[estella] no scene named "${firstScene}" in this package`);
    const selectedPath = index.resolvePath(selected.path);
    const data = parseSceneJson(await platformReadTextFile(selectedPath));
    const worlds = new Map(worldFiles?.map(world => [world.scene, world.manifest]));
    return {
        firstScene: selected.name,
        scenes: available.map(scene => ({
            name: scene.name,
            path: scene === selected ? selectedPath : index.resolvePath(scene.path),
            ...(scene === selected ? { data } : {}),
            ...(worlds.has(scene.name) ? { worldPath: worlds.get(scene.name) } : {}),
        })),
    };
}

/** {@link loadPackagedAssetIndex} over an already-parsed manifest. */
export function indexPackagedManifest(manifest: AddressableManifest): PackagedAssetIndex {
    const model = ManifestModel.fromJson(manifest);
    return { manifest, model, ...packagedLookups(model) };
}

function packagedLookups(model: ManifestModel): Omit<PackagedAssetIndex, 'manifest' | 'model'> {
    return {
        catalog: catalogForModel(model),
        resolvePath: (ref) => model.resolvePath(ref),
        addressOf: (ref) => {
            const asset = model.recordForRef(ref)?.asset;
            return asset ? (asset.address ?? asset.path) : null;
        },
        // Either spelling keeps the extension .eslocale discovery filters on.
        assetPaths: () => model.allAssets().map((a) => a.address ?? a.path),
        // Built once per index: rebuilding per ref would walk the whole manifest for every texture.
        textureImport: model.textureImportLookup(),
        spineCulling: model.spineCullingLookup(),
    };
}

/** Transport overrides for realms that do not read bytes off a device. */
export interface PackagedAssetSourceOptions {
    /** Where bytes come from; the platform's packaged-file reader by default. */
    backend?: Backend;
    /** Image → RGBA; the platform's decode by default. A cooked web build passes a fetch+blob decoder,
     *  since a cross-origin image taints the canvas and getImageData throws. */
    decodePixels?: RuntimeAssetSource['decodePixels'];
}

/** Manifest-driven ref resolution over the realm's transport, shared by every realm that ships cooked content. */
export function createPackagedAssetSource(
    index: PackagedAssetIndex,
    options: PackagedAssetSourceOptions = {},
): RuntimeAssetSource {
    let active: ReturnType<typeof packagedLookups> = index;
    return {
        backend: options.backend ?? new FileSystemBackend(),
        activateManifest(model, suppliedCatalog) {
            active = model === index.model ? index : packagedLookups(model ?? ManifestModel.empty());
            if (suppliedCatalog && suppliedCatalog !== index.catalog) return suppliedCatalog;
            return active.catalog ?? Catalog.empty();
        },
        decodePixels: options.decodePixels ?? ((path, _flip, maxEdge) => platformLoadImagePixels(path, maxEdge)),
        resolveRef: ref => active.resolvePath(ref),
        resolveAddress: ref => active.addressOf(ref),
        listAssetPaths: () => active.assetPaths(),
        textureImportSettings: ref => active.textureImport(ref),
        spineCulling: (skeleton, atlas) => active.spineCulling(skeleton, atlas),
    };
}

/** Routes audio and video refs through the same resolver as every other asset, so they get the logical→staged mapping. */
export function applyAssetRefResolvers(app: App, resolveRef: (ref: string) => string): void {
    if (app.hasResource(Audio)) app.getResource(Audio).setRefResolver(resolveRef);
    if (app.hasResource(VideoPlayer)) app.getResource(VideoPlayer).setRefResolver(resolveRef);
}
