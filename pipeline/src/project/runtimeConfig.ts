// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  runtimeConfig.ts
 * @brief What a runtime is told about the project, derived once from the parsed manifest.
 *
 * Both the play payload (renderer) and an export (main process) derive from here, so Play and
 * a shipped build cannot disagree. Values are effective, defaults folded in; each consumer omits
 * defaults from its own wire format. Adding a setting means adding it here:
 * `tools/check-project-settings.mjs` fails when a field is not carried by every consumer.
 */
import { DEFAULT_PHYSICS3D_WORLD, parseRuntimeBuildConfig } from 'esengine';
import type {
  AudioProjectConfig, PackagedGameConfig, Physics2DPluginConfig, Physics3DWorldConfig, QualityConfig, RuntimeBuildConfig,
} from 'esengine';
import { moduleChoices } from '../bundle/engineInstalls';
import { parseProjectQuality, resolveScreenFit, SORTING_LAYER_COUNT, targetQualityOf, type ModuleChoice, type ProjectFeatures, type ProjectManifest, type ProjectPackaging, type ProjectQuality, type WebpImages } from './format';
import { deliveryTargetOf, type DeliveryTarget, type ExportPlatform } from './platforms';
import { skinCacheOf, isDefaultSkinCache } from './skinning';
import type { SkinCacheConfig } from '../../../sdk/src/render/skinCache';

/** The project's camera fit as a runtime takes it (`scaleMode < 0` ⇒ off). */
export interface RuntimeScreenFit {
  designWidth: number;
  designHeight: number;
  scaleMode: number;
  matchWidthOrHeight: number;
  /** The engine's RenderResolution; 0 = straight to the surface. */
  renderPolicy: number;
}

/** Every project setting a runtime is told about, with defaults applied; one shape for Play and a shipped build. */
export interface RuntimeProjectConfig {
  /** Declared achievement ids; the runtime refuses an unlock outside them. Empty ⇒ unchecked. */
  achievements: string[];
  /** The Steam app id when the desktop build ships to Steam; 0 ⇒ no client is started. */
  steamAppId: number;
  /** The 2D physics module is set to Include, so a world is made even with no bodies in the scene. */
  physicsEnabled: boolean;
  /** The same for 3D physics. */
  physics3dEnabled: boolean;
  physicsConfig: Physics2DPluginConfig;
  physics3dBackend: 'jolt' | 'physx';
  physics3dWorld: Physics3DWorldConfig;
  audioConfig: AudioProjectConfig;
  /** Only what differs from the engine's values, so `{}` is the default. */
  runtime: RuntimeBuildConfig;
  uiTheme: 'dark' | 'light';
  /** Theme colour overrides (role → #rrggbbaa), possibly empty. */
  uiThemeColors: Record<string, string>;
  /** Bitmask of sorting layers (0..31) that y-sort within the layer. */
  ySortLayers: number;
  /** Bitmask of sorting layers (0..31) that resolve by depth. */
  depthLayers: number;
  /** Bitmask of sorting layers (0..31) drawn at full resolution after post-processing. */
  fullResolutionLayers: number;
  /** Boot-fixed: shaders compile against it. */
  colorSpace: 'gamma' | 'linear';
  outputTransform: 'none' | 'aces' | 'neutral';
  /** Requested scene-target samples; the device clamps it. */
  msaaSamples: number;
  skinCache: SkinCacheConfig;
  /** Per-target parts are resolved per package (`targetQualityOf`). */
  quality: ProjectQuality;
  /** Whether the project names a level, `off` among them; otherwise the device's default applies (`defaultQualityMode`). */
  qualityModeNamed: boolean;
  /** Boot-fixed; 'webgpu' still falls back where the machine has none. */
  renderBackend: 'webgl2' | 'webgpu';
  threadedRendering?: boolean;
  vr?: boolean;
  asyncCompute?: boolean;
  screenFit: RuntimeScreenFit;
}

/** Only the counts a target can actually be created with; anything else is 4. */
function msaaOf(v: unknown): number {
  return v === 1 || v === 2 || v === 8 ? v : 4;
}

/** Bit i set ⇒ sorting layer i is in `list`. Layers outside 0..31 have no bit. */
function layerMask(list: readonly number[] | undefined): number {
  let mask = 0;
  for (const i of list ?? []) {
    if (Number.isInteger(i) && i >= 0 && i < SORTING_LAYER_COUNT) mask |= 1 << i;
  }
  return mask >>> 0;
}

/** Pad/truncate collision-layer names to the 16 Box2D filter bits (layer 0 = Default). */
export function normalizeCollisionLayers(layers?: string[]): string[] {
  return Array.from({ length: 16 }, (_, i) => layers?.[i] ?? (i === 0 ? 'Default' : ''));
}

