// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    runtimeLoader.ts
 * @brief   Runtime scene loader shared by every shipping realm and editor Play.
 */

import { SceneOwner } from '../ecs/component';
import { uses2DPhysics, uses3DPhysics } from './scenePhysicsUsage';
import { SceneEntityBatch } from '../scene/sceneHierarchy';
import { SceneAssetProgress } from '../scene/sceneAssetProgress';
import { parseSceneJson, requireSupportedSceneDocument, requireUnambiguousSceneHierarchy } from '../scene/sceneFormat';
import { bakesOf } from './bakes';
import { migrateOwnedSceneData, spawnAndLoadEntities, spawnAndLoadEntitiesJob, revealStagedEntities,
         updateCameraAspectRatio, sceneHasPrefabEntries, expandScenePrefabAssets, type SceneData, type SceneComponentData, type StagedSpawn,
         type PrefabAssetResolver, type SceneLoadProgressCallback, publishSceneTextureMetadata } from '../scene/scene';
import { registerDeferredInstances } from '../scene/deferredInstances';
import { runSceneLoad, scenePhaseRunner, SceneLoadAttempt } from '../scene/sceneLoadAttempt';
import { prepareSpawnOwnership, prepareSceneAuxiliaryAssets, type PreparedSpawnOwnership } from '../prefab/preparedAssetOwnership';
import type { PrefabData } from '../prefab/types';
import { recordSceneDocumentOrigins, enableSceneOrigins } from '../scene/sceneOrigins';
import { defineResource } from '../ecs/resource';
import type { Entity } from '../types';
import { getTheme, switchTheme, resolveThemeTokens, type ThemeOverrides } from '../ui';
import type { SceneAssetRefs } from '../asset/discoverAssets';
import type { ESEngineModule } from '../wasm';
import type { SpineWasmModule } from '../spine/SpineModuleLoader';
import type { SpineManager } from '../spine/SpineManager';
import type { PhysicsWasmModule } from '../physics/PhysicsModuleLoader';
import type { Physics2DPluginConfig } from '../physics/PhysicsTypes';
import type { Physics3DWasmModule } from '../physics3d/Physics3DModule';
import { applyAudioProjectConfig } from '../audio/AudioProjectConfig';
import type { RuntimeProjectSettings } from './projectSettings';
import type { App } from '../app/app';
import { surfaceSizeOf } from '../app/surface';
import { Assets as AssetsClass } from '../asset/Assets';
import { AssetScope } from '../asset/AssetLease';
import type { PrefabResult } from '../asset/AssetLoader';
import { Assets as AssetsResource, installRuntimeAssets } from '../asset/AssetPlugin';
import { basisTranscoderFor } from '../asset/basisWorkers';
import type { BasisTranscoder } from '../asset/compressed';
import { SceneLoadCancelled, SceneManager, publishWhenSceneReady,
         type SceneConfig, type SceneContext, type SceneRetirement } from '../scene/sceneManager';
import { readyMeshPrograms } from '../render/meshProgramReadiness';
import { waitForShaderCompiles } from '../render/shaderWarmup';
import type { RenderReadiness } from '../render/renderReadiness';
import { WorldStreaming } from '../residency/WorldStreamer';
import { persistentEntityRows } from '../residency/identity';
import { captureWorldMemoryComponents, WorldMemoryRes } from '../residency/worldMemory';
import type { WorldManifest } from '../residency/cells';
import { assertWorldManifest } from '../residency/manifest';
import type { CutWorld } from '../residency/cutWorld';
import { DEFAULT_GRAVITY, DEFAULT_FIXED_TIMESTEP, applyBuildRuntimeConfig } from '../defaults';
import { SpriteAnimation } from '../animation/SpriteAnimator';
import { Audio } from '../audio/Audio';
import { Achievements } from '../services/achievements';
import { getPlatform } from '../platform/base';
import { Localization, selectSystemLocale, type LocalizationAPI } from '../i18n/Localization';
import { configuredLocaleTables, LocalizationPlugin } from '../i18n/LocalizationPlugin';
import { platformLanguage } from '../platform';
import { flushPendingRegistrations, type Plugin } from '../app/app';
import { installHotUpdateRebind } from '../hotUpdateRebind';
import { log } from '../util/logger';
import { startDebugChannel, attachDebugChannel } from './debugChannelHook';
import type { DebugChannelConfig } from './debugChannelProtocol';
import type { AotModuleConfig } from '../ecs/aot/AotSystems';
import type { RuntimeAssetSource } from './runtimeAssets';
import type { SpineAssetInfo } from '../spine/loadSpineScene';
import type { SceneAssetResult } from '../asset/Assets';
import type { DragonBonesManager } from '../dragonbones/DragonBonesManager';
import {
    spineSupport, dragonBonesSupport, physicsSupport, physics3dSupport, videoSupport,
} from './sceneOptionals';
import type { DragonBonesAssetInfo } from '../dragonbones/loadDragonBonesScene';
import type { AddressableManifest, ManifestModel } from '../asset/AddressableManifest';
import type { Catalog } from '../asset/Catalog';
import { physics3dModuleId, type Physics3DBackend, type SideModuleId } from '../sideModules/registry';
import type { SideModule, SideModuleHost } from '../sideModules/host';
import { createAbort, type AbortHandle } from '../util/abort';
import { physics3DInstallConfig, type Physics3DWorldConfig } from '../physics3d/worldConfig';
import { setWorldUnitsPerMeter, setWorldGravity, REFERENCE_UNITS_PER_METER, STANDARD_GRAVITY } from '../ecs/worldUnits';

// =============================================================================
// Public Interface
// =============================================================================

export type { RuntimeAssetSource } from './runtimeAssets';

// =============================================================================
// Per-App runtime Assets channel
// =============================================================================

// A runtime keeps the Assets instance configured for its host across scene loads.
const runtimeAssetRealms = new WeakSet<AssetsClass>();
const automaticLocales = new WeakSet<LocalizationAPI>();

function sceneLocalization(app: App): LocalizationAPI {
    if (!app.hasResource(Localization)) {
        app.addPlugin(new LocalizationPlugin());
        automaticLocales.add(app.getResource(Localization));
    }
    return app.getResource(Localization);
}

/**
 * The per-App runtime `Assets`, loading through the realm's `RuntimeAssetSource`. Created once and installed
 * over the default AssetPlugin instance, whose HTTP and `<img>` decode cannot read these sources. Later scene
 * loads reuse it, so caches, refcounts and the manifest survive scene switches. The first load's `source`
 * wins: an App keeps one asset source for its lifetime.
 */
function ensureRuntimeAssets(
    app: App, module: ESEngineModule | null, source: RuntimeAssetSource, catalog?: Catalog,
): AssetsClass {
    if (app.hasResource(AssetsResource)) {
        const existing = app.getResource(AssetsResource);
        if (runtimeAssetRealms.has(existing)) return existing;
    }

    const assets = AssetsClass.create({
        backend: source.backend,
        activateManifest: source.activateManifest?.bind(source),
        module,
        catalog,
        getAudio: () => (app.hasResource(Audio) ? app.getResource(Audio) : null),
        getSpriteAnimation: () => (app.hasResource(SpriteAnimation) ? app.getResource(SpriteAnimation) : null),
        getLocalization: () => (app.hasResource(Localization) ? app.getResource(Localization) : null),
    });
    if (source.resolveRef) assets.setAssetRefResolver(source.resolveRef);
    if (source.resolveRef && app.hasResource(Audio)) {
        app.getResource(Audio).setRefResolver(
            ref => source.backend.resolveUrl(assets.resolveLoadPath(ref)),
            source.resolveAddress ?? source.resolveRef,
            assets.backend.prepareFile,
        );
    }

    const loader = assets.getTextureLoader();
    loader.setPixelDecoder((path, flip, maxEdge) => source.decodePixels(path, flip, maxEdge));
    if (source.compressedTexture) loader.setCompressedSource((path) => source.compressedTexture!(path));
    // Wired as AssetPlugin.build does, so eager and on-demand loads transcode alike.
    loader.setTranscoderProvider(() => basisTranscoderFor(app.sideModules));

    if (source.textureImportSettings) assets.setTextureImportSettingsResolver(ref => source.textureImportSettings!(ref));
    runtimeAssetRealms.add(assets);
    installRuntimeAssets(app, assets, () => runtimeAssetRealms.delete(assets));
    return assets;
}

