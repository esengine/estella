// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    renderOptions.ts
 * @brief   What a project declares about its frame, handed to whichever core runs it.
 *
 * One function per moment, called by every core, so the web and native apps apply the same options.
 */
import { setLinearColorSpace } from '../ecs/env';
import { outputTransformCode, type OutputTransform } from '../postprocess/PostProcessAPI';
import { installQuality } from '../render/qualityRuntime';
import { ScreenScaling, SCREEN_FIT_OFF, type ScreenScalingData } from '../camera/ScreenScaling';
import { RenderResolution } from '../camera/presentPlan';
import { defaultQualityMode, type QualityConfig } from '../render/quality';
import { getPlatform } from '../platform';
import type { App } from './app';
import { SKIN_CACHE_DEFAULTS, type SkinCacheConfig } from '../render/skinCache';

export { SKIN_CACHE_DEFAULTS, isDefaultSkinCache, type SkinCacheConfig } from '../render/skinCache';

/** The engine entry points these reach, by the names the wasm module and the native host's API share. */
export interface RenderOptionsApi {
    renderer_setColorSpace?(linear: number): void;
    renderer_setYSortLayers?(layers: number): void;
    renderer_setDepthLayers?(layers: number): void;
    renderer_setFullResolutionLayers?(layers: number): void;
    postprocess_setOutputTransform?(code: number): void;
    postprocess_setMsaaSamples?(samples: number): void;
    renderer_setAsyncComputeEnabled?(enabled: boolean): void;
    renderer_setSkinCache?(enabled: number, behavior: number, maxMegabytes: number): void;
}

/** Hands a skin cache config to the engine; absent is the defaults. */
export function applySkinCache(api: RenderOptionsApi, config: SkinCacheConfig | undefined): void {
    const c = config ?? SKIN_CACHE_DEFAULTS;
    api.renderer_setSkinCache?.(c.enabled ? 1 : 0, c.behavior === 'exclusive' ? 1 : 0, c.maxMegabytes);
}

export interface RenderOptions {
    colorSpace?: 'gamma' | 'linear';
    ySortLayers?: number;
    depthLayers?: number;
    fullResolutionLayers?: number;
    outputTransform?: OutputTransform;
    msaaSamples?: number;
    asyncCompute?: boolean;
    skinCache?: SkinCacheConfig;
    screenFit?: ScreenScalingData;
    quality?: QualityConfig;
}

/**
 * Before any shader compiles, since they compile against it. Always applied: the renderer outlives an App across a
 * realm reload and a fresh App must reset a prior session's mode.
 */
export function applyColorSpace(api: RenderOptionsApi, options: RenderOptions | undefined): void {
    setLinearColorSpace(options?.colorSpace === 'linear');
    api.renderer_setColorSpace?.(options?.colorSpace === 'linear' ? 1 : 0);
}

/** Once the renderer exists, since it creates the post-process pipeline. Always applied, like the colour space. */
export function applyFrameOptions(api: RenderOptionsApi, options: RenderOptions | undefined): void {
    api.renderer_setYSortLayers?.((options?.ySortLayers ?? 0) >>> 0);
    api.renderer_setDepthLayers?.((options?.depthLayers ?? 0) >>> 0);
    api.renderer_setFullResolutionLayers?.((options?.fullResolutionLayers ?? 0) >>> 0);
    api.postprocess_setOutputTransform?.(outputTransformCode(options?.outputTransform));
    api.postprocess_setMsaaSamples?.((options?.msaaSamples ?? 4) >>> 0);
    api.renderer_setAsyncComputeEnabled?.(options?.asyncCompute ?? false);
    applySkinCache(api, options?.skinCache);
}

/** Once the App's plugins are in: what the options install as resources on it. */
export function applyAppOptions(app: App, options: RenderOptions | undefined): void {
    // Installed only on opt-in (a scale mode or a render policy); without it CameraPlugin keeps the Canvas-or-raw fit.
    if (options?.screenFit
        && (options.screenFit.scaleMode > SCREEN_FIT_OFF
            || (options.screenFit.renderPolicy ?? RenderResolution.Surface) !== RenderResolution.Surface)) {
        app.insertResource(ScreenScaling, { ...options.screenFit });
    }
    // A quality block without a mode (only delivery choices) falls back to the platform default.
    const mode = options?.quality?.mode ?? defaultQualityMode(getPlatform().isHandheld?.() ?? false, options?.quality?.handheldMode);
    if (options?.quality || mode !== 'off') installQuality(app, { ...options?.quality, mode }, options?.msaaSamples ?? 4);
}
