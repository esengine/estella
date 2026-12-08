// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { COMPONENT_META } from './ecs/component.generated';
import { col } from './math/color';
import { getResourceManager, setRetainedBudget, setTextureBudget } from './wasm/resourceManager';
import { setWorldgenLimits, WORLDGEN_LIMIT_DEFAULTS } from './worldgenLimits';

// Values with a C++ backing read the generated metadata (Canvas ctor defaults,
// Sprite's editor_default annotation) so these constants cannot drift from the
// ES_PROPERTY sites they restate.
const canvasDefaults = COMPONENT_META.Canvas.defaults as {
    designResolution: { x: number; y: number };
    pixelsPerUnit: number;
};
export const DEFAULT_DESIGN_WIDTH = canvasDefaults.designResolution.x;
export const DEFAULT_DESIGN_HEIGHT = canvasDefaults.designResolution.y;
export const DEFAULT_PIXELS_PER_UNIT = canvasDefaults.pixelsPerUnit;
export const DEFAULT_TEXT_CANVAS_SIZE = 512;
export const DEFAULT_SPRITE_SIZE = {
    ...(COMPONENT_META.Sprite.editorDefaults as { size: { x: number; y: number } }).size,
};
export const DEFAULT_FONT_FAMILY = 'Arial';
export const DEFAULT_FONT_SIZE = 24;
export const DEFAULT_LINE_HEIGHT = 1.2;
export const DEFAULT_MAX_DELTA_TIME = 0.5;
export const DEFAULT_FALLBACK_DT = 1 / 60;
export const DEFAULT_GRAVITY = { x: 0, y: -9.81 };
export const DEFAULT_FIXED_TIMESTEP = 1 / 60;
export const DEFAULT_SPINE_SKIN = 'default';

const LOADING_DEFAULTS = {
    chunksInFlight: 16,
    preloadConcurrency: 6,
    terrainPagesInFlight: 16,
    planetTilesKept: WORLDGEN_LIMIT_DEFAULTS.tilesKept,
    worldPlanCacheLimit: WORLDGEN_LIMIT_DEFAULTS.cacheLimit,
    worldPlansKept: WORLDGEN_LIMIT_DEFAULTS.plansKept,
};

export const RuntimeConfig = {
    sceneTransitionDuration: 0.3,
    sceneTransitionColor: { r: 0, g: 0, b: 0, a: 1 } as { r: number; g: number; b: number; a: number },
    /** The family a Text with no `fontFamily` of its own rasterizes with. */
    defaultFontFamily: DEFAULT_FONT_FAMILY,
    /** Seconds an Auto Text's scale stays at 1 before it goes back from SDF to bitmap glyphs (0 at once). */
    textBitmapSettle: 0.4,
    maxDeltaTime: 0.25,
    maxFixedSteps: 8,
    /** The frame-rate cap the project declared (0 = none); the live cap is the App's, which a game or the power policy may move. */
    maxFrameRate: 0,
    textCanvasSize: 512,
    assetLoadTimeout: 30000,
    assetFailureCooldown: 5000,
    /** Whether several fingers are handled at once, until a game says otherwise with `Input.setMultiTouch`. */
    multiTouch: true,
    /**
     * Whether a terrain's pages are made on the planning workers where the host has them, or on the main thread a piece a frame.
     * Off for a host with one worker for everything (a mini-game) whose plants and world should not wait behind the ground, or
     * where a second copy of the heightmap is memory the game does not have.
     */
    terrainPagesOnWorkers: true,
    /**
     * Whether a heightmap terrain's pages are drawn by the GPU straight into its atlases, where the renderer can: a page is then a
     * couple of small draws, where it was a millisecond or two of sampling on a worker or the main thread and an upload. Off makes
     * every page on the CPU, as a ground no shader can read (noise, a provider's, one a world paints) always is.
     */
    terrainPagesOnGpu: true,
    /**
     * Resident GPU-texture byte budget (see setTextureBudget). Released-but-
     * budgeted textures stay resident as an evictable LRU cache, so re-entering
     * a scene (or streaming an area back in) revives them instead of
     * re-fetching + re-decoding. 0 turns the cache off (free at refcount 0).
     */
    textureCacheBudget: 64 * 1024 * 1024,
    /**
     * Decoded audio-buffer byte budget — the audio mirror of
     * textureCacheBudget. Released buffers stay as an evictable warm cache
     * (instantly playable, revived without re-fetch + re-decode) and the
     * oldest are dropped past this budget. Read live by AudioAPI, so changes
     * apply without re-init. 0 turns the warm cache off.
     */
    audioCacheBudget: 32 * 1024 * 1024,
    /**
     * How many bytes of CPU copies the graphics device may keep to survive a GPU
     * loss before it warns (see setRetainedBudget). The engine keeps about 28 KiB
     * of its own; this is one 2048×2048 image. 0 never warns.
     */
    retainedBudget: 16 * 1024 * 1024,
    ...LOADING_DEFAULTS,
};