// =============================================================================
// Public API
// =============================================================================

export interface LoadRuntimeSceneOptions {
    /** Completed asset preparations and their total, reported as this scene is read. */
    onProgress?: SceneLoadProgressCallback;
    /** Awaited between pieces of a preparation, so work after a fetch runs inside a frame's budget. Absent: at once. */
    gate?: () => Promise<void>;
    /** One of a streamed world's many scenes: its preload timing logs at debug level, since `delivery` holds the same numbers. */
    streamedPiece?: boolean;
    /** Authored ids in another document this scene may reference. See {@link SceneLoadOptions.externalEntities}. */
    externalEntities?: ReadonlyMap<number, Entity>;
    /** @internal External IDs to keep free during expansion, even before the targets are resident. */
    externalEntityIds?: Pick<ReadonlySet<number>, 'has'>;
    /** Where this load spent its time. See {@link SceneLoadOptions.onPhase}. */
    onPhase?: (phase: string, ms: number) => void;
    app: App;
    /** The wasm module, or null on a native host. */
    module: ESEngineModule | null;
    sceneData: SceneData;
    source: RuntimeAssetSource;
    spineModule?: SpineWasmModule | null;
    spineManager?: SpineManager | null;
    physicsModule?: PhysicsWasmModule | null;
    /** The project's 2D physics world config (gravity, solver, collision layers). */
    physicsConfig?: Physics2DPluginConfig;
    /** The 3D physics backend; selects the side module the 3D world is acquired from. Absent ⇒ Jolt. */
    physics3dBackend?: Physics3DBackend;
    /** The project's 3D world: scene units per metre and gravity (Project Settings → Physics → 3D). Absent ⇒ centimetre units, Earth gravity. */
    physics3dWorld?: Partial<Physics3DWorldConfig>;
    /** Installs 2D physics even for bodies only code spawns; OR-combined with a content scan. */
    physicsEnabled?: boolean;
    /** The project's 3D physics module is set to Include: a 3D world in every scene, for bodies only code spawns. */
    physics3dEnabled?: boolean;
    /** An already-resolved 3D physics module, for tests and headless hosts. */
    physics3dModule?: Physics3DWasmModule;
    /** Palette to select when publishing this scene; otherwise the current theme stays. */
    uiTheme?: 'dark' | 'light';
    /** Partial re-skin over the base theme, merged via {@link resolveThemeTokens}. */
    uiThemeOverrides?: ThemeOverrides;
    sceneName?: string;
}

export { sceneUsesPhysics, sceneUses3DPhysics } from './scenePhysicsUsage';

function hasSceneComponent(
    sceneData: SceneData, usesComponent: (component: SceneComponentData) => boolean, scope: 'authored' | 'spawned' = 'authored',
): boolean {
    for (const entity of sceneData.entities ?? []) {
        if (scope === 'spawned' && entity.visible === false) continue;
        for (const comp of entity.components ?? []) {
            if (usesComponent(comp)) return true;
        }
    }
    return false;
}

function usesI18n(comp: SceneComponentData): boolean {
    const data = comp.data as { i18nKey?: unknown; placeholderI18nKey?: unknown } | undefined;
    const key = comp.type === 'Text' ? data?.i18nKey
        : comp.type === 'TextInput' ? data?.placeholderI18nKey : undefined;
    return typeof key === 'string' && key.length > 0;
}

/** Whether any Text or TextInput binds a localization key; without the tables it would show the raw key. */
export function sceneUsesI18n(sceneData: SceneData): boolean {
    return hasSceneComponent(sceneData, usesI18n);
}

/** Cells can share the module read even when they have different lifetimes or world settings. */
const SceneModuleReads = defineResource<{
    lifetime: symbol;
    hosts: WeakMap<SideModuleHost, Map<SideModuleId, Promise<SideModule | null>>>;
}>(null!, 'SceneModuleReads');

function readSceneModule(app: App, host: SideModuleHost, lifetime: symbol, id: SideModuleId) {
    let state = app.hasResource(SceneModuleReads) ? app.getResource(SceneModuleReads) : undefined;
    if (!state || state.lifetime !== lifetime) {
        state = { lifetime, hosts: new WeakMap() };
        app.insertResource(SceneModuleReads, state);
    }
    let pending = state.hosts.get(host);
    if (!pending) {
        pending = new Map();
        state.hosts.set(host, pending);
    }
    const shared = pending.get(id);
    if (shared) return shared;
    const read = Promise.resolve().then(() => host.acquire(id)).finally(() => { pending.delete(id); });
    pending.set(id, read);
    return read;
}

async function prepareScenePhysics<T>(
    app: App, attempt: SceneLoadAttempt, id: SideModuleId, supplied: T | null | undefined,
    installs: Array<() => void>, support: { installed(app: App): boolean }, install: (module: T) => void,
): Promise<void> {
    attempt.assertCurrent();
    if (support.installed(app)) return;
    const host = app.sideModules;
    const module = supplied ?? (host
        ? await attempt.waitForShared(() => readSceneModule(app, host, attempt.lifetime, id)) as T | null
        : null);
    attempt.assertCurrent();
    if (support.installed(app)) return;
    if (module) installs.push(() => { if (!support.installed(app)) install(module); });
    else log.warn(id, `scene requires ${id} but this realm could not supply its physics module`);
}

/**
 * A scene load taken as far as it can go unseen. Preparation may own data and assets; only publication
 * creates entities, so a prepared scene is unobservable.
 *
 * @experimental
 */
export interface PreparedRuntimeScene {
    readonly name: string | undefined;
    /** @internal The world that acquired the prepared handles. */
    readonly lifetime?: symbol;
    /** What publication still needs; nothing here is in the world. */
    readonly options: LoadRuntimeSceneOptions;
    /** @internal Ready modules whose world settings take effect when this scene publishes. */
    readonly physicsInstalls?: ReadonlyArray<() => void>;
    /** @internal Transfer prepared translations only when the scene takes ownership of its content. */
    readonly publishLocalization?: (handoff: () => void, assertPublishing: () => void) => Promise<void>;
    readonly sceneData: SceneData;
    readonly assetResult: SceneAssetResult;
    readonly retainEntityAssets?: () => PreparedSpawnOwnership;
    /** @internal Dependencies to transfer with the published scene scope. */
    readonly auxiliaryAssets?: ReturnType<typeof prepareSceneAuxiliaryAssets>;
    readonly spineManager: SpineManager | null;
    readonly spineAssetInfo: Map<string, SpineAssetInfo>;
    readonly dragonBonesManager: DragonBonesManager | null;
    readonly dragonBonesAssetInfo: Map<string, DragonBonesAssetInfo>;
    readonly discovered: SceneAssetRefs;
}

/** Apps already told that physics is not installed (see prepareRuntimeScene). */
const saidNoPhysics = new WeakSet<App>();

/**
 * Fetches, expands, acquires and readies subsystems for a scene without creating entities. The result
 * owns the receipts: publishing moves them to the scene, discarding gives them back, never both.
 *
 * @experimental
 */
export function prepareRuntimeScene(options: LoadRuntimeSceneOptions, sceneOwned = false): Promise<PreparedRuntimeScene> {
    const attempt = new SceneLoadAttempt(options.app.world, options.sceneName ?? options.sceneData.name);
    return prepareWithAttempt(options, sceneOwned, attempt);
}

type SceneLoadIntent = 'prepare' | 'load';
type SceneDocumentOwnership = 'borrowed' | 'owned';

