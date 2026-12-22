// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../src/app/app';
import type { ESEngineModule } from '../src/wasm';
import { Quality, installQuality } from '../src/render/qualityRuntime';
import { getDeviceIdentity } from '../src/render/renderer';

vi.mock('../src/platform', () => ({
    getPlatform: () => ({ deviceName: () => 'desktop', deviceQualityInfo: () => ({ memoryGB: 8, cores: 2 }) }),
    platformNow: () => 1,
    platformOnAppHide: () => () => {}, platformOnAppShow: () => () => {},
}));
vi.mock('../src/ecs/bridge/engineApi', () => ({
    engineApi: () => ({ renderer_setQualityBudgets: vi.fn(), renderer_setShadowDistance: distanceBudget, renderer_setShadow2DSoftSamples: softSamples, renderer_setPlanarReflectionQuality: reflectionBudget, renderer_setDepthPrepass: prepass, renderer_setLightingDirect: lightingDirect, renderer_setLightingMobile: lightingMobile, renderer_setAsyncShaderCompile: asyncCompile, renderer_setProbesPerPixel: probesPerPixel, renderer_setParticleDepthGrid: depthGrid, renderer_setQualityConstants: materialConstants, renderer_setQualityValue: qualityValue, renderer_getGpuTimeMs: gpuTime, renderer_getSurfaceWaitMs: surfaceWait, renderer_getPresentWorkMs: presentWork }),
}));

const gpuTime = vi.hoisted(() => vi.fn(() => -1));
const { presentWork, distanceBudget, softSamples, reflectionBudget, prepass, lightingDirect, lightingMobile, asyncCompile, probesPerPixel, depthGrid, materialConstants, qualityValue, surfaceWait } = vi.hoisted(() => ({ presentWork: vi.fn(() => 0), surfaceWait: vi.fn(() => 0), distanceBudget: vi.fn(), softSamples: vi.fn(), reflectionBudget: vi.fn(), prepass: vi.fn(), lightingDirect: vi.fn(), lightingMobile: vi.fn(), asyncCompile: vi.fn(), probesPerPixel: vi.fn(), depthGrid: vi.fn(), materialConstants: vi.fn(), qualityValue: vi.fn((_key: string, _value: number) => true) }));