/** Pad/truncate the collision matrix to 16 rows; absent rows default to all-collide. */
export function normalizeCollisionLayerMasks(masks?: number[]): number[] {
  return Array.from({ length: 16 }, (_, i) => (typeof masks?.[i] === 'number' ? masks[i] & 0xffff : 0xffff));
}

/**
 * The 2D physics world config, with defaults mirroring the engine's fallbacks. The
 * collision matrix is included only when it restricts a pair: an all-collide matrix
 * would override each collider's own maskBits for nothing.
 */
function physicsConfigOf(features: ProjectManifest['features']): Physics2DPluginConfig {
  const p = features?.physics;
  const config: Physics2DPluginConfig = {
    gravity: p?.gravity ?? { x: 0, y: -9.81 },
    fixedTimestep: p?.fixedTimestep ?? 1 / 60,
    subStepCount: p?.subStepCount ?? 4,
    contactHertz: p?.contactHertz ?? 120,
    contactDampingRatio: p?.contactDampingRatio ?? 10,
    contactSpeed: p?.contactSpeed ?? 10,
    enableSleep: p?.enableSleep ?? true,
    enableContinuous: p?.enableContinuous ?? true,
  };
  const masks = normalizeCollisionLayerMasks(p?.collisionLayerMasks);
  if (masks.some((m) => (m & 0xffff) !== 0xffff)) config.collisionLayerMasks = masks;
  return config;
}

/**
 * Whether a package makes each physics world in every scene: its module set to Include, the same setting that ships
 * the module, so a build never makes a world it did not ship.
 */
export function physicsWorldsOf(choices: Readonly<Record<string, ModuleChoice>>): Pick<RuntimeProjectConfig, 'physicsEnabled' | 'physics3dEnabled'> {
  return {
    physicsEnabled: choices['esengine/physics'] === 'include',
    physics3dEnabled: choices['esengine/physics3d'] === 'include',
  };
}

/** The config with one target's module choices laid over the project's, as that target's package is built with them. */
export function forTargetModules(rc: RuntimeProjectConfig, choices: Readonly<Record<string, ModuleChoice>>): RuntimeProjectConfig {
  return { ...rc, ...physicsWorldsOf(choices) };
}

/** The project's effective runtime settings; the editor's live project state satisfies the input structurally. */
export function runtimeConfigOf(
  manifest: Pick<ProjectManifest, 'designResolution' | 'features' | 'packaging'>,
): RuntimeProjectConfig {
  const f = manifest.features;
  const quality = parseProjectQuality(f?.rendering?.quality);
  return {
    achievements: manifest.packaging?.achievements ?? [],
    // Only on the Steam channel: a leftover app id on a standalone build must not start a client.
    steamAppId: manifest.packaging?.platforms?.desktop?.channel === 'steam'
      ? (manifest.packaging?.platforms?.desktop?.steam?.appId ?? 0) : 0,
    ...physicsWorldsOf(moduleChoices(f)),
    physicsConfig: physicsConfigOf(f),
    physics3dBackend: f?.physics?.backend3d === 'physx' ? 'physx' : 'jolt',
    physics3dWorld: { ...DEFAULT_PHYSICS3D_WORLD, ...f?.physics?.world3d },
    audioConfig: f?.audio ?? {},
    runtime: parseRuntimeBuildConfig(f?.runtime),
    uiTheme: f?.ui?.theme === 'light' ? 'light' : 'dark',
    uiThemeColors: f?.ui?.colors ?? {},
    ySortLayers: layerMask(f?.rendering?.ySortLayers),
    depthLayers: layerMask(f?.rendering?.depthLayers),
    fullResolutionLayers: layerMask(f?.rendering?.fullResolutionLayers),
    colorSpace: f?.rendering?.colorSpace === 'linear' ? 'linear' : 'gamma',
    outputTransform: f?.rendering?.outputTransform === 'aces' ? 'aces'
      : f?.rendering?.outputTransform === 'neutral' ? 'neutral' : 'none',
    msaaSamples: msaaOf(f?.rendering?.msaa),
    skinCache: skinCacheOf(f?.rendering?.skinning),
    quality: { ...quality, mode: quality.mode ?? 'off' },
    qualityModeNamed: quality.mode !== undefined,
    threadedRendering: f?.rendering?.threadedRendering === true,
    vr: f?.rendering?.vr === true,
    asyncCompute: f?.rendering?.asyncCompute === true,
    renderBackend: f?.rendering?.backend === 'webgpu' ? 'webgpu' : 'webgl2',
    screenFit: resolveScreenFit(manifest),
  };
}

/**
 * The runtime settings with the clips whose import settings choose how they load. Those live in the
 * assets' own `.meta`, not in the project manifest, so whoever has the asset index adds them here.
 */