function prepareWithAttempt(options: LoadRuntimeSceneOptions, sceneOwned: boolean, attempt: SceneLoadAttempt,
    intent: SceneLoadIntent = 'prepare', document: SceneDocumentOwnership = 'borrowed'): Promise<PreparedRuntimeScene> {
    return runSceneLoad(attempt, () => readRuntimeScene(options, attempt, sceneOwned, intent, document));
}

async function readRuntimeScene(
    options: LoadRuntimeSceneOptions, attempt: SceneLoadAttempt, sceneOwned: boolean, intent: SceneLoadIntent, document: SceneDocumentOwnership,
): Promise<PreparedRuntimeScene> {
    const { app, module, source, physicsConfig, physicsEnabled, sceneName } = options;
    const onPhase = attempt.observe(options.onPhase);
    const timed = scenePhaseRunner(onPhase);
    // A phase is charged its own time, not the frames it waited for a turn.
    const gate = options.gate;
    const turn = async (): Promise<void> => {
        if (gate) {
            const began = onPhase ? performance.now() : 0;
            await attempt.waitForShared(gate);
            if (onPhase) onPhase('wait', performance.now() - began);
        }
        attempt.assertCurrent();
    };

    // SpinePlugin owns the manager, so every realm loads through one; an explicit option wins for tests.
    const spine = spineSupport();
    const spineManager = options.spineManager ?? spine?.manager(app) ?? null;

    // Cooked scenes keep prefab refs; expand them as authoring does before discovery.
    let runtimeAssets: AssetsClass | undefined;
    // Resolution writes handles over authored refs. Only a freshly parsed private document can be used in place.
    let sceneData = options.sceneData;
    let copyMs = 0;
    if (document === 'borrowed') {
        const copyBegan = onPhase ? performance.now() : 0;
        sceneData = JSON.parse(JSON.stringify(sceneData)) as SceneData;
        if (onPhase) copyMs = performance.now() - copyBegan;
    }
    if (sceneHasPrefabEntries(sceneData)) {
        await turn();
        const assets = runtimeAssets = ensureRuntimeAssets(app, module, source);
        const externalIds = options.externalEntityIds ?? options.externalEntities;
        sceneData = await timed('prefab', () => expandScenePrefabAssets(sceneData, assets, attempt, externalIds));
        attempt.assertCurrent();
    }
    // A streamed cell as the world remembers it: destroyed entities removed, changed ones restored, before spawning.
    let fromVersion: number | undefined;
    if (app.hasResource(WorldMemoryRes)) {
        fromVersion = requireSupportedSceneDocument(sceneData);
        sceneData = app.getResource(WorldMemoryRes).adapt(sceneName ?? '', sceneData);
    }

    // Normalize older component names once, for discovery, subsystem selection and spawn alike.
    const migrationBegan = onPhase ? performance.now() : 0;
    migrateOwnedSceneData(sceneData, fromVersion);
    if (onPhase) onPhase('migrate', copyMs + performance.now() - migrationBegan);

    await turn();
    // Both a packaged scene switch and a streamed cell prepare before publication.
    requireUnambiguousSceneHierarchy(sceneData);
    const discoverBegan = onPhase ? performance.now() : 0;

    // Per-App and installed as the resource, so runtime `@uuid:` resolvers (the tilemap plugin) share the preload's caches.
    const sceneAssets = runtimeAssets ?? ensureRuntimeAssets(app, module, source);
    // Video refs resolve like every asset, then through the backend: a video element needs a URL it can open
    // (the inlined data URL in a single-file playable).
    if (source.resolveRef) {
        const backend = sceneAssets.backend;
        videoSupport()?.setRefResolver(app, ref => backend.resolveUrl(sceneAssets.resolveLoadPath(ref)), backend);
    }
    const sceneRef = (ref: string) => sceneAssets.sceneAssetRef(ref) ?? ref;
    const dragonBones = dragonBonesSupport();
    let discovered!: SceneAssetRefs;
    let pairCount = 0;
    let assetsBegan: number | undefined;
    const report = options.onProgress;
    let completed = 0, total = 0;
    const regularProgress: SceneLoadProgressCallback | undefined = report && ((loaded, regularTotal) => {
        attempt.assertCurrent();
        completed = loaded;
        total = regularTotal + pairCount;
        report(completed, total);
    });
    const finishPairs = report && ((count = 1) => {
        attempt.assertCurrent();
        completed += count;
        report(completed, total);
    });
    let assetResult: SceneAssetResult;
    try {
        assetResult = await attempt.preloadAssets(() => sceneAssets.preloadSceneAssets(sceneData, regularProgress, {
            skipSpine: true, summary: options.streamedPiece ? 'debug' : 'info',
            entityOwnership: sceneOwned ? 'auxiliary' : true,
            assertCurrent: () => attempt.assertCurrent(),
            onDiscover(authored) {
                // Both skeletal runtimes bind by the spelling still on the component.
                discovered = authored;
                if (app.sideModules) pairCount = (spine ? authored.spines.length : 0)
                    + (dragonBones ? authored.dragonBones.length : 0);
                if (onPhase) {
                    onPhase('discover', performance.now() - discoverBegan);
                    assetsBegan = performance.now();
                }
            },
        }));
    } finally {
        if (onPhase && assetsBegan !== undefined) onPhase('assets', performance.now() - assetsBegan);
    }
    await turn();
    attempt.assertCurrent();
    const retainEntityAssets = sceneOwned ? undefined
        : prepareSpawnOwnership(sceneData, assetResult, sceneAssets.entityScopes, sceneRef);
    const auxiliaryAssets = prepareSceneAuxiliaryAssets(sceneData, assetResult, sceneRef);
    sceneAssets.resolveSceneAssetPaths(sceneData, assetResult);

    // Spine comes through `app.sideModules` (fetched wasm on the web, compiled in on a device), so what
    // matters is having an acquirer, not a wasm engine module.
    if (!app.sideModules && discovered.spines.length > 0) {
        log.warn('scene', `${discovered.spines.length} spine asset(s) skipped — `
            + 'this realm has no optional-module host to load a Spine runtime from');
    }
    const transcoderProvider = (): Promise<BasisTranscoder | null> => basisTranscoderFor(app.sideModules);
    const subsystemsBegan = onPhase ? performance.now() : 0;
    // The receipts join this scene's scope, so a second scene of one Spine asset reuses its uploaded pages.
    if (discovered.spines.length > 0 && !spine) {
        log.warn('scene', `${discovered.spines.length} Spine asset(s) skipped — this build ships`
            + ' without the Spine runtime');
    }
    const spineAssetInfo = app.sideModules && spine
        ? await spine.load(module, source, spineManager, discovered.spines, transcoderProvider,
                           { assets: assetResult.textureReader ?? sceneAssets, scope: assetResult.scope }, finishPairs)
        : new Map<string, SpineAssetInfo>();
    attempt.assertCurrent();

    // The DragonBones manager is acquired only for a scene with an armature, since that fetches its wasm.
    let dragonBonesManager: DragonBonesManager | null = null;
    let dragonBonesAssetInfo = new Map<string, DragonBonesAssetInfo>();
    if (discovered.dragonBones.length > 0) {
        if (!app.sideModules) {
            log.warn('scene', `${discovered.dragonBones.length} DragonBones asset(s) skipped — `
                + 'this realm has no optional-module host to load the DragonBones runtime from');
        } else {
            dragonBonesManager = (await dragonBones?.acquire(app)) ?? null;
            attempt.assertCurrent();
            if (!dragonBonesManager) {
                log.warn('scene', dragonBones
                    ? 'DragonBones assets present but the runtime could not be loaded'
                    : 'DragonBones assets present but this build ships without the runtime');
                if (dragonBones) finishPairs?.(discovered.dragonBones.length);
            } else {
                dragonBonesAssetInfo = await dragonBones!.load(
                    module, source, discovered.dragonBones, transcoderProvider, assetResult.textureReader ?? sceneAssets, assetResult.scope, finishPairs);
                attempt.assertCurrent();
            }
        }
    }

    // Publication installs the first live scene's world on each solver.
    const physicsInstalls: Array<() => void> = [];
    const wantsPhysics = !!physicsEnabled || hasSceneComponent(sceneData, uses2DPhysics, 'spawned');
    if (!wantsPhysics) {
        // Once per app, or a streamed world logs it for every cell.
        if (!saidNoPhysics.has(app)) {
            saidNoPhysics.add(app);
            log.info('physics', 'not installed — not declared (features.physics) and scene has no physics components');
        }
    } else {
        const physics = physicsSupport();
        if (!physics) log.warn('physics', 'wanted, but this build ships without the 2D physics runtime');
        else {
            await prepareScenePhysics(app, attempt, 'physics', options.physicsModule, physicsInstalls, physics, module2d => {
                const gravity = physicsConfig?.gravity ?? { ...DEFAULT_GRAVITY };
                const config: Physics2DPluginConfig = {
                    gravity,
                    fixedTimestep: physicsConfig?.fixedTimestep ?? DEFAULT_FIXED_TIMESTEP,
                    subStepCount: physicsConfig?.subStepCount ?? 4,
                    contactHertz: physicsConfig?.contactHertz ?? 120,
                    contactDampingRatio: physicsConfig?.contactDampingRatio ?? 10,
                    contactSpeed: physicsConfig?.contactSpeed ?? 10,
                };
                // Only fields the project set, so the plugin's defaults apply otherwise.
                if (physicsConfig?.collisionLayerMasks) config.collisionLayerMasks = physicsConfig.collisionLayerMasks;
                if (physicsConfig?.enableSleep !== undefined) config.enableSleep = physicsConfig.enableSleep;
                if (physicsConfig?.enableContinuous !== undefined) config.enableContinuous = physicsConfig.enableContinuous;
                physics.install(app, config, module2d);
                log.info('physics', `installed (gravity ${gravity.x}, ${gravity.y})`);
            });
        }
    }

    // 3D gates independently of 2D. A project whose 3D module is set to Include gets a world in every scene,
    // since bodies only code spawns leave no component to find; that same setting ships the module.
    if (options.physics3dEnabled || hasSceneComponent(sceneData, uses3DPhysics, 'spawned')) {
        const physics = physics3dSupport();
        if (!physics) log.warn('physics3d', 'the project or the scene asks for 3D physics but this build ships without the 3D physics runtime');
        else {
            await prepareScenePhysics(app, attempt, physics3dModuleId(options.physics3dBackend), options.physics3dModule,
                physicsInstalls, physics, module3d => {
                    const config = physics3DInstallConfig(options.physics3dWorld, physicsConfig);
                    physics.install(app, module3d, config);
                    log.info('physics3d', `installed (${config.pixelsPerUnit ?? 100} units per metre)`);
                });
        }
    }

    // Decode through the realm's registry. Other scenes may be playing throughout this preparation.
    attempt.assertCurrent();
    let publishLocalization: PreparedRuntimeScene['publishLocalization'];
    if (hasSceneComponent(sceneData, usesI18n, 'spawned')) {
        // A direct load lets the player choose a language while its first scene boots.
        if (intent === 'load') sceneLocalization(app);
        const tables = (source.listAssetPaths?.() ?? []).filter(p => p.toLowerCase().endsWith('.eslocale'));
        const check = () => {
            attempt.assertCurrent();
            if (app.getResource(AssetsResource) !== sceneAssets) throw new SceneLoadCancelled(sceneName ?? sceneData.name);
        };
        const prepared = await attempt.waitForShared(() =>
            sceneAssets.prepareProjectLocaleTables(configuredLocaleTables(app), tables, assetResult.scope, check));
        publishLocalization = async (handoff, assertPublishing) => {
            const service = await prepared.publishAfter(handoff, () => sceneLocalization(app),
                () => configuredLocaleTables(app), assertPublishing);
            check();
            assertPublishing();
            if (app.getResource(Localization) !== service) return;
            if (!tables.length && !service.availableLocales().length) {
                log.warn('i18n', 'scene binds a localization key but this realm has no locale tables or inline catalogs');
            }
            if (automaticLocales.has(service)) selectSystemLocale(service, platformLanguage);
        };
    }

    if (onPhase) onPhase('subsystems', performance.now() - subsystemsBegan);

    return {
        name: sceneName, lifetime: attempt.lifetime, options, sceneData, assetResult, retainEntityAssets, auxiliaryAssets,
        spineManager, spineAssetInfo, dragonBonesManager, dragonBonesAssetInfo, discovered, physicsInstalls, publishLocalization,
    };
}