// =============================================================================
// Build Runtime Config
// =============================================================================

export interface RuntimeBuildConfig {
    sceneTransitionDuration?: number;
    sceneTransitionColor?: string;
    defaultFontFamily?: string;
    maxDeltaTime?: number;
    maxFixedSteps?: number;
    /**
     * The most frames a second the game draws, as `App.setTargetFrameRate` takes it; 0 (the default) follows the display, which on a
     * 120 or 165 Hz phone is that many frames and that much heat.
     */
    maxFrameRate?: number;
    textCanvasSize?: number;
    /**
     * Seconds an Auto-mode Text's scale must stay at 1 before its glyphs go back from SDF to bitmap; 0 switches at once. Longer suits an
     * animation that rests at 1 between pulses, which would otherwise rasterize its glyphs again every cycle.
     */
    textBitmapSettle?: number;
    assetLoadTimeout?: number;
    assetFailureCooldown?: number;
    textureCacheBudget?: number;
    audioCacheBudget?: number;
    retainedBudget?: number;
    /** Handle several fingers at once (the default), or one at a time; `Input.setMultiTouch` changes it while the game runs. */
    multiTouch?: boolean;
    /** Make a terrain's pages on the planning workers (the default), or on the main thread. */
    terrainPagesOnWorkers?: boolean;
    /** Draw a heightmap terrain's pages on the GPU (the default), or make them on the CPU. */
    terrainPagesOnGpu?: boolean;
    chunksInFlight?: number;
    preloadConcurrency?: number;
    terrainPagesInFlight?: number;
    planetTilesKept?: number;
    worldPlanCacheLimit?: number;
    worldPlansKept?: number;
}

/**
 * What every {@link RuntimeBuildConfig} field is when a project says nothing, in the units the config is written in (seconds, milliseconds,
 * bytes, `#rrggbb`). A project block carries only what differs from these, so an untouched project ships the bytes it always did.
 */
export const RUNTIME_BUILD_DEFAULTS: Readonly<Required<RuntimeBuildConfig>> = {
    sceneTransitionDuration: 0.3,
    sceneTransitionColor: '#000000',
    defaultFontFamily: DEFAULT_FONT_FAMILY,
    maxDeltaTime: 0.25,
    maxFixedSteps: 8,
    maxFrameRate: 0,
    textCanvasSize: 512,
    textBitmapSettle: 0.4,
    assetLoadTimeout: 30000,
    assetFailureCooldown: 5000,
    textureCacheBudget: 64 * 1024 * 1024,
    audioCacheBudget: 32 * 1024 * 1024,
    retainedBudget: 16 * 1024 * 1024,
    multiTouch: true,
    terrainPagesOnWorkers: true,
    terrainPagesOnGpu: true,
    ...LOADING_DEFAULTS,
};

const RUNTIME_BUILD_LIMITS = {
    sceneTransitionDuration: [0, 10, false],
    maxDeltaTime: [0.01, 5, false],
    maxFixedSteps: [1, 64, true],
    maxFrameRate: [0, 240, true],
    textCanvasSize: [64, 4096, true],
    textBitmapSettle: [0, 10, false],
    assetLoadTimeout: [1000, 600000, true],
    assetFailureCooldown: [0, 600000, true],
    textureCacheBudget: [0, 4096 * 1024 * 1024, true],
    audioCacheBudget: [0, 1024 * 1024 * 1024, true],
    retainedBudget: [0, 1024 * 1024 * 1024, true],
    chunksInFlight: [1, 256, true],
    preloadConcurrency: [1, 64, true],
    terrainPagesInFlight: [1, 256, true],
    planetTilesKept: [64, 1000000, true],
    worldPlanCacheLimit: [1000, 10000000, true],
    worldPlansKept: [1, 1024, true],
} as const satisfies Record<string, readonly [min: number, max: number, integer: boolean]>;

/**
 * The runtime tuning a project declared, read from untrusted JSON: a field of the wrong type is dropped, a number is held to its range, and a value
 * equal to its default is dropped too (absence is how a default is written everywhere else in a project). Nothing here invents a value.
 * @experimental
 */
