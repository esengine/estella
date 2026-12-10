// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import type { App } from '../app/app';
import { defineResource } from '../ecs/resource';
import { engineApi } from '../ecs/bridge/engineApi';
import { getPlatform, platformNow, platformOnAppHide, platformOnAppShow } from '../platform';
import { QualityController, defaultQualityProfile, type QualityConfig, type QualityProfile } from './quality';
import { qualityMaterialConstants } from './qualitySettings/index';
import { getDeviceIdentity } from './renderer';
import { decidePower } from './power';
import { NO_POWER_STATE } from '../device/types';
import { setSkyStillWanted } from '../postprocess/skyStill';
import { qualityEngineValues } from './qualitySettings/index';

/** @experimental */
export const Quality = defineResource<QualityController | null>(null, 'Quality');

const UNMANAGED = defaultQualityProfile('high');

export function qualityProfileOf(app: App): Readonly<QualityProfile> {
    const quality = app.hasResource(Quality) ? app.getResource(Quality) : null;
    return quality?.enabled ? quality.profile : UNMANAGED;
}

export function installQuality(app: App, config: QualityConfig, authoredMsaa: number): void {
    const platform = getPlatform();
    const info = platform.deviceQualityInfo?.();
    const gpu = getDeviceIdentity(app.wasmModule)?.renderer || info?.gpu;
    const quality = new QualityController(config, {
        model: platform.deviceName?.(), ...info, gpu,
    });
    app.insertResource(Quality, quality);
    // A delivery choice and not a level of quality: it holds whatever the level, and whether the quality system is on at all.
    engineApi(app)?.renderer_setAsyncShaderCompile?.(config.asyncShaderCompile === true);
    app.setWaitForGpu(config.waitForGpu === true);
    let applied: Readonly<QualityProfile> | null = null;
    let enabled: boolean | null = null;
    let last = 0;
    let sampledPipeline: App['pipeline'] = null;
    let observedScreenFrame = 0;
    let hidden = false;
    const hide = platformOnAppHide(() => { hidden = true; last = 0; });
    const show = platformOnAppShow(() => { hidden = false; last = 0; });
    const apply = (): void => {
        if (applied === quality.profile && enabled === quality.enabled) return;
        applied = quality.profile;
        enabled = quality.enabled;
        const api = engineApi(app);
        // Temporal anti-aliasing is the one smoothing there is: a multisampled target under it would be paid for and resolved for nothing.
        api?.postprocess_setMsaaSamples?.(enabled ? (applied.antialiasing === 'temporal' ? 1 : applied.msaaSamples) : authoredMsaa);
        const budgets = api?.renderer_setQualityBudgets;
        quality.setLimitation('quality-budgets-unavailable', enabled && !budgets);
        budgets?.(enabled ? applied.shadowAtlasSize : 2048,
            enabled ? applied.shadowCellSize : 512, enabled ? applied.shadowCascades : 4,
            enabled ? applied.particleLimit : 0xffffffff);
        quality.setLimitation('shadow-distance-unavailable',
            enabled && applied.shadowDistance > 0 && !api?.renderer_setShadowDistance);
        api?.renderer_setShadowDistance?.(enabled ? applied.shadowDistance : 0);
        // With no quality policy a soft 2D shadow is drawn with the sixteen samples it always was.
        api?.renderer_setShadow2DSoftSamples?.(enabled ? applied.shadowSoftSamples : 16);
        const setValue = api?.renderer_setQualityValue;
        let delivered = setValue !== undefined;
        for (const [name, value] of qualityEngineValues(enabled ? applied : null)) delivered = setValue?.(name, value) === true && delivered;
        quality.setLimitation('quality-values-unavailable', enabled && !delivered);
        api?.renderer_setDepthPrepass?.(enabled && applied.depthPrepass);
        // With no quality policy a volume is read per pixel, as it always was.
        api?.renderer_setProbesPerPixel?.(!enabled || applied.probesPerPixel);
        setSkyStillWanted(enabled && applied.stillSky);
        api?.renderer_setLightingDirect?.(enabled && applied.lighting === 'direct');
        api?.renderer_setPlanarReflectionQuality?.(enabled ? applied.planarReflectionScale : 0.5,
            enabled ? applied.planarReflectionMaxSize : 1024,
            enabled ? applied.planarReflectionUpdatesPerSecond : 0, enabled === true);
        api?.renderer_setParticleDepthGrid?.(enabled ? applied.particleDepthGrid : 640);
        const material = enabled ? qualityMaterialConstants(applied) : [0, 0, 0, 0];
        api?.renderer_setQualityConstants?.(material[0]!, material[1]!, material[2]!, material[3]!);
        const values = enabled ? applied : UNMANAGED;
        api?.renderer_setLodDistanceScale?.(values.lodDistanceScale);
        api?.renderer_setOcclusionGridSize?.(values.occlusionGridSize);
        api?.renderer_setTargetPoolIdleBudget?.(values.renderTargetIdleMB);
    };
    app.pipeline?.setQuality(quality, apply);
    apply();

    // The device's battery and heat, looked at every few seconds and only when a policy names them: saving lowers the frame cap and the level, and
    // takes only its own lowering off. A cap the game set lower than the saver's is left alone, and one it changes meanwhile is the game's.
    const policy = config.power;
    let powerTimer: ReturnType<typeof setInterval> | null = null;
    if (policy) {
        let capped: { from: number; to: number } | null = null;
        const check = (): void => {
            const state = platform.device?.().power?.() ?? NO_POWER_STATE;
            const decision = decidePower(state, policy);
            quality.setCeiling(decision.ceiling);
            quality.setLimitation('power-saver', decision.saving);
            const now = app.getTargetFrameRate();
            if (decision.saving && decision.fps > 0) {
                // Lowered only: an uncapped loop (0) or a higher cap goes down to the saver's; a lower one stays.
                if (capped === null && (now === 0 || now > decision.fps)) { capped = { from: now, to: decision.fps }; app.setTargetFrameRate(decision.fps); }
                else if (capped !== null && capped.to !== decision.fps && now === capped.to) { capped.to = decision.fps; app.setTargetFrameRate(decision.fps); }
            } else if (capped !== null) {
                // Back to what it was, unless the game has set its own cap since.
                if (now === capped.to) app.setTargetFrameRate(capped.from);
                capped = null;
            }
        };
        check();
        powerTimer = setInterval(check, 5000);
    }
    // The interval is the platform clock's, edge to edge, so it holds what the display made the loop wait; the frame's
    // own run is the loop's reading of it, and the GPU's is the renderer's. A native run also holds the wait for a
    // swapchain image, which grows with the GPU's load: left in, a GPU that is behind reads as a CPU that is. And it
    // misses the driver's own CPU work in the present that follows the run (a GLES swap, Adreno's Vulkan present): left
    // out, a frame the driver's CPU held up reads as one the GPU did, and resolution is lowered for nothing — with no GPU
    // timer to say otherwise, which is the case on those very devices.
    const stop = app.onFrameEnd(() => {
        const pipeline = app.pipeline;
        const screenFrame = pipeline?.completedScreenFrames ?? 0;
        if (pipeline !== sampledPipeline) {
            sampledPipeline = pipeline;
            observedScreenFrame = 0;
            last = 0;
        }
        const drew = screenFrame !== observedScreenFrame;
        observedScreenFrame = screenFrame;
        // A skipped tick repeats the previous GPU reading. It also breaks the interval between consecutive draws.
        if (!drew || hidden || app.isPaused()) {
            last = 0;
            return;
        }
        const now = platformNow();
        if (last > 0) {
            const api = engineApi(app);
            const run = app.getFrameTiming()?.busyMs;
            const gpuMs = api?.renderer_getGpuTimeMs?.();
            // Never to zero, which a sample reads as "not known".
            const busyMs = run !== undefined && run > 0
                ? Math.max(0.01, run - (api?.renderer_getSurfaceWaitMs?.() ?? 0)) + Math.max(0, api?.renderer_getPresentWorkMs?.() ?? 0)
                : run;
            quality.setLimitation('gpu-timer-unavailable', quality.enabled && !(gpuMs !== undefined && gpuMs > 0));
            quality.sample({ frameMs: now - last, busyMs, gpuMs });
        }
        last = now;
    });
    app.addPlugin({ name: 'quality', build() {}, cleanup() { stop(); hide(); show(); if (powerTimer !== null) clearInterval(powerTimer); } });
}