interface PublicationTarget {
    externalEntities?: ReadonlyMap<number, Entity> | (() => ReadonlyMap<number, Entity> | undefined);
    context?: SceneContext | null;
}

type SpreadSceneSpawn = (job: Generator<number, StagedSpawn, void>) => Promise<StagedSpawn>;

function assertSceneContext(app: App, context?: SceneContext | null): void {
    if (!context || !app.hasResource(SceneManager)) return;
    const manager = app.getResource(SceneManager);
    if (manager.getScene(context.name) !== context || manager.getSceneStatus(context.name) === 'unloading') {
        throw new SceneLoadCancelled(context.name);
    }
}

function sceneAttempt(app: App, name: string, context?: SceneContext | null): SceneLoadAttempt {
    return new SceneLoadAttempt(app.world, name, context
        ? { signal: context.signal, check: () => assertSceneContext(app, context) } : undefined);
}

function guardedAssetProgress(
    assertCurrent: () => void, observer?: SceneLoadProgressCallback, scene?: SceneLoadProgressCallback,
): SceneLoadProgressCallback | undefined {
    if (!observer && !scene) return undefined;
    return (loaded, total) => {
        assertCurrent();
        observer?.(loaded, total);
        if (scene && scene !== observer) {
            assertCurrent();
            scene(loaded, total);
        }
    };
}

/**
 * Brings a prepared scene into the world. Its entities only come into existence here, so no system ever
 * sees a half-arrived cell.
 *
 * @experimental
 */
export function publishRuntimeScene(
    prepared: PreparedRuntimeScene,
    // Resolve the current scene and external references at publication. Prepared
    // native resources belong to the registry in which they were acquired.
    now?: PublicationTarget,
    /**
     * Spreads the spawn over frames (a streamed cell). The roots stay inactive until the end of the call and switch on
     * whole, so nothing sees the scene half arrived.
     */
    spread?: SpreadSceneSpawn,
): Promise<void> {
    const { app, sceneName } = prepared.options;
    const context = now?.context !== undefined ? now.context
        : sceneName && app.hasResource(SceneManager) ? app.getResource(SceneManager).getScene(sceneName) : null;
    const attempt = sceneAttempt(app, prepared.name ?? prepared.sceneData.name, context);
    return runSceneLoad(attempt, () =>
        publishPreparedScene(prepared, attempt, { ...now, context }, spread), prepared.assetResult, () => {
        const { uiTheme, uiThemeOverrides } = prepared.options;
        if (uiTheme || uiThemeOverrides || prepared.sceneData.textureMetadata) {
            publishWhenSceneReady(context, () => publishRuntimeAppearance(prepared, attempt));
        }
    });
}

function publishRuntimeAppearance(prepared: PreparedRuntimeScene, attempt: SceneLoadAttempt): void {
    const { sceneData, assetResult, options } = prepared;
    const { app: { world }, uiTheme, uiThemeOverrides, onPhase } = options;
    if (!uiTheme && !uiThemeOverrides) {
        publishSceneTextureMetadata(sceneData, assetResult);
        return;
    }
    const theme = resolveThemeTokens(uiTheme ?? 'dark', uiThemeOverrides);
    const previous = getTheme(world);
    const report = attempt.observe(onPhase);
    const began = report ? performance.now() : 0;
    try {
        switchTheme(world, theme);
        report?.('theme', performance.now() - began);
        publishSceneTextureMetadata(sceneData, assetResult);
    } catch (error) {
        // A synchronous observer can reject publication, reset the world, or choose a different palette.
        if (world.entityLifetime === attempt.lifetime && getTheme(world) === theme) {
            try { switchTheme(world, previous); }
            catch (restoreError) { log.warn('scene', 'Could not restore the previous UI theme', restoreError); }
        }
        throw error;
    }
}