describe('quality runtime device selection', () => {
    it('does not count the wait for a swapchain image as the frame being busy, so a GPU that is behind lowers resolution', async () => {
        const platform = await import('../src/platform');
        const frames: Array<() => void> = [];
        let now = 0;
        const clock = vi.spyOn(platform, 'platformNow').mockImplementation(() => now);
        let controller: import('../src/render/quality').QualityController;
        const pipeline = { setQuality: vi.fn(), completedScreenFrames: 0 };
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline, addPlugin: vi.fn(), setWaitForGpu: vi.fn(), isPaused: () => false,
            getFrameTiming: () => ({ seq: 1, frameMs: 24, busyMs: 22 }),
            onFrameEnd: (fn: () => void) => { frames.push(fn); return () => {}; },
        } as unknown as App;
        installQuality(app, { mode: 'medium', dynamicResolution: true, profiles: { medium: { renderScale: 1, minRenderScale: 0.5 } } }, 1);
        const run = (count: number): void => {
            for (let i = 0; i < count; i++) { now += 24; ++pipeline.completedScreenFrames; frames[0]!(); }
        };
        // 22 ms of a 16.7 ms budget with nothing waited for is the CPU's frame: resolution stays.
        run(100);
        expect(controller!.report()).toMatchObject({ renderScale: 1, busyMs: 22, limitations: expect.arrayContaining(['gpu-timer-unavailable']) });
        // The same run, 15 ms of it blocked on the swapchain, is the GPU's.
        surfaceWait.mockReturnValue(15);
        run(100);
        expect(controller!.report().renderScale).toBeLessThan(1);
        surfaceWait.mockReturnValue(0);
        clock.mockRestore();
    });
    it('counts the driver CPU work in the present as the frame being busy, so a CPU-bound GLES frame keeps its resolution', async () => {
        const platform = await import('../src/platform');
        const frames: Array<() => void> = [];
        let now = 0;
        const clock = vi.spyOn(platform, 'platformNow').mockImplementation(() => now);
        let controller: import('../src/render/quality').QualityController;
        const pipeline = { setQuality: vi.fn(), completedScreenFrames: 0 };
        // An Adreno 512 on GLES (issue 247): the systems run 9 ms, the swap builds the GPU's commands for 9 more on the same
        // thread, the frame comes every 20 ms, and there is no GPU timer.
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline, addPlugin: vi.fn(), setWaitForGpu: vi.fn(), isPaused: () => false,
            getFrameTiming: () => ({ seq: 1, frameMs: 20, busyMs: 9 }),
            onFrameEnd: (fn: () => void) => { frames.push(fn); return () => {}; },
        } as unknown as App;
        installQuality(app, { mode: 'medium', dynamicResolution: true, profiles: { medium: { renderScale: 1, minRenderScale: 0.5 } } }, 1);
        const run = (count: number): void => {
            for (let i = 0; i < count; i++) { now += 20; ++pipeline.completedScreenFrames; frames[0]!(); }
        };
        presentWork.mockReturnValue(9);
        run(200);
        expect(controller!.report()).toMatchObject({ renderScale: 1, busyMs: 18 });
        // Without the reading the same frames look held up by the GPU, which is what lowered the scale before.
        presentWork.mockReturnValue(0);
        run(200);
        expect(controller!.report().renderScale).toBeLessThan(1);
        clock.mockRestore();
    });
    it('ignores idle ticks and starts a new timing interval when screen rendering resumes', async () => {
        const platform = await import('../src/platform');
        let now = 0;
        const clock = vi.spyOn(platform, 'platformNow').mockImplementation(() => now);
        const pipeline = { setQuality: vi.fn(), completedScreenFrames: 0 };
        let frameEnd!: () => void;
        const insertResource = vi.fn();
        const app = { wasmModule: null, pipeline, insertResource, addPlugin: vi.fn(),
            setWaitForGpu: vi.fn(), isPaused: () => false,
            getFrameTiming: () => undefined,
            onFrameEnd: (fn: () => void) => { frameEnd = fn; return () => {}; },
        } as unknown as App;
        const tick = (draw: boolean, delta = 24) => {
            now += delta;
            if (draw) ++pipeline.completedScreenFrames;
            frameEnd();
        };
        gpuTime.mockClear().mockReturnValue(30);
        try {
            installQuality(app, { mode: 'high', dynamicResolution: true,
                profiles: { high: { renderScale: 1, minRenderScale: 0.5 } } }, 1);
            const quality = insertResource.mock.calls[0]![1] as import('../src/render/quality').QualityController;
            tick(true);
            tick(true);
            for (let i = 0; i < 60; ++i) tick(false);
            expect(gpuTime).toHaveBeenCalledTimes(1);
            expect(quality.renderScale).toBe(1);

            const sample = vi.spyOn(quality, 'sample');
            tick(true, 180);
            expect(sample).not.toHaveBeenCalled();
            tick(true);
            expect(sample).toHaveBeenCalledWith({ frameMs: 24, busyMs: undefined, gpuMs: 30 });
            for (let i = 0; i < 60; ++i) tick(true);
            expect(quality.renderScale).toBeLessThan(1);
        } finally {
            gpuTime.mockReturnValue(-1);
            clock.mockRestore();
        }
    });
    it('applies the tier shadow range and restores camera coverage when disabled', () => {
        let apply: (() => void) | undefined;
        let controller: import('../src/render/quality').QualityController;
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline: { setQuality: (_: unknown, callback: () => void) => { apply = callback; } },
            addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {},
        } as unknown as App;
        installQuality(app, { mode: 'high', profiles: { high: { shadowDistance: 60, planarReflectionScale: 0.75, planarReflectionMaxSize: 1536 } } }, 4);
        expect(reflectionBudget).toHaveBeenLastCalledWith(0.75, 1536, 0, true);
        expect(distanceBudget).toHaveBeenLastCalledWith(60);
        controller!.setMode('off'); apply!();
        expect(distanceBudget).toHaveBeenLastCalledWith(0);
        expect(reflectionBudget).toHaveBeenLastCalledWith(0.5, 1024, 0, false);
    });
    it('sends the GPU particles\' depth grid and the material constants of the level, and the authored ones when the quality system is off', () => {
        let apply: (() => void) | undefined;
        let controller: import('../src/render/quality').QualityController;
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline: { setQuality: (_: unknown, callback: () => void) => { apply = callback; } },
            addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {},
        } as unknown as App;
        installQuality(app, { mode: 'low', profiles: { low: { refractionSamples: 3 } } }, 4);
        expect(depthGrid).toHaveBeenLastCalledWith(320);
        expect(materialConstants).toHaveBeenLastCalledWith(3, 8, 8, 12);
        controller!.setMode('medium'); apply!();
        expect(depthGrid).toHaveBeenLastCalledWith(480);
        expect(materialConstants).toHaveBeenLastCalledWith(6, 8, 16, 16);
        controller!.setMode('off'); apply!();
        expect(depthGrid).toHaveBeenLastCalledWith(640);
        expect(materialConstants).toHaveBeenLastCalledWith(0, 0, 0, 0);
    });
    it('draws a soft 2D shadow with the samples of its level, and with the sixteen it always had when the quality system is off', () => {
        let apply: (() => void) | undefined;
        let controller: import('../src/render/quality').QualityController;
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline: { setQuality: (_: unknown, callback: () => void) => { apply = callback; } },
            addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {},
        } as unknown as App;
        installQuality(app, { mode: 'low', profiles: { low: { shadowSoftSamples: 6 } } }, 4);
        expect(softSamples).toHaveBeenLastCalledWith(6);
        controller!.setMode('off'); apply!();
        expect(softSamples).toHaveBeenLastCalledWith(16);
    });
    it('tells the engine each value a setting names by its engine name, clamped by the table, and the high value with the quality system off', () => {
        let apply: (() => void) | undefined;
        let controller: import('../src/render/quality').QualityController;
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline: { setQuality: (_: unknown, callback: () => void) => { apply = callback; } },
            addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {},
        } as unknown as App;
        const sent = (): Record<string, number> => Object.fromEntries(qualityValue.mock.calls.map((c) => [c[0], c[1]]));
        qualityValue.mockClear();
        installQuality(app, { mode: 'low', profiles: { low: { shadowFilterSamples: 40, shadowBlockerSamples: 16, loopLights: 0 } as never } }, 4);
        expect(sent()).toEqual({ loopLights: 1, tiledLights: 32, shadowTiles: 8, textureStreaming: 1, cutoutMipSharpen: 1, depthOcclusion: 1, sharpUpscale: 0, simpleBakedSurfaces: 1, packedSceneColor: 1, gpuPlacementInstances: 4096 });
        expect(materialConstants).toHaveBeenLastCalledWith(expect.any(Number), 16, 8, 12);
        controller!.setMode('medium'); apply!();
        expect(sent()).toEqual({ loopLights: 12, tiledLights: 64, shadowTiles: 12, textureStreaming: 1, cutoutMipSharpen: 1, depthOcclusion: 1, sharpUpscale: 1, simpleBakedSurfaces: 0, packedSceneColor: 0, gpuPlacementInstances: 4096 });
        controller!.setMode('off'); apply!();
        expect(sent()).toEqual({ loopLights: 16, tiledLights: 1024, shadowTiles: 16, textureStreaming: 0, cutoutMipSharpen: 1, depthOcclusion: 1, sharpUpscale: 1, simpleBakedSurfaces: 0, packedSceneColor: 0, gpuPlacementInstances: 4096 });
    });
    it('turns the depth prepass on for a level that asks for it and off with the quality system, or for a level that does not', () => {
        let apply: (() => void) | undefined;
        let controller: import('../src/render/quality').QualityController;
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline: { setQuality: (_: unknown, callback: () => void) => { apply = callback; } },
            addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {},
        } as unknown as App;
        installQuality(app, { mode: 'high' }, 4);
        expect(prepass).toHaveBeenLastCalledWith(true);
        // Low asks for it too: a discard in a cut-out material keeps a phone GPU from dropping hidden fragments itself.
        controller!.setMode('low'); apply!();
        expect(prepass).toHaveBeenLastCalledWith(true);
        controller!.setMode('medium'); apply!();
        expect(prepass).toHaveBeenLastCalledWith(true);
        controller!.setMode('off'); apply!();
        expect(prepass).toHaveBeenLastCalledWith(false);
        installQuality(app, { mode: 'low', profiles: { low: { depthPrepass: false } } }, 4);
        expect(prepass).toHaveBeenLastCalledWith(false);
    });
    it('reads probe volumes per object at low, per pixel at medium and high, and per pixel with the quality system off', () => {
        let apply: (() => void) | undefined;
        let controller: import('../src/render/quality').QualityController;
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline: { setQuality: (_: unknown, callback: () => void) => { apply = callback; } },
            addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {},
        } as unknown as App;
        installQuality(app, { mode: 'low' }, 4);
        expect(probesPerPixel).toHaveBeenLastCalledWith(false);
        controller!.setMode('medium'); apply!();
        expect(probesPerPixel).toHaveBeenLastCalledWith(true);
        controller!.setMode('high'); apply!();
        expect(probesPerPixel).toHaveBeenLastCalledWith(true);
        controller!.setMode('off'); apply!();
        expect(probesPerPixel).toHaveBeenLastCalledWith(true);
        // A project may keep the per-pixel read at low, or drop it at high.
        installQuality(app, { mode: 'low', profiles: { low: { probesPerPixel: true } } }, 4);
        expect(probesPerPixel).toHaveBeenLastCalledWith(true);
        installQuality(app, { mode: 'high', profiles: { high: { probesPerPixel: false } } }, 4);
        expect(probesPerPixel).toHaveBeenLastCalledWith(false);
        installQuality(app, { mode: 'low', profiles: { low: { probesPerPixel: 'yes' as never } } }, 4);
        expect(probesPerPixel).toHaveBeenLastCalledWith(false);
    });
    it('lights 3D surfaces directly at medium, with the small-GPU composition at low, fully at high, and fully with the quality system off', () => {
        let apply: (() => void) | undefined;
        let controller: import('../src/render/quality').QualityController;
        const app = { wasmModule: null, insertResource: (_: unknown, value: typeof controller) => { controller = value; },
            pipeline: { setQuality: (_: unknown, callback: () => void) => { apply = callback; } },
            addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {},
        } as unknown as App;
        installQuality(app, { mode: 'medium' }, 4);
        expect(lightingDirect).toHaveBeenLastCalledWith(true);
        expect(lightingMobile).toHaveBeenLastCalledWith(false);
        controller!.setMode('low'); apply!();
        expect(lightingDirect).toHaveBeenLastCalledWith(true);
        expect(lightingMobile).toHaveBeenLastCalledWith(true);
        controller!.setMode('high'); apply!();
        expect(lightingDirect).toHaveBeenLastCalledWith(false);
        expect(lightingMobile).toHaveBeenLastCalledWith(false);
        controller!.setMode('off'); apply!();
        expect(lightingDirect).toHaveBeenLastCalledWith(false);
        expect(lightingMobile).toHaveBeenLastCalledWith(false);
        installQuality(app, { mode: 'medium', profiles: { medium: { lighting: 'full' } } }, 4);
        expect(lightingDirect).toHaveBeenLastCalledWith(false);
        installQuality(app, { mode: 'medium', profiles: { medium: { lighting: 'mobile' } } }, 4);
        expect(lightingDirect).toHaveBeenLastCalledWith(true);
        expect(lightingMobile).toHaveBeenLastCalledWith(true);
        installQuality(app, { mode: 'high', profiles: { high: { lighting: 'bogus' as never } } }, 4);
        expect(lightingDirect).toHaveBeenLastCalledWith(false);
    });
    it('leaves shader compiles waited for unless the config asks for them not to be, whatever the level', () => {
        const app = { wasmModule: null, insertResource: vi.fn(), addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {} } as unknown as App;
        installQuality(app, { mode: 'high' }, 4);
        expect(asyncCompile).toHaveBeenLastCalledWith(false);
        installQuality(app, { mode: 'off', asyncShaderCompile: true }, 4);
        expect(asyncCompile).toHaveBeenLastCalledWith(true);
        installQuality(app, { mode: 'low', asyncShaderCompile: true }, 4);
        expect(asyncCompile).toHaveBeenLastCalledWith(true);
    });
    it('uses this app’s actual renderer identity when a GPU rule matches', () => {
        const insertResource = vi.fn();
        const wasmModule = { deviceIdentity: () => 'WebGL2|NVIDIA|RTX 3060|driver' } as ESEngineModule;
        const app = { wasmModule, insertResource, addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {} } as unknown as App;
        installQuality(app, { mode: 'auto', deviceRules: [{ level: 'high', gpuIncludes: 'RTX' }] }, 1);
        expect(insertResource).toHaveBeenCalledWith(Quality, expect.anything());
        expect(insertResource.mock.calls[0][1].report()).toMatchObject({ level: 'high', reason: 'device-rule' });
        expect(getDeviceIdentity(wasmModule)?.renderer).toBe('RTX 3060');
    });

    it('uses platform capacity when this app provides no GPU identity', () => {
        const insertResource = vi.fn();
        const app = { wasmModule: null, insertResource, addPlugin: vi.fn(), setWaitForGpu: vi.fn(), onFrameEnd: () => () => {} } as unknown as App;
        installQuality(app, { mode: 'auto', deviceRules: [{ level: 'high', gpuIncludes: 'RTX' }] }, 1);
        expect(insertResource.mock.calls[0][1].report()).toMatchObject({ level: 'low', reason: 'device-capacity' });
        expect(getDeviceIdentity(null)).toBeNull();
    });
});
