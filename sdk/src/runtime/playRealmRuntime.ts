// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    playRealmRuntime.ts
 * @brief   Editor Play entry: the shipping runtime (`initRuntime`) driven by a live scene snapshot and a uuid→URL manifest.
 *
 * Play runs exactly what ships. The host imports the project bundle before booting, so
 * project components and systems are already registered here.
 */
import type { ParsedTextureImportSettings } from '../asset/textureImportSettings';
import type { App } from '../app/app';
import { PlantLevelSource } from '../foliage/plantGrowth';
import type { PlantLevelMaker } from '../foliage/plantLevels';
import type { ESEngineModule } from '../wasm';
import { initRuntime } from './runtimeLoader';
import { runtimeProjectSettings, type RuntimeProjectSettings } from './projectSettings';
import { cutWorld, resolvePrefabRoots, type CutWorld } from '../residency/cutWorld';
import { registryEntityFields } from '../residency/componentRefs';
import { deferFarProxies, farProxySceneName, farProxySettings, type FarProxyHost } from '../residency/farProxy';
import { decodeMesh, encodeMesh } from '../asset/meshFormat';
import type { RuntimeAssetSource } from './runtimeAssets';
import { AssetHttpError, HttpBackend, type Backend } from '../asset/Backend';
import { Catalog, type CatalogData } from '../asset/Catalog';
import { log } from '../util/logger';
import type { AddressableManifest, ManifestModel } from '../asset/AddressableManifest';
import type { PrefabAssetResolver, SceneData } from '../scene/scene';
import type { PrefabData } from '../prefab/types';
import { fetchDecodePixels } from '../asset/imageDecode';
import { applyAssetRefResolvers, indexPackagedManifest, startPackagedRendering } from './packagedRuntime';
import type { QualityConfig } from '../render/quality';
import { assetRefId, localAssetPathWithoutSuffix, normalizeAssetPathSeparators } from '../asset/AssetRegistry';

export interface PlayRealmRuntimeConfig extends RuntimeProjectSettings {
    app: App;
    module: ESEngineModule;
    canvas: HTMLCanvasElement;
    /** The current scene as RAW (`@uuid:`) SceneData — handles are realm-local. */
    sceneData: SceneData;
    /** Where the host keeps this realm's textures compressed (RuntimeAssetSource). */
    compressedTexture?: RuntimeAssetSource['compressedTexture'];
    /** Switchable scenes beyond the entry; `path` entries load on first switch. */
    extraScenes?: Array<{ name: string; data?: SceneData; path?: string }>;
    /** SceneManager name of the entry (default '__play'); pass the real name so game code can switch back to it. */
    entrySceneName?: string;
    /** Lowercased uuid → fetchable URL (e.g. `estella://project/<path>`). */
    assetManifest: Record<string, string>;
    /** Authored text files captured with the scene. Load them at their normal paths, including by UUID. */
    assetDocuments?: readonly { path: string; contents: string }[];
    /**
     * Logical path → staged path for cooked builds whose staging renamed files. Applied before extension
     * sniffing, so a .png staged as .ktx2 transcodes. Omit when files are served at logical paths.
     */
    assetPathMap?: Record<string, string>;
    /** Build-path catalog for the same cooked case, for loaders' inner refs (a material's shader). Omit with assetPathMap. */
    catalogData?: CatalogData | null;
    manifest?: AddressableManifest | null;
    /** CDN root `remote`-group assets resolve against — turns on hot-update delivery. */
    remoteRoot?: string;
    /** Storage key an applied hot-update persists under; boot restores it if present. */
    persistUpdateKey?: string;
    /** Base URL of the engine side-modules (physics.wasm, …); when set, physics loads on demand. */
    wasmBaseUrl?: string;
    /** Project-root URL for path-addressed assets (`audio.playSFX('assets/…')`), so they fetch from the
     *  project rather than the play-realm subdirectory. */
    assetBaseUrl?: string;
    /** Turn on per-phase / per-system frame timing (editor profiler; off in shipped games). */
    enableStats?: boolean;
    /** Simplifies far proxies as a build does; without it Play's proxies keep every triangle. */
    simplifyFarProxy?: FarProxyHost['simplify'];
    /** Makes plant levels a build would bake; without it Play draws those plants whole at every distance. */
    makePlantLevels?: PlantLevelMaker;
    /** The package's quality block: Play warms shaders and draws on demand as the build does. */
    quality?: QualityConfig;
    /** Scenes Play can open that an exported build does not ship (outside the scenes folder, or excluded from packaging). */
    unshippedScenes?: readonly string[];
}