async function publishPreparedScene(
    prepared: PreparedRuntimeScene, attempt: SceneLoadAttempt,
    now: PublicationTarget, spread?: SpreadSceneSpawn,
): Promise<void> {
    const { sceneData, assetResult, spineManager, spineAssetInfo,
            dragonBonesManager, dragonBonesAssetInfo } = prepared;
    const { app, module, sceneName } = prepared.options;
    if (prepared.lifetime !== undefined && prepared.lifetime !== attempt.lifetime) {
        throw new SceneLoadCancelled(sceneName ?? sceneData.name);
    }
    const onPhase = attempt.observe(prepared.options.onPhase);
    const links = now.externalEntities;
    const externalEntities = (typeof links === 'function' ? links() : links) ?? prepared.options.externalEntities;
    attempt.assertCurrent();
    const timed = scenePhaseRunner(onPhase);
    const hasSceneManager = !!sceneName && app.hasResource(SceneManager);
    const ctx = now.context;
    const assertCurrent = () => attempt.assertCurrent();
    /** Synchronous `timed`: the async one would open a microtask gap where another cell's publication could interleave. */
    const mark = <T>(phase: string, run: () => T): T => {
        assertCurrent();
        if (!onPhase) return run();
        const began = performance.now();
        try { return run(); } finally { onPhase(phase, performance.now() - began); }
    };
    let staged: StagedSpawn | null = null;
    let entityMap: Map<number, Entity>;
    const captureMemory = captureWorldMemoryComponents(app, sceneName);
    if (spread) {
        const spawning: StagedSpawn = { entities: new Map(), hidden: [] };
        const job = spawnAndLoadEntitiesJob(app.world, sceneData, externalEntities, onPhase, true, spawning, undefined, attempt, captureMemory);
        try { staged = await spread(job); }
        finally { job.return(spawning); }
        entityMap = staged.entities;
    } else {
        entityMap = await timed('spawn', () =>
            spawnAndLoadEntities(app.world, sceneData, externalEntities, onPhase, undefined, attempt, captureMemory));
    }
    assertCurrent();
    app.getResource(AssetsResource).trackSceneAssetReferences(sceneData, entityMap, app.world);
    registerDeferredInstances(app.world, sceneData.deferredInstances, entityMap, externalEntities);
    // A no-op unless something tracks origins (an editor inspecting its running game).
    mark('origins', () => recordSceneDocumentOrigins(app, entityMap, sceneName));

    const cppRegistry = app.world.getCppRegistry();
    // Fold the loaded transforms into world matrices once, before the first frame.
    // Native hosts run their own TransformSystem each frame instead.
    if (cppRegistry && module) {
        mark('transform', () => module.transform_update(cppRegistry));
    }

    const spine = spineSupport();
    if (spineManager && cppRegistry && spine) {
        await timed('spine', () => spine.apply({ spineManager, sceneData, entityMap, registry: cppRegistry, assetInfo: spineAssetInfo }));
        assertCurrent();
    }

    if (dragonBonesManager) {
        mark('dragonbones', () => dragonBonesSupport()!.apply({
            manager: dragonBonesManager, sceneData, entityMap, assetInfo: dragonBonesAssetInfo,
        }));
    }

    if (hasSceneManager) {
        // Adopted so unload/switchTo despawns them; SceneOwner alone is only the persistence tag.
        mark('adopt', () => {
            for (const entity of entityMap.values()) {
                assertCurrent();
                if (ctx) ctx.adopt(entity);
                else app.world.insert(entity, SceneOwner, { scene: sceneName, persistent: false });
            }
        });
    }

    const handoff = () => {
        // A staged scene switches on whole, after its final localized assets are ready.
        if (staged) {
            const whole = staged;
            mark('reveal', () => revealStagedEntities(app.world, whole));
        }
        assertCurrent();
        if (ctx) {
            ctx.trackAssetScope(assetResult.scope, prepared.auxiliaryAssets?.(app.world, entityMap));
        } else {
            const ownership = prepared.retainEntityAssets?.();
            if (ownership) {
                try { ownership.attach(app.world, entityMap); }
                finally { ownership.release(); }
            } else if (app.hasResource(AssetsResource)) {
                // A prepared managed scene can be published without its planned scene owner.
                const scopes = app.getResource(AssetsResource).entityScopes;
                const auxiliary = prepared.auxiliaryAssets?.(app.world, entityMap);
                for (const entity of entityMap.values()) {
                    if (app.world.valid(entity)) scopes.retainFromScene(app.world, entity, assetResult.scope, auxiliary?.get(entity));
                }
            }
            assetResult.scope.releaseAll();
        }
        // Only a scene that handed off its assets and entities can choose a solver and its world settings.
        for (const install of prepared.physicsInstalls ?? []) {
            assertCurrent();
            install();
        }
        assertCurrent();
        assetResult.publishTextureImports?.();
    };
    const publishLocalization = prepared.publishLocalization;
    if (publishLocalization) await attempt.waitForShared(() => publishLocalization(handoff, assertCurrent));
    else handoff();
}

/** Prepares a scene and publishes it: what every caller outside residency wants. */
export async function loadRuntimeScene(options: LoadRuntimeSceneOptions): Promise<void> {
    const { app, sceneName } = options;
    const context = sceneName && app.hasResource(SceneManager) ? app.getResource(SceneManager).getScene(sceneName) : null;
    const attempt = sceneAttempt(app, sceneName ?? options.sceneData.name, context);
    const onProgress = guardedAssetProgress(() => attempt.assertCurrent(), options.onProgress, context?.reportAssetProgress);
    const prepared = await prepareWithAttempt({ ...options, onProgress }, !!context, attempt, 'load');
    await publishRuntimeScene(prepared, { context });
}


/** A streamed cell's scene: brought in and taken out over frames, under the frame's budget (see `createRuntimeSceneConfig`). */
export interface StreamedSceneOptions {
    /** The label shown for this work in the status bar or a loading screen. */
    label?: string;
}

/** Despawns `doomed` one entity a step, yielding how far along it is. */
function* despawnJob(retirement: SceneRetirement, doomed: readonly Entity[]): Generator<number, void, void> {
    for (let i = 0; i < doomed.length; i++) {
        retirement.despawn(doomed[i]!);
        yield (i + 1) / doomed.length;
    }
}

export function createRuntimeSceneConfig(
    name: string,
    sceneData: SceneData | undefined,
    options: Omit<LoadRuntimeSceneOptions, 'sceneData' | 'sceneName'> & {
        /** Prepare document bytes and optionally install their companion world once the scene has published. */
        prepareDocument?: (data: SceneData, assertActive: () => void, onPublish: (install: () => void) => void,
            readPrefab: PrefabAssetResolver) => Promise<SceneData>;
    },
    scenePath?: string,
    /** Present for a streamed cell: its publication and its unload are spread over frames (see {@link StreamedSceneOptions}). */
    streamed?: StreamedSceneOptions,
): SceneConfig {
    return createRuntimeSceneConfigWithData(name, () => sceneData, options, scenePath, streamed);
}