export function withAudioLoadTypes(
  rc: RuntimeProjectConfig, loadTypes: Readonly<Record<string, 'streaming' | 'decompress'>> | undefined,
  encoded?: Readonly<Record<string, { seconds: number; lead: number }>>,
): RuntimeProjectConfig {
  const [types, trims] = [Object.keys(loadTypes ?? {}).length > 0, Object.keys(encoded ?? {}).length > 0];
  if (!types && !trims) return rc;
  return { ...rc, audioConfig: { ...rc.audioConfig, ...(types ? { loadTypes: { ...loadTypes } } : {}), ...(trims ? { encoded: { ...encoded } } : {}) } };
}

/** The settings a shipped build carries, as `game.config.json` spells them. */
export type PackagedRuntimeFields = Pick<
  PackagedGameConfig,
  'ySortLayers' | 'depthLayers' | 'fullResolutionLayers' | 'colorSpace' | 'outputTransform' | 'renderBackend' | 'threadedRendering' | 'vr' | 'screenFit'
  | 'msaaSamples' | 'quality' | 'skinCache' | 'asyncCompute'
  | 'uiTheme' | 'uiThemeColors'
  | 'physicsEnabled' | 'physics3dEnabled' | 'physicsConfig' | 'physics3dBackend' | 'physics3dWorld' | 'audioConfig' | 'achievements' | 'steamAppId' | 'runtime'
>;

/**
 * The shipped-build slice of the config, used by every packaged target. Defaults are
 * omitted; a target-specific default is written when it differs from the shared
 * runtime's default.
 */
export function packagedRuntimeFields(
  rc: RuntimeProjectConfig, platform?: ExportPlatform,
  deliveryTarget: DeliveryTarget | undefined = platform === undefined ? undefined : deliveryTargetOf(platform),
): PackagedRuntimeFields {
  // An unnamed level lets the device choose its tier. Shader compilation is a separate export setting.
  const declared = rc.qualityModeNamed ? rc.quality : qualityShips(rc.quality) ? withoutMode(rc.quality) : undefined;
  const { targets: _perTarget, handheldMode: _handheld, asyncShaderCompile: _async, ...shared } = declared ?? {};
  const target = targetQualityOf(rc.quality, deliveryTarget);
  const own = {
    // Off is the runtime's own answer, but a project that said it keeps it said.
    ...(target.asyncShaderCompile || said(rc.quality, deliveryTarget) || (declared && target.asyncShaderCompile !== undefined)
      ? { asyncShaderCompile: target.asyncShaderCompile } : {}),
    // The runtime's own answer is medium; a target that says otherwise ships it.
    ...(target.handheldMode !== undefined && target.handheldMode !== 'medium' ? { handheldMode: target.handheldMode } : {}),
  };
  const quality: QualityConfig | undefined = declared || Object.keys(own).length > 0 ? { ...shared, ...own } : undefined;
  return {
    ...(rc.ySortLayers ? { ySortLayers: rc.ySortLayers } : {}),
    ...(rc.depthLayers ? { depthLayers: rc.depthLayers } : {}),
    ...(rc.fullResolutionLayers ? { fullResolutionLayers: rc.fullResolutionLayers } : {}),
    ...(rc.colorSpace === 'linear' ? { colorSpace: rc.colorSpace } : {}),
    ...(rc.outputTransform !== 'none' ? { outputTransform: rc.outputTransform } : {}),
    ...(rc.msaaSamples !== 4 ? { msaaSamples: rc.msaaSamples } : {}),
    ...(isDefaultSkinCache(rc.skinCache) ? {} : { skinCache: rc.skinCache }),
    ...(quality ? { quality } : {}),
    ...(rc.threadedRendering ? { threadedRendering: true } : {}),
    ...(rc.vr && (platform === undefined || platform === 'web') ? { vr: true } : {}),
    ...(rc.asyncCompute ? { asyncCompute: true } : {}),
    ...(rc.renderBackend === 'webgpu' ? { renderBackend: rc.renderBackend } : {}),
    // Always, even with the fit off: it carries the design resolution a desktop window opens at.
    screenFit: rc.screenFit,
    ...(rc.uiTheme === 'light' ? { uiTheme: rc.uiTheme } : {}),
    ...(Object.keys(rc.uiThemeColors).length > 0 ? { uiThemeColors: rc.uiThemeColors } : {}),
    ...(rc.physicsEnabled ? { physicsEnabled: true } : {}),
    ...(rc.physics3dEnabled ? { physics3dEnabled: true } : {}),
    ...(isDefaultPhysics(rc.physicsConfig) ? {} : { physicsConfig: rc.physicsConfig }),
    ...(rc.physics3dBackend === 'physx' ? { physics3dBackend: rc.physics3dBackend } : {}),
    ...(isDefaultPhysics3dWorld(rc.physics3dWorld) ? {} : { physics3dWorld: rc.physics3dWorld }),
    ...(rc.audioConfig.buses?.length || rc.audioConfig.maxVoices !== undefined
      || Object.keys(rc.audioConfig.loadTypes ?? {}).length > 0 || Object.keys(rc.audioConfig.encoded ?? {}).length > 0
      ? { audioConfig: rc.audioConfig } : {}),
    ...(Object.keys(rc.runtime).length > 0 ? { runtime: rc.runtime } : {}),
    ...(rc.achievements.length ? { achievements: rc.achievements } : {}),
    ...(rc.steamAppId > 0 ? { steamAppId: rc.steamAppId } : {}),
  };
}