/**
 * Resolves a play-realm asset ref to a fetchable URL. `@uuid:` refs and bare uuids (`.esanim` frames
 * serialize those) go through the manifest; other refs are project-relative and resolve against the
 * project root, not the `.esengine/play/` subdirectory.
 */
export function resolvePlayAssetRef(
    ref: string,
    manifest: Record<string, string>,
    assetBaseUrl?: string,
    pathMap?: Record<string, string>,
    model?: ManifestModel,
): string {
    const uuid = assetRefId(ref);
    if (uuid !== null) {
        const url = manifest[uuid];
        if (!url) throw new Error(`asset not in play manifest: ${ref}`);
        return url;
    }
    const portable = normalizeAssetPathSeparators(ref);
    // Cooked builds map a logical path to its staged file, possibly with a different extension.
    if (pathMap) {
        const file = portable.replace(/^\.?\//, '');
        const local = localAssetPathWithoutSuffix(portable);
        const staged = pathMap[ref] ?? pathMap[file]
            ?? (local === portable ? undefined : pathMap[local.replace(/^\.?\//, '')]);
        if (staged) return staged;
    }
    if (!pathMap && /[%?#]/.test(portable) && !portable.includes('://')) {
        const record = model?.recordForRef(portable, true);
        if (record && manifest[record.key]) return manifest[record.key];
    }
    const base = (assetBaseUrl ?? '').replace(/\/$/, '');
    // Idempotent: preload resolves a ref, then the loader resolves the result again.
    if (portable.includes('://') || (base && portable.startsWith(`${base}/`))) return portable;
    return base ? `${base}/${portable.replace(/^\//, '')}` : portable;
}

/** The manifest lookups a packaged build and editor Play read identically; built once per source. */
function manifestBackedSettings(index: ReturnType<typeof indexPackagedManifest>): Partial<RuntimeAssetSource> {
    return {
        resolveAddress: index.addressOf,
        textureImportSettings: index.textureImport,
        spineCulling: index.spineCulling,
    };
}

/**
 * Texture settings looked up by URL as well as path or uuid: a material resolves its textures beside its own URL.
 * Without this, data maps miss their settings and decode as colour.
 */
export function playRealmTextureSettings(
    lookup: (ref: string) => ParsedTextureImportSettings | undefined,
    manifest: Record<string, string>,
    assetBaseUrl?: string,
): (ref: string) => ParsedTextureImportSettings | undefined {
    const keyOf = new Map(Object.entries(manifest).map(([key, url]) => [url, key]));
    const base = assetBaseUrl?.replace(/\/$/, '');
    return (ref) => {
        const direct = lookup(ref);
        if (direct) return direct;
        const key = keyOf.get(ref);
        if (key !== undefined) return lookup(key);
        const path = base && ref.startsWith(`${base}/`) ? ref.slice(base.length + 1) : ref;
        const local = localAssetPathWithoutSuffix(path);
        return (path !== ref ? lookup(path) : undefined)
            ?? (local !== path ? lookup(normalizeAssetPathSeparators(local).replace(/^\//, '')) : undefined);
    };
}

/** Game-local files served under their normal asset paths, including captured documents and generated far proxies. */
export interface PlayMade {
    bytes: Map<string, Uint8Array>;
    later: Map<string, () => Promise<Uint8Array | null>>;
}

/** An http backend that answers some paths from what Play made: a world's far proxies, documents and meshes. */
class OverlayBackend extends HttpBackend {
    constructor(private readonly made_: PlayMade) {
        super({ baseUrl: '' });
    }

    private async made(path: string): Promise<Uint8Array | null> {
        for (const key of [path, this.resolveUrl(path)]) {
            const bytes = this.made_.bytes.get(key);
            if (bytes) return bytes;
            const make = this.made_.later.get(key);
            if (make) return make();
        }
        return null;
    }

    override async fetchBinary(path: string): Promise<ArrayBuffer> {
        const bytes = await this.made(path);
        return bytes ? bytes.slice().buffer : super.fetchBinary(path);
    }

    override async fetchText(path: string): Promise<string> {
        const bytes = await this.made(path);
        return bytes ? new TextDecoder().decode(bytes) : super.fetchText(path);
    }
}

async function readProxyMesh(backend: Backend, path: string) {
    let bytes: ArrayBuffer;
    try {
        bytes = await backend.fetchBinary(path);
    } catch (error) {
        if (error instanceof AssetHttpError && (error.status === 404 || error.status === 410)) return null;
        throw error;
    }
    // An unreadable mesh is skipped, as the cooker does; a transport failure above may succeed on retry.
    try { return decodeMesh(new Uint8Array(bytes)); }
    catch { return null; }
}

/**
 * Images go fetch → blob → decode, not `<img crossorigin>`: Chromium refuses CORS-mode images for custom
 * schemes like `estella://`, and a non-CORS image taints the canvas.
 */
function createPlayRealmSource(
    manifest: Record<string, string>,
    assetBaseUrl?: string,
    pathMap?: Record<string, string>,
    index?: ReturnType<typeof indexPackagedManifest>,
    compressedTexture?: RuntimeAssetSource['compressedTexture'],
    made: PlayMade = { bytes: new Map(), later: new Map() },
) {
    const backend = new OverlayBackend(made);
    const base = assetBaseUrl?.replace(/\/$/, '');
    const resolveRef = (ref: string) => resolvePlayAssetRef(ref, manifest, assetBaseUrl, pathMap, index?.model);
    return {
        backend,
        ...(compressedTexture ? { compressedTexture } : {}),
        decodePixels: (path, _flip, maxEdge) => fetchDecodePixels(backend.resolveUrl(path), maxEdge),
        resolveRef,
        resolveAddress: (ref) => {
            const url = resolveRef(ref);
            return base && url.startsWith(base + '/') ? url.slice(base.length + 1) : url;
        },
        // Both spellings keep the real extension, which is all .eslocale discovery filters on.
        listAssetPaths: () => (pathMap ? Object.keys(pathMap) : Object.values(manifest)),
        ...(index ? withUrlSettings(manifestBackedSettings(index), manifest, assetBaseUrl) : {}),
    } satisfies RuntimeAssetSource;
}

function withUrlSettings(settings: Partial<RuntimeAssetSource>, manifest: Record<string, string>, assetBaseUrl?: string): Partial<RuntimeAssetSource> {
    const lookup = settings.textureImportSettings;
    return lookup ? { ...settings, textureImportSettings: playRealmTextureSettings(lookup, manifest, assetBaseUrl) } : settings;
}

/**
 * Cuts the snapshot as a cook would, in memory since the played scene may be unsaved; null when it is not a world.
 */
export async function cutPlayWorld(
    scene: SceneData, sceneName: string, resolveRef: (ref: string) => string,
    readPrefab: (ref: string) => Promise<unknown | null> = async (ref) => {
        const response = await fetch(resolveRef(ref));
        return response.ok ? await response.json() as unknown : null;
    },
): Promise<CutWorld | null> {
    const resolvePrefab = await resolvePrefabRoots(scene, readPrefab);
    const cut = cutWorld(scene, sceneName, {
        // The realm has registered the project's components alongside the engine's.
        entityFieldsOf: registryEntityFields(),
        resolvePrefab,
    });
    if (cut !== null && cut.errors.length > 0) {
        // Refused rather than played whole: the same cut fails the build.
        throw new Error(
            `scene "${sceneName}" cannot be cut into cells, so it cannot be played `
            + `as the streamed world it declares:\n`
            + cut.errors.map((e) => `  ${e}`).join('\n'),
        );
    }
    return cut;
}

/**
 * Gives a cut world the far proxies a build would, each made by the cook's assembly only when the streamer first
 * fetches it, so start-up does not wait on the whole world. Served from `made` under the manifest's paths.
 */
export async function addPlayFarProxies(
    cut: CutWorld, scene: SceneData, resolveRef: (ref: string) => string, made: PlayMade,
    host: FarProxyHost,
): Promise<void> {
    const settings = farProxySettings(scene, cut);
    if (settings === null || settings.farDistance <= 0) return;
    // The initial scan caches prefab sources for the lazy builders, while the
    // scene preparation still owns the leases used by the runtime reader.
    const make = await deferFarProxies(cut, settings, host);
    for (const cell of cut.manifest.cells) {
        if (!cell.proxy) continue;
        const document = async (): Promise<Uint8Array> => {
            const proxy = await make(cell.name);
            for (const { path, mesh } of proxy?.meshes ?? []) {
                const bytes = encodeMesh(mesh);
                made.bytes.set(path, bytes);
                made.bytes.set(resolveRef(path), bytes);
            }
            const empty: SceneData = { version: 4, name: farProxySceneName(cell.name), entities: [] };
            return new TextEncoder().encode(JSON.stringify(proxy?.document ?? empty));
        };
        made.later.set(cell.proxy, document);
        made.later.set(resolveRef(cell.proxy), document);
    }
}

export async function initPlayRealmRuntime(config: PlayRealmRuntimeConfig): Promise<void> {
    const { app, module, canvas, sceneData, assetManifest, assetBaseUrl } = config;
    const life = app.signal;
    const made: PlayMade = { bytes: new Map(), later: new Map() };
    const index = config.manifest ? indexPackagedManifest(config.manifest) : undefined;
    const source = createPlayRealmSource(assetManifest, assetBaseUrl, config.assetPathMap, index,
                                         config.compressedTexture, made);
    const resolveRef = source.resolveRef;
    const readSourcePrefab: PrefabAssetResolver = async ref =>
        JSON.parse(await source.backend.fetchText(resolveRef(ref))) as PrefabData;
    for (const { path, contents } of config.assetDocuments ?? []) {
        const bytes = new TextEncoder().encode(contents);
        made.bytes.set(path, bytes);
        made.bytes.set(resolveRef(path), bytes);
    }
    applyAssetRefResolvers(app, resolveRef);
    if (config.makePlantLevels) app.insertResource(PlantLevelSource, { make: config.makePlantLevels });
    const entryName = config.entrySceneName ?? '__play';
    const unshipped = new Set(config.unshippedScenes ?? []);
    const warned = new Set<string>();
    const noteUnshipped = (name: string): void => {
        if (name === entryName || !unshipped.has(name) || warned.has(name)) return;
        warned.add(name);
        log.warn('play', `scene "${name}" opens in Play but an exported build does not ship it (outside the scenes folder, or excluded `
            + 'from packaging): switching to it there fails');
    };
    await initRuntime({
        app,
        module,
        source,
        manifest: config.manifest,
        remoteRoot: config.remoteRoot,
        persistUpdateKey: config.persistUpdateKey,
        catalog: config.catalogData ? Catalog.fromJson(config.catalogData) : undefined,
        scenes: [
            { name: entryName, data: sceneData },
            ...(config.extraScenes ?? []).filter((s) => s.name !== entryName),
        ],
        async prepareWorld(data, name, readPrefab) {
            noteUnshipped(name);
            const loadPrefab = readPrefab ?? readSourcePrefab;
            const cut = await cutPlayWorld(data, name, resolveRef, loadPrefab);
            if (cut) {
                life.throwIfAborted();
                await addPlayFarProxies(cut, data, resolveRef, made, {
                    loadPrefab,
                    readMesh: ref => readProxyMesh(source.backend, resolveRef(ref)),
                    drawAssetKey: ref => {
                        const record = index?.model?.recordForRef(ref);
                        return record ? '@uuid:' + record.key : ref;
                    },
                    simplify: config.simplifyFarProxy,
                });
            }
            return cut;
        },
        firstScene: entryName,
        aspectRatio: canvas.width / canvas.height,
        ...runtimeProjectSettings(config),
    });
    // Enabled before the loop so timing covers frame zero.
    if (config.enableStats) app.enableStats();
    await startPackagedRendering(app, config, 'play');
    // Stopped while loading: running now would revive a released App nothing can stop.
    life.throwIfAborted();
    await app.run();
}