function createRuntimeSceneConfigWithData(
    name: string,
    preloadedData: () => SceneData | undefined,
    options: Parameters<typeof createRuntimeSceneConfig>[2],
    scenePath?: string,
    streamed?: StreamedSceneOptions,
): SceneConfig {
    // Options set later on the config (`externalEntities`, `onPhase`) are read through it. The config is the
    // per-scene object, so a prepared cell has one owner to release it.
    type ReadyScene = PreparedRuntimeScene & { publishDocument?: () => void };
    interface ContentVersion {
        runtimeAssets: AssetsClass | undefined;
        manifest: ManifestModel | null;
        remoteRoot: string | undefined;
    }
    interface Preparation extends ContentVersion {
        done: Promise<ReadyScene>;
        progress: SceneAssetProgress;
        ready?: PreparedRuntimeScene;
        cancel: AbortHandle;
        attempt: SceneLoadAttempt;
        assertOwner?: () => void;
    }
    let preparation: Preparation | undefined;
    // The one job in hand (arrival or departure). Urgency reaches the budget only while there is work to speed.
    let spreading: { finish: () => void } | null = null;
    let urgent = false;
    // Rushed before its job began: the job finishes as soon as it starts. Cleared once no longer urgent.
    let rushed = false;
    const label = streamed?.label ?? name;
    const overFrames = async <T>(what: string, job: Generator<number, T, void>): Promise<T> => {
        const bakes = bakesOf(options.app);
        const handle = bakes.run(`${what} ${label}`, job);
        spreading = handle;
        bakes.urge(config, urgent);
        if (rushed) { rushed = false; handle.finish(); }
        try {
            return await handle.done;
        } finally {
            spreading = null;
            bakes.urge(config, false);
        }
    };
    // Preparation takes its pieces in frame turns (`Bakes.turn`). Rushed, it skips turns, since frames may have stopped.
    let hurried = false;
    const gate = streamed
        ? (): Promise<void> => (urgent || hurried ? Promise.resolve() : bakesOf(options.app).turn(config))
        : undefined;
    const readied = async (
        sceneOwned: boolean | undefined, attempt: SceneLoadAttempt,
        observer?: SceneLoadProgressCallback, sceneProgress?: SceneLoadProgressCallback,
    ): Promise<ReadyScene> => {
        const assertActive = () => attempt.assertCurrent();
        assertActive();
        let data = preloadedData();
        let document: SceneDocumentOwnership = 'borrowed';
        if (!data) {
            // Fetched by path through the realm's backend, only when something asks for the scene.
            if (!scenePath) throw new Error(`scene "${name}" registered with neither data nor path`);
            const began = performance.now();
            const text = await attempt.waitForShared(() => options.app.getResource(AssetsResource).fetchText(scenePath));
            config.onPhase?.('fetch', performance.now() - began);
            // Parsed in a turn: the document is the largest single piece of a cell's preparation.
            if (gate) {
                const waited = performance.now();
                await attempt.waitForShared(gate);
                config.onPhase?.('wait', performance.now() - waited);
            }
            const parsed = performance.now();
            data = parseSceneJson(text);
            config.onPhase?.('parse', performance.now() - parsed);
            document = 'owned';
        }
        let prefabSources: AssetScope | undefined;
        let completed = false;
        try {
            let publishDocument: (() => void) | undefined;
            const prepareDocument = options.prepareDocument;
            if (prepareDocument) {
                const authored = data;
                const sources = prefabSources = new AssetScope();
                const readPrefab: PrefabAssetResolver = async ref => {
                    // Keep the typed asset alive until scene expansion acquires its own lease.
                    const lease = await attempt.acquireTemporaryAsset(sources,
                        () => options.app.getResource(AssetsResource).acquireTyped<PrefabResult>('prefab', ref));
                    return lease.value.data as PrefabData | null;
                };
                data = await attempt.waitForShared(() => prepareDocument(authored, assertActive, install => {
                    assertActive();
                    publishDocument = install;
                }, readPrefab));
                document = 'borrowed';
            }
            const ready = await prepareWithAttempt({
                ...options, sceneData: data, sceneName: name, onPhase: config.onPhase, gate,
                externalEntityIds: options.externalEntityIds
                    ?? (config.externalEntities && sceneHasPrefabEntries(data) ? config.externalEntities() : undefined),
                onProgress: guardedAssetProgress(assertActive, observer, sceneProgress),
            }, sceneOwned ?? options.app.hasResource(SceneManager), attempt, sceneOwned === undefined ? 'prepare' : 'load', document);
            completed = true;
            return publishDocument ? { ...ready, publishDocument } : ready;
        } finally {
            if (prefabSources) attempt.closeTemporaryScope(prefabSources, completed);
        }
    };
    const discard = (pending: Preparation): number => {
        if (pending.cancel.signal.aborted) return 0;
        pending.progress.close();
        if (streamed) bakesOf(options.app).release(config);
        const owed = pending.attempt.assets?.scope.size ?? 0;
        try { pending.cancel.abort(new SceneLoadCancelled(name)); }
        finally { pending.attempt.discardAssets(); }
        return owed;
    };
    const activeAssets = () => options.app.hasResource(AssetsResource) ? options.app.getResource(AssetsResource) : undefined;
    const contentVersion = (): ContentVersion => {
        const assets = activeAssets();
        // A first load can install runtime Assets after the document is validated.
        const runtimeAssets = assets && runtimeAssetRealms.has(assets) ? assets : undefined;
        return { runtimeAssets, manifest: assets?.getManifest() ?? null, remoteRoot: assets?.remoteRoot };
    };
    const matchesAssets = (version: ContentVersion): boolean => {
        const assets = activeAssets();
        return (version.runtimeAssets === undefined || (assets === version.runtimeAssets && runtimeAssetRealms.has(assets)))
            && version.manifest === (assets?.getManifest() ?? null) && version.remoteRoot === assets?.remoteRoot;
    };
    const currentPreparation = (): Preparation | undefined => {
        if (preparation && !matchesAssets(preparation)) {
            const stale = preparation;
            preparation = undefined;
            discard(stale);
        }
        return preparation;
    };
    const ignoreObsoleteFailure = (read: Promise<ReadyScene>, version: ContentVersion, attempt: SceneLoadAttempt) =>
        read.catch(error => {
            if (matchesAssets(version)) throw error;
            attempt.assertCurrent();
            return undefined;
        });
    const startPreparation = (): Preparation => {
        // Installed before a read or observer can reenter; setup awaits the same promise.
        const cancel = createAbort();
        const started: Preparation = {
            cancel, attempt: new SceneLoadAttempt(options.app.world, name, {
                signal: cancel.signal, check: () => started.assertOwner?.(),
            }),
            ...contentVersion(),
            progress: new SceneAssetProgress(),
            done: Promise.resolve().then(async () => {
                const ready = await readied(undefined, started.attempt, started.progress.report);
                started.attempt.assertCurrent();
                started.ready = ready;
                return ready;
            }).catch(error => {
                started.progress.close();
                if (preparation === started) preparation = undefined;
                started.attempt.discardAssets();
                throw error;
            }),
        };
        preparation = started;
        started.progress.observe(options.onProgress);
        return started;
    };
    const config: SceneConfig = {
        name,
        async prepare(onProgress) {
            while (true) {
                const pending = currentPreparation() ?? startPreparation();
                pending.progress.observe(onProgress);
                const ready = await ignoreObsoleteFailure(pending.done, pending, pending.attempt);
                if (ready && matchesAssets(pending)) return;
                // A load that took the pending preparation now owns its retry.
                if (pending.assertOwner) return;
                pending.attempt.assertCurrent();
            }
        },
        // Runs on what `prepare` decoded, so mesh references are already handles of acquired geometry.
        async readyRenderPrograms(): Promise<RenderReadiness> {
            const pending = currentPreparation();
            const prepared = pending?.ready;
            if (!pending || !prepared) return { applicable: false };
            const { attempt } = pending;
            const current = () => attempt.isCurrent() && currentPreparation() === pending;
            try {
                if (gate) await attempt.waitForShared(gate);
                if (!current()) return { applicable: false };
                const result = readyMeshPrograms(options.module, prepared.sceneData);
                if (!result.applicable) return result;
                const compiled = await attempt.waitForShared(() => waitForShaderCompiles(options.module, undefined, current));
                if (!current()) return { applicable: false };
                return compiled ? result : { applicable: true, stamp: null };
            } catch (error) {
                if (error instanceof SceneLoadCancelled || !current()) return { applicable: false };
                throw error;
            }
        },
        discardPrepared() {
            // A preparation nobody asked for is given back, receipts included, not published because it was ready.
            const pending = preparation;
            preparation = undefined;
            hurried = false;
            return pending ? discard(pending) : 0;
        },
        async setup(context) {
            const pending = currentPreparation();
            preparation = undefined;
            let ready: ReadyScene | undefined;
            if (pending) {
                pending.assertOwner = () => assertSceneContext(options.app, context);
                const signal = context?.signal;
                const retire = () => { discard(pending); };
                if (signal?.aborted) retire();
                else signal?.addEventListener('abort', retire);
                try {
                    try { pending.progress.observe(context?.reportAssetProgress); }
                    catch (error) {
                        discard(pending);
                        await pending.done.catch(() => undefined);
                        throw error;
                    }
                    const prepared = await ignoreObsoleteFailure(pending.done, pending, pending.attempt);
                    if (prepared && matchesAssets(pending)) ready = prepared;
                    else discard(pending);
                } finally {
                    signal?.removeEventListener('abort', retire);
                    pending.progress.close();
                }
            }
            while (!ready) {
                const version = contentVersion();
                const attempt = sceneAttempt(options.app, name, context);
                const read = readied(!!context, attempt, options.onProgress, context?.reportAssetProgress);
                const candidate = await ignoreObsoleteFailure(read, version, attempt);
                if (candidate && matchesAssets(version)) ready = candidate;
                else attempt.discardAssets();
            }
            await publishRuntimeScene(ready, { externalEntities: () => config.externalEntities?.(), context },
                streamed ? (job) => overFrames('Bringing in', job) : undefined);
            if (ready.publishDocument) {
                assertSceneContext(options.app, context);
                ready.publishDocument();
            }
        },
    };
    if (streamed) {
        // Hidden this frame, then destroyed incrementally under the budget, so the place vanishes at once.
        config.retire = async (doomed, retirement = new SceneEntityBatch(options.app.world, doomed)) => {
            retirement.hideRoots();
            await overFrames('Taking out', despawnJob(retirement, doomed));
        };
        config.rush = () => {
            // Its preparation skips turns too: it is wanted now, or frames have stopped.
            hurried = true;
            bakesOf(options.app).release(config);
            if (spreading) spreading.finish();
            else rushed = true;
        };
        config.urge = (now) => {
            urgent = now;
            if (!now) { rushed = false; hurried = false; }
            if (now) bakesOf(options.app).release(config);
            if (spreading) bakesOf(options.app).urge(config, now);
        };
    }
    return config;
}