export function parseRuntimeBuildConfig(value: unknown): RuntimeBuildConfig {
    const raw = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const config: RuntimeBuildConfig = {};
    for (const [key, [min, max, integer]] of Object.entries(RUNTIME_BUILD_LIMITS) as [keyof typeof RUNTIME_BUILD_LIMITS, readonly [number, number, boolean]][]) {
        const v = raw[key];
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const held = Math.min(max, Math.max(min, integer ? Math.round(v) : v));
        if (held !== RUNTIME_BUILD_DEFAULTS[key]) config[key] = held;
    }
    const color = raw.sceneTransitionColor;
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) && color.toLowerCase() !== RUNTIME_BUILD_DEFAULTS.sceneTransitionColor) {
        config.sceneTransitionColor = color.toLowerCase();
    }
    if (raw.multiTouch === false) config.multiTouch = false;
    if (raw.terrainPagesOnWorkers === false) config.terrainPagesOnWorkers = false;
    if (raw.terrainPagesOnGpu === false) config.terrainPagesOnGpu = false;
    const family = raw.defaultFontFamily;
    if (typeof family === 'string' && family.trim() !== '' && family.length <= 200 && family !== RUNTIME_BUILD_DEFAULTS.defaultFontFamily) {
        config.defaultFontFamily = family;
    }
    return config;
}

export function applyBuildRuntimeConfig(
    app: { setMaxDeltaTime(v: number): void; setMaxFixedSteps(v: number): void; setTargetFrameRate?(fps: number): void },
    config: RuntimeBuildConfig,
): void {
    if (config.maxDeltaTime !== undefined) {
        RuntimeConfig.maxDeltaTime = config.maxDeltaTime;
        app.setMaxDeltaTime(config.maxDeltaTime);
    }
    if (config.maxFixedSteps !== undefined) {
        RuntimeConfig.maxFixedSteps = config.maxFixedSteps;
        app.setMaxFixedSteps(config.maxFixedSteps);
    }
    // Only a cap the project set: absence leaves whatever the game or a host asked for before boot.
    RuntimeConfig.maxFrameRate = config.maxFrameRate ?? 0;
    if (config.maxFrameRate !== undefined) app.setTargetFrameRate?.(config.maxFrameRate);
    if (config.textCanvasSize !== undefined) {
        RuntimeConfig.textCanvasSize = config.textCanvasSize;
    }
    // Always written: a realm booted again must not keep the wait of the project before it.
    RuntimeConfig.textBitmapSettle = config.textBitmapSettle ?? RUNTIME_BUILD_DEFAULTS.textBitmapSettle;
    // Written only when off, so absence is on: a realm booted again must not keep a false from before.
    RuntimeConfig.multiTouch = config.multiTouch ?? true;
    RuntimeConfig.terrainPagesOnWorkers = config.terrainPagesOnWorkers ?? true;
    RuntimeConfig.terrainPagesOnGpu = config.terrainPagesOnGpu ?? true;
    if (config.defaultFontFamily !== undefined) {
        RuntimeConfig.defaultFontFamily = config.defaultFontFamily;
    }
    if (config.sceneTransitionDuration !== undefined) {
        RuntimeConfig.sceneTransitionDuration = config.sceneTransitionDuration;
    }
    if (config.sceneTransitionColor) {
        RuntimeConfig.sceneTransitionColor = col.fromHex(config.sceneTransitionColor);
    }
    if (config.assetLoadTimeout !== undefined) {
        RuntimeConfig.assetLoadTimeout = config.assetLoadTimeout;
    }
    if (config.assetFailureCooldown !== undefined) {
        RuntimeConfig.assetFailureCooldown = config.assetFailureCooldown;
    }
    if (config.textureCacheBudget !== undefined) {
        RuntimeConfig.textureCacheBudget = config.textureCacheBudget;
        // This runs after app creation, where corePlugin already applied the
        // default budget — push the configured value through to the pool.
        if (getResourceManager()) setTextureBudget(config.textureCacheBudget);
    }
    if (config.retainedBudget !== undefined) {
        RuntimeConfig.retainedBudget = config.retainedBudget;
        if (getResourceManager()) setRetainedBudget(config.retainedBudget);
    }
    if (config.audioCacheBudget !== undefined) {
        // AudioAPI reads this live at every budget check — no push needed.
        RuntimeConfig.audioCacheBudget = config.audioCacheBudget;
    }
    for (const key of Object.keys(LOADING_DEFAULTS) as (keyof typeof LOADING_DEFAULTS)[]) RuntimeConfig[key] = config[key] ?? LOADING_DEFAULTS[key];
    setWorldgenLimits({ tilesKept: RuntimeConfig.planetTilesKept, cacheLimit: RuntimeConfig.worldPlanCacheLimit, plansKept: RuntimeConfig.worldPlansKept });
}