/** Whether the project itself chose background compilation for this target, rather than taking its default. */
function said(quality: ProjectQuality, target: DeliveryTarget | undefined): boolean {
  return (target ? quality.targets?.[target]?.asyncShaderCompile : undefined) !== undefined || quality.asyncShaderCompile !== undefined;
}

function withoutMode(quality: ProjectQuality): ProjectQuality {
  const { mode: _unnamed, ...rest } = quality;
  return rest;
}

/** Whether a build has anything to be told about quality: a level, or one of the delivery choices that hold whatever the level. */
export function qualityShips(quality: QualityConfig): boolean {
  return quality.mode !== 'off' || quality.asyncShaderCompile === true
    || quality.prewarmShaders === true || quality.renderOnDemand === true || quality.waitForGpu === true;
}

function isDefaultPhysics3dWorld(world: Physics3DWorldConfig): boolean {
  return JSON.stringify(world) === JSON.stringify(DEFAULT_PHYSICS3D_WORLD);
}

function isDefaultPhysics(config: Physics2DPluginConfig): boolean {
  return JSON.stringify(config) === JSON.stringify(DEFAULT_PHYSICS_CONFIG);
}

/** What the cook does to a project's assets. */
export interface CookOptions {
  compressTextures: boolean;
  compressAudio: boolean;
  atlasTextures: boolean;
  /** Absent: a playable's PNGs ship as PNG. */
  webpImages?: WebpImages;
}

/** What a project's packaging asks the build to compress, each off unless set; shared by the Build dialog and headless export. */
export function cookOptionsOf(manifest: Pick<ProjectManifest, 'packaging'>): CookOptions {
  const p = manifest.packaging;
  return {
    compressTextures: p?.compressTextures === true, compressAudio: p?.compressAudio === true, atlasTextures: p?.atlasTextures === true,
    ...(p?.webpImages !== undefined ? { webpImages: p.webpImages } : {}),
  };
}

/** The target the Build dialog last built for: whose per-platform Import Settings the editor draws a texture by. */
export function cookPlatformOf(manifest: Pick<ProjectManifest, 'packaging'>): string | undefined {
  return manifest.packaging?.platform;
}

/** The packaging policy beyond the cook's, shared by the Build dialog and headless export. */
export interface PackagingOptions {
  /** Carries the project's engine-module choices (ProjectFeatures.modules). */
  features: ProjectFeatures | undefined;
  modulesByPlatform: ProjectPackaging['modulesByPlatform'];
  compressWasm: boolean;
  engineSubpackage: boolean;
  excludeScenes: string[];
  sourcemap: boolean;
  minifyScripts: boolean;
  /** Compile every system the AOT subset takes, or only the `@compiled` ones. */
  compileAllSystems: boolean;
  appIcon: string | undefined;
  splash: ProjectPackaging['splash'];
}

export function packagingOptionsOf(manifest: Pick<ProjectManifest, 'packaging' | 'features'>): PackagingOptions {
  const p = manifest.packaging;
  return {
    // Module choices ride here because every caller already spreads these options.
    features: manifest.features,
    modulesByPlatform: p?.modulesByPlatform,
    compressWasm: p?.compressWasm ?? false,
    engineSubpackage: p?.engineSubpackage ?? false,
    excludeScenes: p?.excludeScenes ?? [],
    // A shipping build carries no maps unless the project asked.
    sourcemap: p?.sourceMaps ?? (p?.config === 'development'),
    minifyScripts: p?.minifyScripts ?? true,
    compileAllSystems: p?.compileAllSystems ?? true,
    appIcon: p?.icon,
    splash: p?.splash,
  };
}

export const DEFAULT_RUNTIME_CONFIG: RuntimeProjectConfig = runtimeConfigOf({});

const DEFAULT_PHYSICS_CONFIG: Physics2DPluginConfig = DEFAULT_RUNTIME_CONFIG.physicsConfig;