export interface RuntimeInitConfig extends RuntimeProjectSettings {
    app: App;
    /** Declarations captured from a project the host evaluated once for multiple game sessions. */
    projectPlugin?: Plugin;
    /** The wasm module, or null on a native host (see LoadRuntimeSceneOptions). */
    module: ESEngineModule | null;
    source: RuntimeAssetSource;
    /** Addressable manifest for `Assets.loadGroup`. Pass it here: initRuntime replaces any earlier Assets resource. */
    manifest?: AddressableManifest | ManifestModel | null;
    /** CDN root `remote`-group assets resolve against ({@link Assets.setRemoteRoot}); enables hot updates. */
    remoteRoot?: string;
    /** Storage key a hot update persists the manifest under; a prior run's update is restored at boot
     *  ({@link Assets.restorePersistedUpdate}). */
    persistUpdateKey?: string;
    /** Logical → build-path catalog for cooked builds, for loaders' inner refs; applied when runtime Assets is created. */
    catalog?: Catalog;
    /** Every scene the game can switch to. `path` is fetched when no `data` is given or the active manifest replaced it. */
    scenes: Array<{ name: string; data?: SceneData; path?: string; worldPath?: string }>;
    /** Preloaded world manifests keyed by their persistent scene's registered name. */
    worlds?: WorldManifest[];
    /** Cut an authored scene on first use when the host serves source documents (editor Play). */
    prepareWorld?: (scene: SceneData, name: string, readPrefab?: PrefabAssetResolver) => Promise<Pick<CutWorld, 'persistent' | 'manifest' | 'documents'> | null>;
    /** Cell name → document, for a host that cut the scene in memory (editor Play); packages fetch cells by path. */
    cellDocuments?: ReadonlyMap<string, SceneData>;
    firstScene: string;
    spineModule?: SpineWasmModule | null;
    spineManager?: SpineManager | null;
    physicsModule?: PhysicsWasmModule | null;
    /** A desktop window opens at the design size; the fit itself is applied by createWebApp/createNativeApp. */
    screenFit?: { designWidth: number; designHeight: number; scaleMode: number; matchWidthOrHeight: number };
    /** Present ⇒ try a Steam client for achievements; otherwise the local one stays. */
    steamAppId?: number;
    /** The startup aspect to use if the app has no usable drawable surface yet. */
    aspectRatio?: number;
    /**
     * The AOT-compiled systems, as bytes the transport fetched. Installed before the first scene, when no
     * component exists yet to be left in the wrong memory.
     */
    aot?: AotModuleConfig<string | BufferSource>;
    debugChannel?: DebugChannelConfig;
}

/**
 * Sets the app's FixedUpdate step to the project's (Project Settings > Physics > Fixed timestep), with or without
 * physics. A missing or unusable step leaves the app's own.
 * @internal
 */
export function applyFixedTimestep(app: Pick<App, 'setFixedTimestep'>, physics: { fixedTimestep?: number } | undefined): void {
    const step = physics?.fixedTimestep;
    if (typeof step === 'number' && Number.isFinite(step) && step > 0) app.setFixedTimestep(step);
}

/** Prepare the persistent document and its world together, then hand its cells to the streamer only while it is active. */
function registerRuntimeScenes(
    config: RuntimeInitConfig, options: Omit<LoadRuntimeSceneOptions, 'sceneData' | 'sceneName'>,
    shippedManifest: ManifestModel | null, shippedRemoteRoot: string | undefined,
): void {
    const { app } = config;
    const manager = app.getResource(SceneManager);
    const sceneNames = new Set(config.scenes.map(scene => scene.name));
    const worlds = new Map<string, {
        manifest: WorldManifest;
        documents?: ReadonlyMap<string, SceneData>;
        packageFile?: { path: string; version: string | symbol | null };
    }>();
    const manifestVersions = new WeakMap<ManifestModel, symbol>();
    const manifestVersion = (model: ManifestModel | null): symbol | null => {
        if (!model) return null;
        let version = manifestVersions.get(model);
        if (!version) {
            version = Symbol();
            manifestVersions.set(model, version);
        }
        return version;
    };
    // Keep the record key so Assets resolves the active revision, not the shipped path.
    const packagedRef = (path?: string): string | undefined =>
        path ? shippedManifest?.recordForRef(path)?.key ?? path : undefined;
    for (const manifest of config.worlds ?? []) {
        assertWorldManifest(manifest, { sceneNames });
        worlds.set(manifest.scene, { manifest, documents: config.cellDocuments });
    }
    if (worlds.size > 0) enableSceneOrigins(app);
    for (const scene of config.scenes) {
        const { worldPath } = scene;
        const worldRef = packagedRef(worldPath);
        const prepareDocument: NonNullable<Parameters<typeof createRuntimeSceneConfig>[2]['prepareDocument']> = async (data, assertActive, onPublish, readPrefab) => {
            if (worldRef) {
                const assets = app.getResource(AssetsResource);
                const model = assets.getManifest();
                const record = model?.recordForRef(worldRef);
                const path = assets.resolveLoadPath(worldRef);
                // Only a content hash proves that the same file survived a manifest swap.
                const version = record?.asset.contentHash || manifestVersion(model);
                const cached = worlds.get(scene.name);
                if (!cached || (cached.packageFile && (cached.packageFile.path !== path || cached.packageFile.version !== version))) {
                    const manifest = await assets.fetchJson(worldRef);
                    assertActive();
                    assertWorldManifest(manifest, { scene: scene.name, path: worldPath, sceneNames });
                    onPublish(() => {
                        worlds.set(scene.name, { manifest, documents: config.cellDocuments, packageFile: { path, version } });
                    });
                }
            } else if (config.prepareWorld) {
                const cut = await config.prepareWorld(data, scene.name, readPrefab);
                assertActive();
                if (!cut) {
                    onPublish(() => { worlds.delete(scene.name); });
                    return data;
                }
                assertWorldManifest(cut.manifest, { scene: scene.name, sceneNames });
                onPublish(() => { worlds.set(scene.name, { manifest: cut.manifest, documents: cut.documents }); });
                data = cut.persistent;
            }
            // Authored ids are recorded when persistent entities are published, before a cell needs to resolve them.
            enableSceneOrigins(app);
            return data;
        };
        const sceneOptions = worldPath || config.prepareWorld ? { ...options, prepareDocument } : options;
        const sceneRef = packagedRef(scene.path);
        const shipped = scene.data && sceneRef ? shippedManifest?.recordForRef(sceneRef) : undefined;
        const preloadedData = (): SceneData | undefined => {
            if (!shipped || !sceneRef) return scene.data;
            const assets = app.getResource(AssetsResource);
            const manifest = assets.getManifest();
            const current = manifest?.recordForRef(sceneRef)?.asset;
            if (current?.path !== shipped.asset.path) return undefined;
            const hash = shipped.asset.contentHash;
            if (hash) return current.contentHash === hash ? scene.data : undefined;
            // Without a byte identity, the inline document belongs to its original manifest and source.
            return manifest === shippedManifest && (!shipped.remote || assets.remoteRoot === shippedRemoteRoot)
                ? scene.data : undefined;
        };
        const registration = createRuntimeSceneConfigWithData(scene.name, preloadedData, sceneOptions, sceneRef);
        if (config.prepareWorld && !worldPath) registration.cleanup = () => { worlds.delete(scene.name); };
        manager.register(registration);
    }
    if (!app.hasResource(WorldStreaming) || !(worlds.size || config.prepareWorld || config.scenes.some(scene => scene.worldPath))) return;

    const streamer = app.getResource(WorldStreaming);
    let ownsWorld = false;
    streamer.sourceSceneAllowed = scene => !ownsWorld || !worlds.has(scene) || scene === streamer.manifest?.scene;
    manager.setActiveSceneHandler(name => {
        const world = name === null ? undefined : worlds.get(name);
        if (!world) {
            if (!ownsWorld) return;
            return streamer.loadManifest(null).then(() => { if (!streamer.manifest) ownsWorld = false; });
        }
        ownsWorld = true;
        const { manifest, documents } = world;
        const piece = { ...options, streamedPiece: true, externalEntityIds: new Set(manifest.persistentRefs) };
        return streamer.loadManifest(manifest, cell => {
            const scene = createRuntimeSceneConfig(cell.name, documents?.get(cell.name), piece, cell.path, { label: cell.name });
            scene.externalEntities = () => persistentEntityRows(app, manifest);
            scene.onPhase = (phase, ms) => streamer.recordPhase(cell.name, phase, ms);
            return scene;
        }, (_cell, name, path) => createRuntimeSceneConfig(name, documents?.get(name), piece, path));
    });
}

export async function initRuntime(config: RuntimeInitConfig): Promise<void> {
    const { app, firstScene, aspectRatio } = config;
    // If the App quits while this awaits, bring-up stops at the next step.
    const life = app.signal;

    const theme = config.uiTheme || config.uiThemeOverrides
        ? resolveThemeTokens(config.uiTheme ?? 'dark', config.uiThemeOverrides)
        : getTheme(app.world);
    switchTheme(app.world, theme);

    // Project plugins may capture Assets while building, so install the scenes' asset realm first.
    const assets = ensureRuntimeAssets(app, config.module, config.source, config.catalog);
    if (config.manifest) assets.setManifest(config.manifest);
    const shippedManifest = config.manifest ? assets.getManifest() : null;
    if (config.remoteRoot) assets.setRemoteRoot(config.remoteRoot);
    const shippedRemoteRoot = assets.remoteRoot;
    // A persisted update supersedes the shipped manifest and root on startup.
    if (config.persistUpdateKey) assets.restorePersistedUpdate(config.persistUpdateKey);

    if (config.projectPlugin) app.addPlugin(config.projectPlugin);
    else flushPendingRegistrations(app);

    // Before any scene, so component defaults are in the project's units (ecs/worldUnits.ts).
    setWorldUnitsPerMeter(config.physics3dWorld?.unitsPerMeter ?? REFERENCE_UNITS_PER_METER);
    // Gravity too, so things without a physics body (waves, waterfalls) fall as bodies do.
    const g = config.physics3dWorld?.gravity;
    setWorldGravity(g ? Math.hypot(g.x, g.y, g.z) : STANDARD_GRAVITY);

    applyFixedTimestep(app, config.physicsConfig);
    // From the first frame, so main-thread fallbacks for worker jobs wait their turn instead of holding a frame.
    bakesOf(app);

    // Apply the asset timeouts and cache budgets before loading the first scene.
    if (config.runtime) applyBuildRuntimeConfig(app, config.runtime);

    // After project components register and before any exists, so rows live in the memory the module reads.
    // A module that disagrees with this engine or project throws here.
    if (config.aot) {
        const { module, sharedModule, manifest } = config.aot;
        const useShared = sharedModule !== undefined && typeof SharedArrayBuffer !== 'undefined'
            && app.wasmModule?.wasmMemory?.buffer instanceof SharedArrayBuffer;
        const installed = await app.installCompiledSystems(useShared ? sharedModule : module, manifest);
        life.throwIfAborted();
        log.info('runtime', `AOT: ${installed} compiled system(s) installed`);
    }

    if (config.debugChannel) startDebugChannel(config.debugChannel);

    // After the content is known, so the editor learns its revision.
    attachDebugChannel(app);
    // On a hot update, changed textures swap into live sprites and meshes without game code.
    installHotUpdateRebind(app, assets);

    if (config.audioConfig && app.hasResource(Audio)) {
        applyAudioProjectConfig(app.getResource(Audio), config.audioConfig);
    }

    // The desktop host opens its window before any JS and cannot parse the config, so the design size is sent from here.
    if (config.screenFit) {
        getPlatform().setWindowSize?.(config.screenFit.designWidth, config.screenFit.designHeight);
    }

    // An unlock outside the declared set is refused here rather than silently dropped by a store.
    app.getResource(Achievements)?.setKnown(config.achievements ?? null);
    if (config.steamAppId) {
        const provider = getPlatform().steamAchievements?.(config.steamAppId);
        if (provider) app.getResource(Achievements)?.setProvider(provider);
    }

    const sceneOpts: Omit<LoadRuntimeSceneOptions, 'sceneData' | 'sceneName'> = {
        app: config.app,
        module: config.module,
        source: config.source,
        spineModule: config.spineModule,
        spineManager: config.spineManager,
        physicsModule: config.physicsModule,
        physicsConfig: config.physicsConfig,
        physics3dBackend: config.physics3dBackend,
        physics3dWorld: config.physics3dWorld,
        physicsEnabled: config.physicsEnabled,
        physics3dEnabled: config.physics3dEnabled,
    };

    registerRuntimeScenes(config, sceneOpts, shippedManifest, shippedRemoteRoot);

    if (firstScene) {
        const mgr = app.getResource(SceneManager);
        mgr.setInitial(firstScene);
        await mgr.load(firstScene);
        life.throwIfAborted();
    }

    // A window can resize, or a phone can rotate, while the first scene loads.
    // Sample the same drawable surface the camera uses once loading is done.
    const surface = surfaceSizeOf(app);
    const liveAspect = surface && surface.width > 0 && surface.height > 0 ? surface.width / surface.height : 0;
    const initialAspect = liveAspect > 0 && Number.isFinite(liveAspect) ? liveAspect : aspectRatio;
    if (initialAspect !== undefined && initialAspect > 0 && Number.isFinite(initialAspect)) {
        updateCameraAspectRatio(app.world, initialAspect);
    }
}
