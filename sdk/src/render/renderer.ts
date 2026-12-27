// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { World } from '../ecs/world';
import { withMalloc } from '../wasm/wasmScratch';
import { readLodDecision } from './lodDecision';
import { ENGINE_WEBGPU_FEATURES } from './webgpuFeatures';
import { onWorldUnitsPerMeter } from '../ecs/worldUnits';
import { flushEngineStamps } from '../ecs/engineStamps';
import type { ESEngineModule, CppRegistry } from '../wasm';
import { CoreApiBridge } from '../wasm/CoreApiBridge';
import { handleWasmError } from '../wasm/wasmError';
import { requireResourceManager } from '../wasm/resourceManager';
import { platformOnContextLost } from '../platform';
import { findWebGL2Context } from '../asset/glTextureUpload';
import { log } from '../util/logger';
import { decodeFrameCapture, replayToDrawCall as replayToDrawCallImpl, getSnapshotImageData as getSnapshotImpl, snapshotMatchesCapture as snapshotMatchesImpl, type FrameCaptureData } from './frameCapture';
import { acquireWebGPUDevice } from './webgpuBoot';
import { ATLAS_REFUSAL, LIGHT_REFUSAL } from './refusals';
import { nativeEngineApi, worldEngineApi, type EngineApi } from '../ecs/bridge/engineApi';
import { SKIN_CACHE_DEFAULTS, type SkinCacheConfig } from './skinCache';
import { readSource } from './derivedState';
import { DeviceSource, setDeviceGenerationReader } from './deviceSource';

export enum RenderStage {
    Background = 0,
    Opaque = 1,
    Transparent = 2,
    Overlay = 3,
}

export type RenderTargetHandle = number;

export interface RenderStats {
    /** The draws of the scene's and the overlay's lists, after batching: what the draw calls a frame debugger lists add up to. */
    drawCalls: number;
    /**
     * Every draw the GPU was asked for, every pass included: shadow maps, the depth prepass, reflections, motion vectors and post-processing as well as
     * the scene. This is the number a draw call budget is held to.
     */
    gpuDraws: number;
    triangles: number;
    sprites: number;
    text: number;
    /// Triangles posed by a skeletal runtime — Spine and DragonBones both count here.
    skeletal: number;
    meshes: number;
    culled: number;
}

/**
 * How a frame reaches the engine (wasm heap on web, typed arrays on native), so orchestration is written once.
 * Render targets, capture and editor queries stay wasm-only.
 */
export interface RendererBackend {
    init(width: number, height: number): void;
    resize(width: number, height: number): void;
    beginFrame(elapsedSec: number): void;
    /** The point the frames are drawn relative to (render/renderOrigin.ts). A host predating it draws relative to zero. */
    setOrigin?(x: number, y: number, z: number): void;
    /** Where parallax layers are measured from (the editor's view); unset, the drawing camera. A host predating it uses the camera. */
    setParallaxAnchor?(set: boolean, x: number, y: number): void;
    updateTransforms(registry: CppRegistry): void;
    begin(viewProjection: Float32Array, target: number, clearFlags: number,
          r: number, g: number, b: number, a: number,
          clearX: number, clearY: number, clearW: number, clearH: number): void;
    submitAll(registry: CppRegistry,
              vpX: number, vpY: number, vpW: number, vpH: number): void;
    flush(): void;
    end(): void;
    /** Closes the frame. Per FRAME, not per camera: this is where a backend
     *  holding a swapchain image for the duration of one gives it back. */
    endFrame(): void;
    /** Whether this core can draw the frame's screen overlay. False means it
     *  keeps screen UI in the world domain, as every core did before the pass
     *  existed — the partition and the pass ship in the same binary, so the two
     *  answers cannot disagree. */
    hasScreenOverlay(): boolean;
    beginScreenOverlay(projection: Float32Array,
                       vpX: number, vpY: number, vpW: number, vpH: number): void;
    submitScreenOverlay(registry: CppRegistry): void;
    /** Whether this pass draws what the overlay already holds; false where the core cannot hold one. */
    keepScreenOverlay(registry: CppRegistry, hostStill: boolean): boolean;
    hasScreenOverlayEffect(): boolean;
    setScreenOverlayEffect(material: number): void;
    endScreenOverlay(target: number): void;
    drawOverScreen(vpX: number, vpY: number, vpW: number, vpH: number, target: number): void;
    hasDrawOverScreen(): boolean;
    setStage(stage: number): void;
    setViewport(x: number, y: number, w: number, h: number): void;
    setYSortLayers(mask: number): void;
    setAsyncComputeEnabled?(enabled: boolean): void;
    supportsAsyncCompute?(): boolean;
    getAsyncComputeEnabled?(): boolean;
    setSkinCache?(enabled: number, behavior: number, maxMegabytes: number): void;
    skinCacheStat?(which: number): number;
    setDepthLayers(mask: number): void;
    setFullResolutionLayers?(mask: number): void;
    setTreeSortLayers(mask: number): void;
    setCullingMask(mask: number): void;
    setViewId(view: number): void;
    setPerspectiveClipPlanes?(nearPlane: number, farPlane: number): void;
    /** @internal Core policy for isolated camera depth captures. */
    widePerspectiveDepthRatio?: number;
    /**
     * Where the screen's frames are drawn: a framebuffer the platform owns (an immersive XR session's layer), by the
     * backend's own name for it, or 0 for the default one. False when this core cannot draw there (a swapchain backend,
     * a host that predates it), and nothing changed.
     */
    setScreenTarget?(nativeName: number): boolean;
    /** The view this frame's shadows are planned for (shared by a headset's eyes); null for each camera's own. */
    setShadowView?(viewProjection: Float32Array | null): void;
    /** Which view of its target the next cameras are, for their history (a headset's eyes share one target); 0 is the only one. */
    setTemporalView?(view: number): void;
    /** The view the next cameras' scene is collected for (every eye of a headset); null for each camera's own. */
    setCollectView?(viewProjection: Float32Array | null): void;
    /** begin() drawing the scene the previous camera collected, from this view; false when there is none to draw again. */
    beginReplay?(viewProjection: Float32Array, target: number, clearFlags: number,
          r: number, g: number, b: number, a: number,
          clearX: number, clearY: number, clearW: number, clearH: number): boolean;
    /** submitAll() for a pass beginReplay opened: the per-view steps only. */
    submitReplay?(registry: CppRegistry, vpX: number, vpY: number, vpW: number, vpH: number): void;
    lodInspect(view: number, entity: number): LodDecision | null;
    clusterInspect?(entity: number): ClusterDraw | null;
    framePending?(): boolean;
    setLodPreview(view: number, entity: number, level: number | null): void;
    setViewShading(view: number, mode: number): void;
    setViewSelection?(view: number, entities: readonly number[]): void;
    outlinesSelection?(): boolean;
    setMeshEdgeBuffers(enabled: boolean): void;
    setViewSkinWeights(view: number, entity: number, joint: number): void;
    lightStatus(entity: number): LightStatus | null;
    primarySun?(): [number, number, number] | null;
    shadowStatus(entity: number): ShadowStatus | null;
    getStats(): RenderStats;
}

/**
 * What the shadow atlas gave one caster last frame. @experimental
 *
 * `granted` below `requested` and above zero is a REDUCTION: a sun that kept two
 * cascades of four still casts, and calling that a rejection would throw away the
 * distinction the frame records it for. Zero granted is a denial.
 */
export interface ShadowStatus {
    /** Tiles asked for: a cascade set, a cube's six faces, or one. */
    requested: number;
    /** Tiles kept. 0 means this light casts no shadow at all this frame. */
    granted: number;
    /**
     * Why it did not get what it asked for. Three answers, not one: only
     * `atlas-full` is fixed by a bigger atlas, and `tile-budget` is the shader's
     * array bound, which no size changes.
     */
    refusal: (typeof ATLAS_REFUSAL)[number];
    /** Casters the frame denied outright, for a reader that wants the total. */
    deniedCasters: number;
    /** Casters that kept fewer tiles than they asked for. */
    reducedCasters: number;
}

/**
 * What the light cap did last frame. `accepted: false` comes with its reason.
 *
 * @experimental
 */
export interface LightStatus {
    accepted: boolean;
    /** Why not, when `accepted` is false; `none` otherwise. */
    refusal: (typeof LIGHT_REFUSAL)[number];
    /** The shader's array bound — what `accepted` lights can never exceed. */
    limit: number;
    /** Lights that asked this frame. */
    requested: number;
    /** How many the frame turned away, for a reader that wants the total. */
    refusedCount: number;
    /** Where the environment's sun shone this frame, when a light followed it —
     *  the aim such a light takes instead of its Transform's. */
    environmentSunAim: [number, number, number] | null;
}

/**
 * The level a view chose for an object, read back rather than recomputed so it matches the frame.
 *
 * @experimental
 */
/** How a view shades its meshes. @experimental */
/** `clusters`: clay with each cluster of a Cluster LOD mesh in a colour of its own, so the level of detail every part of
 *  a surface is drawn at can be seen; a mesh without clusters is plain clay.
 *  `directLighting` / `indirectLighting`: clay lit by the lights alone, or by everything that is not a light (ambient,
 *  sky, reflections, probes, bakes) — for asking where a shadow's fill comes from. */
export type ViewShading = 'shaded' | 'clay' | 'albedo' | 'wireframe' | 'directLighting' | 'indirectLighting' | 'clusters';

const VIEW_SHADING_CODE: Record<ViewShading, number> = {
    shaded: 0, clay: 1, albedo: 2, wireframe: 3, directLighting: 4, indirectLighting: 5, clusters: 6,
};

type LodWorld = Pick<World, 'getCppRegistry' | 'getWasmModule'>;

export interface LodDecision {
    /** The level drawn, or `null` when the object was small enough to be culled. */
    level: number | null;
    /** What the bare thresholds ask for with no memory behind them; differing from
     *  `level` is hysteresis holding the coarser (or finer) side. */
    unbiased: number | null;
    /** Stand-ins the group actually reaches — levels beyond it do not exist. */
    levels: number;
    /** Fraction of the viewport HEIGHT the object covered when it was measured. */
    screenSize: number;
    /** During a fade between levels (an LODMember group's), the level being left; null when settled. */
    fadingFrom?: number | null;
    /** How far the drawn level has come in, 0..1: 1 when settled. */
    fade?: number;
}

/** What the last frames drew of one entity's Cluster LOD mesh. */
export interface ClusterDraw {
    /** Triangles drawn: the clusters picked for the view, of every level they come from. */
    triangles: number;
    /** Clusters drawn. */
    clusters: number;
}

const NO_STATS: RenderStats = { drawCalls: 0, gpuDraws: 0, triangles: 0, sprites: 0, text: 0, skeletal: 0, meshes: 0, culled: 0 };

const bridge = new CoreApiBridge('renderer');
let module: ESEngineModule | null = null;
let viewProjectionPtr: number = 0;
/** Six floats for the decision and its fade. */
let lodInspectPtr: number = 0;
/** Five floats a light's standing with the cap or the atlas is read back
 *  through. One buffer: neither answer outlives the call that asks. */
let lightStatusPtr: number = 0;
/** AtlasRefusal, in the order ShadowAtlas.hpp declares it. */
let backend: RendererBackend | null = null;

/** Core policy for isolated depth captures. Zero means the core has no such path. */
export function getWidePerspectiveDepthRatio(): number {
    // Older cores omit the query. Keep their original SDK capture policy.
    return backend?.widePerspectiveDepthRatio ?? 2 ** 22;
}

function engine(): EngineApi | null {
    return (module as EngineApi | null) ?? nativeEngineApi();
}

/** The terrain must retire queued writes before giving their atlas slots to another page. */
export function canCancelMaterialBakes(): boolean {
    return !!engine()?.renderer_cancelMaterialBakesFor;
}

/** Whether another render frame is needed to run queued material bakes. */
export function hasQueuedMaterialBakes(): boolean {
    return engine()?.renderer_hasQueuedMaterialBakes?.() ?? false;
}

export function cancelMaterialBakesFor(target: RenderTargetHandle): void {
    engine()?.renderer_cancelMaterialBakesFor?.(target);
}

function lodEngine(world: LodWorld): EngineApi | null {
    const owner = worldEngineApi(world);
    // The ECS bridge exposes the original module. Use its guarded renderer and
    // reusable readback buffer when both handles identify the same engine.
    return owner && owner === bridge.raw ? module as EngineApi : owner;
}

/** The wasm backend: every call marshals through the module's heap, exactly as
 *  the Renderer always has. */
function wasmBackend(m: ESEngineModule): RendererBackend {
    return {
        init: (width, height) => m.renderer_init(width, height),
        resize: (width, height) => m.renderer_resize(width, height),
        beginFrame: (elapsedSec) => m.renderer_beginFrame(elapsedSec),
        setOrigin: (x, y, z) => { m.renderer_setOrigin?.(x, y, z); },
        setParallaxAnchor: (set, x, y) => { m.renderer_setParallaxAnchor?.(set, x, y); },
        updateTransforms: (registry) => {
            try {
                m.renderer_updateTransforms(registry);
            } catch (e) {
                handleWasmError(e, 'Renderer.updateTransforms');
            }
        },
        begin: (viewProjection, target, clearFlags, r, g, b, a, clearX, clearY, clearW, clearH) => {
            if (!viewProjectionPtr) return;
            try {
                m.HEAPF32.set(viewProjection, viewProjectionPtr / 4);
                m.renderer_begin(viewProjectionPtr, target, clearFlags, r, g, b, a, clearX, clearY, clearW, clearH);
            } catch (e) {
                handleWasmError(e, 'Renderer.begin');
            }
        },
        submitAll: (registry, vpX, vpY, vpW, vpH) => {
            try {
                m.renderer_submitAll(registry, vpX, vpY, vpW, vpH);
            } catch (e) {
                handleWasmError(e, 'Renderer.submitAll');
            }
        },
        flush: () => {
            try {
                m.renderer_flush();
            } catch (e) {
                handleWasmError(e, 'Renderer.flush');
            }
        },
        end: () => {
            try {
                m.renderer_end();
            } catch (e) {
                handleWasmError(e, 'Renderer.end');
            }
        },
        endFrame: () => {
            try {
                m.renderer_endFrame?.();
            } catch (e) {
                handleWasmError(e, 'Renderer.endFrame');
            }
        },
        hasScreenOverlay: () => typeof m.renderer_beginScreenOverlay === 'function',
        beginScreenOverlay: (projection, vpX, vpY, vpW, vpH) => {
            if (!viewProjectionPtr) return;
            try {
                m.HEAPF32.set(projection, viewProjectionPtr / 4);
                m.renderer_beginScreenOverlay?.(viewProjectionPtr, vpX, vpY, vpW, vpH);
            } catch (e) {
                handleWasmError(e, 'Renderer.beginScreenOverlay');
            }
        },
        submitScreenOverlay: (registry) => {
            try {
                m.renderer_submitScreenOverlay?.(registry);
            } catch (e) {
                handleWasmError(e, 'Renderer.submitScreenOverlay');
            }
        },
        keepScreenOverlay: (registry, hostStill) => {
            try {
                return m.renderer_keepScreenOverlay?.(registry, hostStill) ?? false;
            } catch (e) {
                handleWasmError(e, 'Renderer.keepScreenOverlay');
                return false;
            }
        },
        hasScreenOverlayEffect: () => typeof m.renderer_setScreenOverlayEffect === 'function',
        setScreenOverlayEffect: (material) => m.renderer_setScreenOverlayEffect?.(material >>> 0),
        endScreenOverlay: (target) => {
            try {
                m.renderer_endScreenOverlay?.(target);
            } catch (e) {
                handleWasmError(e, 'Renderer.endScreenOverlay');
            }
        },
        drawOverScreen: (vpX, vpY, vpW, vpH, target) => {
            try {
                m.renderer_drawOverScreen?.(vpX, vpY, vpW, vpH, target);
            } catch (e) {
                handleWasmError(e, 'Renderer.drawOverScreen');
            }
        },
        hasDrawOverScreen: () => typeof m.renderer_drawOverScreen === 'function',
        setStage: (stage) => m.renderer_setStage(stage),
        setViewport: (x, y, w, h) => m.renderer_setViewport(x, y, w, h),
        setYSortLayers: (mask) => m.renderer_setYSortLayers?.(mask >>> 0),
        setAsyncComputeEnabled: (enabled) => m.renderer_setAsyncComputeEnabled?.(enabled),
        supportsAsyncCompute: () => m.renderer_supportsAsyncCompute?.() ?? false,
        getAsyncComputeEnabled: () => m.renderer_getAsyncComputeEnabled?.() ?? false,
        setSkinCache: (enabled, behavior, maxMegabytes) => m.renderer_setSkinCache?.(enabled, behavior, maxMegabytes),
        skinCacheStat: (which) => m.renderer_getSkinCacheStat?.(which) ?? 0,
        setDepthLayers: (mask) => m.renderer_setDepthLayers?.(mask >>> 0),
        setFullResolutionLayers: (mask) => m.renderer_setFullResolutionLayers?.(mask >>> 0),
        setTreeSortLayers: (mask) => m.renderer_setTreeSortLayers?.(mask >>> 0),
        setCullingMask: (mask) => m.renderer_setCullingMask?.(mask >>> 0),
        setViewId: (view) => m.renderer_setViewId?.(view >>> 0),
        setPerspectiveClipPlanes: (nearPlane, farPlane) => m.renderer_setPerspectiveClipPlanes?.(nearPlane, farPlane),
        widePerspectiveDepthRatio: m.renderer_getWidePerspectiveDepthRatio?.(),
        setTemporalView: (view) => m.renderer_setTemporalView?.(view >>> 0),
        setCollectView: (viewProjection) => {
            if (!m.renderer_setCollectView) return;
            if (!viewProjection) { m.renderer_setCollectView(0); return; }
            if (!viewProjectionPtr) return;
            m.HEAPF32.set(viewProjection, viewProjectionPtr / 4);
            m.renderer_setCollectView(viewProjectionPtr);
        },
        beginReplay: (viewProjection, target, clearFlags, r, g, b, a, clearX, clearY, clearW, clearH) => {
            if (!m.renderer_beginReplay || !viewProjectionPtr) return false;
            try {
                m.HEAPF32.set(viewProjection, viewProjectionPtr / 4);
                return m.renderer_beginReplay(viewProjectionPtr, target, clearFlags, r, g, b, a, clearX, clearY, clearW, clearH) !== 0;
            } catch (e) {
                handleWasmError(e, 'Renderer.beginReplay');
                return false;
            }
        },
        submitReplay: (registry, vpX, vpY, vpW, vpH) => {
            try {
                m.renderer_submitReplay?.(registry, vpX, vpY, vpW, vpH);
            } catch (e) {
                handleWasmError(e, 'Renderer.submitReplay');
            }
        },
        setShadowView: (viewProjection) => {
            if (!m.renderer_setShadowView) return;
            if (!viewProjection) { m.renderer_setShadowView(0); return; }
            if (!viewProjectionPtr) return;
            m.HEAPF32.set(viewProjection, viewProjectionPtr / 4);
            m.renderer_setShadowView(viewProjectionPtr);
        },
        setScreenTarget: (nativeName) => (m.renderer_setScreenTarget ? m.renderer_setScreenTarget(nativeName >>> 0) !== 0 : nativeName === 0),
        lodInspect: (view, entity) => readLodDecision(m, lodInspectPtr,
            ptr => m.renderer_lodInspect?.(view >>> 0, entity >>> 0, ptr)),
        framePending: () => (m.renderer_framePending ? m.renderer_framePending() !== 0 : false),
        clusterInspect: (entity) => {
            // The LOD scratch is large enough for its two counts, and the two are never read at once.
            if (!m.renderer_clusterInspect || !lodInspectPtr) return null;
            if (!m.renderer_clusterInspect(entity >>> 0, lodInspectPtr)) return null;
            const u = m.HEAPU32.subarray(lodInspectPtr >> 2, (lodInspectPtr >> 2) + 2);
            return { triangles: u[0]!, clusters: u[1]! };
        },
        setLodPreview: (view, entity, level) =>
            m.renderer_setLodPreview?.(view >>> 0, entity >>> 0, level ?? -1),
        setViewShading: (view, mode) => m.renderer_setViewShading?.(view >>> 0, mode),
        setViewSelection: (view, entities) => {
            if (!m.renderer_setViewSelection) return;
            if (entities.length === 0) { m.renderer_setViewSelection(view >>> 0, 0, 0); return; }
            const ptr = m._malloc(entities.length * 4);
            m.HEAPU32.set(entities.map((e) => e >>> 0), ptr >> 2);
            m.renderer_setViewSelection(view >>> 0, ptr, entities.length);
            m._free(ptr);
        },
        outlinesSelection: () => typeof m.renderer_setViewSelection === 'function',
        setMeshEdgeBuffers: (enabled) => m.renderer_setMeshEdgeBuffers?.(enabled),
        setViewSkinWeights: (view, entity, joint) => m.renderer_setViewSkinWeights?.(view >>> 0, entity >>> 0, joint),
        shadowStatus: (entity) => {
            if (!m.renderer_shadowStatus || !lightStatusPtr) return null;
            if (!m.renderer_shadowStatus(entity >>> 0, lightStatusPtr)) return null;
            const f = m.HEAPF32.subarray(lightStatusPtr >> 2, (lightStatusPtr >> 2) + 5);
            return {
                requested: f[0]!, granted: f[1]!, refusal: ATLAS_REFUSAL[f[2]!] ?? 'none',
                deniedCasters: f[3]!, reducedCasters: f[4]!,
            };
        },
        lightStatus: (entity) => {
            if (!m.renderer_lightStatus || !lightStatusPtr) return null;
            if (!m.renderer_lightStatus(entity >>> 0, lightStatusPtr)) return null;
            const f = m.HEAPF32.subarray(lightStatusPtr >> 2, (lightStatusPtr >> 2) + 9);
            return {
                accepted: f[0] === 1,
                refusal: LIGHT_REFUSAL[f[1]!] ?? 'none',
                limit: f[2]!, requested: f[3]!, refusedCount: f[4]!,
                environmentSunAim: f[5] === 1 ? [f[6]!, f[7]!, f[8]!] : null,
            };
        },
        primarySun: m.renderer_primarySun ? () => {
            if (!lightStatusPtr || !m.renderer_primarySun!(lightStatusPtr)) return null;
            const i = lightStatusPtr >> 2;
            return [m.HEAPF32[i]!, m.HEAPF32[i + 1]!, m.HEAPF32[i + 2]!];
        } : undefined,
        getStats: () => ({
            drawCalls: m.renderer_getDrawCalls(),
            gpuDraws: m.renderer_getGpuDrawCalls?.() ?? 0,
            triangles: m.renderer_getTriangles(),
            sprites: m.renderer_getSprites(),
            text: m.renderer_getText(),
            skeletal: m.renderer_getSkeletal?.() ?? 0,
            meshes: m.renderer_getMeshes(),
            culled: m.renderer_getCulled(),
        }),
    };
}

/** GPU device status, mirroring the engine's `GfxDeviceStatus`. */
export const DeviceStatus = { Live: 0, Lost: 1, Recovering: 2, Dead: 3 } as const;

/** Why a device was lost, mirroring the engine's `GfxDeviceLostReason`. */
export const DeviceLostReason = {
    Unknown: 0, ContextLost: 1, OutOfMemory: 2, Reset: 3,
    Removed: 4, Destroyed: 5, Validation: 6, Internal: 7,
} as const;

/**
 * Whether the GPU device can still be drawn to.
 *
 * Reports `Live` when the core cannot answer — an older wasm build, or a native
 * backend with no heap to marshal. Treating "cannot tell" as a loss would black
 * out every host predating this call.
 */
export function getDeviceStatus(): number {
    return module?.deviceStatus?.() ?? DeviceStatus.Live;
}

/** The engine's one-line loss report (backend, GPU, driver, reason); empty while live. */
export function getDeviceLostReport(): string {
    return module?.deviceLostReport?.() ?? '';
}

/** Who the device is. */
export interface DeviceIdentity {
    backend: string;
    vendor: string;
    renderer: string;
    /** Driver / API version string, as the driver spells it. */
    version: string;
}

/**
 * The GPU this session is running on, readable WHILE it works.
 *
 * The engine captured this at init all along — a lost backend cannot be asked
 * who it was — but it could only be read off a loss report, so a healthy session
 * could not say which GPU it had. Null before a device exists.
 */
export function getDeviceIdentity(source: ESEngineModule | null = module): DeviceIdentity | null {
    const raw = source?.deviceIdentity?.() ?? '';
    if (!raw) return null;
    const [backend = '', vendor = '', renderer = '', version = ''] = raw.split('|');
    return { backend, vendor, renderer, version };
}

export interface GpuSubmission {
    passes: number;
    draws: number;
    binds: number;
    at: number;
    work: string;
    workShare: number;
}

export interface SubmissionPeaks {
    submissions: number;
    mostPasses: GpuSubmission;
    mostBinds: GpuSubmission;
}

export function getSubmissionPeaks(source: ESEngineModule | null = module): SubmissionPeaks | null {
    const raw = source?.submissionPeaks?.() ?? '';
    if (!raw) return null;
    const fields = raw.split('\t');
    const peak = (from: number): GpuSubmission => ({
        passes: Number(fields[from]), draws: Number(fields[from + 1]), binds: Number(fields[from + 2]),
        at: Number(fields[from + 3]), work: fields[from + 4] ?? '', workShare: Number(fields[from + 5]),
    });
    return { submissions: Number(fields[0]), mostPasses: peak(1), mostBinds: peak(7) };
}

/**
 * Tell the engine about a loss the host observed.
 *
 * The browser reports context loss to JS, not to wasm, so without this the core
 * keeps submitting until its own next poll notices.
 */
export function reportDeviceLost(reason: number, message: string): void {
    module?.notifyDeviceLost?.(reason, message);
}

/**
 * What the loss guard actually did — where it attached, and how many events it
 * has seen. An observation point, because every inference about this has been
 * wrong and only direct measurement has held.
 */
export function getContextLossGuardInfo(): { target: string; lostEventsSeen: number } {
    return { target: lossGuardTarget, lostEventsSeen };
}

/**
 * Ask the engine to rebuild the device and every object it issued, behind the
 * same handles.
 *
 * False means "not yet": a browser hands a WebGL context back when it is ready.
 * The device then draws while Recovering and turns Live once nothing is owed.
 */
export function recoverDevice(): boolean {
    return module?.recoverDevice?.() ?? false;
}

/**
 * Which generation of the GPU device is current; every rebuild advances it.
 * 0 where the core cannot answer.
 */
export function deviceGeneration(): number {
    return engine()?.renderer_deviceGeneration?.() ?? 0;
}

setDeviceGenerationReader(deviceGeneration);

/** Told that the device came back, with the generation it came back as. */
export type DeviceRestoredListener = (generation: number) => void;

const deviceRestoredListeners = new Set<DeviceRestoredListener>();
let seenDeviceGeneration_ = -1;

/**
 * Called after the device has been rebuilt AND refilled — everything the GPU held
 * is new storage, so content the game drew itself (a render texture) is blank
 * until it is drawn again. Returns the unsubscribe.
 */
export function onDeviceRestored(listener: DeviceRestoredListener): () => void {
    deviceRestoredListeners.add(listener);
    return () => { deviceRestoredListeners.delete(listener); };
}

/**
 * @internal The one watcher, ticked once a frame by the core plugin. Reads the
 * GENERATION, not the status: a loss that is recovered from between two frames
 * leaves the status back at Live with nothing to notice.
 */
export function pollDeviceRestored(): void {
    const generation = deviceGeneration();
    if (seenDeviceGeneration_ < 0) {
        seenDeviceGeneration_ = generation;
        return;
    }
    // Still owed content: the device is drawing placeholders, so a game redrawing
    // now would be told it is whole while half of it is not there yet.
    if (generation === seenDeviceGeneration_ || getDeviceStatus() !== DeviceStatus.Live) return;
    seenDeviceGeneration_ = generation;
    for (const listener of [...deviceRestoredListeners]) {
        try {
            listener(generation);
        } catch (err) {
            log.error('render', 'a deviceRestored listener threw', err);
        }
    }
}

/** @internal Test seam: forget the device the watcher has seen. */
export function resetDeviceRestoredWatch(): void {
    deviceRestoredListeners.clear();
    seenDeviceGeneration_ = -1;
}

/**
 * WebGPU reports loss to whoever holds the JS device object, and the page acquired it before the module existed: read back
 * off the module, one subscription covers every host. Called for every App, so it watches the device in use, and once: an
 * engine the editor keeps from Play to Play has one device for many Apps.
 */
export function watchWebGPUDeviceLoss(wasmModule: ESEngineModule): void {
    const held = wasmModule as unknown as {
        preinitializedWebGPUDevice?: WatchableGPUDevice; currentWebGPUDevice?: WatchableGPUDevice;
    };
    watchOneWebGPUDevice(wasmModule, held.currentWebGPUDevice ?? held.preinitializedWebGPUDevice);
}

interface WatchableGPUDevice { lost?: Promise<{ reason?: string; message?: string }> }

const watchedDevices = new WeakSet<WatchableGPUDevice>();

/** First wait after the host had no device to give, in milliseconds; doubled up to the ceiling. */
const DEVICE_RETRY_MS = 250;
const DEVICE_RETRY_MAX_MS = 5000;

/**
 * Reports the loss, then acquires the replacement only the page can make.
 *
 * The engine cannot create a GPUDevice, so a lost one is fatal until something
 * hands over another — and left to each host, the second device's feature
 * negotiation stops matching the first's. Re-armed on the replacement.
 */
function watchOneWebGPUDevice(wasmModule: ESEngineModule, device?: WatchableGPUDevice): void {
    if (!device || watchedDevices.has(device)) return;
    watchedDevices.add(device);
    // Which device is live NOW, since the one the page booted with may be several
    // losses ago and nothing else records the succession.
    (wasmModule as unknown as { currentWebGPUDevice?: unknown }).currentWebGPUDevice = device;
    void device.lost?.then(async (info) => {
        const destroyed = info?.reason === 'destroyed';
        // To the module and not through the bridge: between two Plays no App holds the bridge, and the engine lives on.
        wasmModule.notifyDeviceLost?.(destroyed ? DeviceLostReason.Destroyed : DeviceLostReason.Unknown,
            info?.message || 'The GPUDevice reported itself lost');
        // Our own teardown resolves this promise too, and replacing a device
        // nobody is going to draw with would resurrect a renderer being closed.
        if (destroyed && !module) return;

        const next = await replacementDevice();
        (wasmModule as unknown as { pendingWebGPUDevice?: unknown }).pendingWebGPUDevice = next;
        // Handed over, not adopted here: the recovery attempt takes it up, so
        // both backends rebuild through the same one order of operations.
        wasmModule.provideReplacementDevice?.();
        watchOneWebGPUDevice(wasmModule, next);
    });
}

/**
 * Another device, however long the host takes to have one. A GPU process that died takes its adapters with it and answers
 * "no adapter" until the next one is up, and asked only once the renderer then stayed lost for the rest of the session.
 */
async function replacementDevice(): Promise<WatchableGPUDevice> {
    for (let wait = DEVICE_RETRY_MS; ; wait = Math.min(wait * 2, DEVICE_RETRY_MAX_MS)) {
        const { device } = await acquireWebGPUDevice('webgpu');
        if (device) return device as WatchableGPUDevice;
        await new Promise((resolve) => setTimeout(resolve, wait));
    }
}

let lossGuardInstalled = false;
let lossGuardTarget: 'none' | 'canvas' | 'window' = 'none';
let lostEventsSeen = 0;

/**
 * Subscribe to context loss unconditionally, at renderer init.
 *
 * The subscription is what calls preventDefault, and without that the browser
 * abandons the context for good. That decision belongs to the renderer, not to
 * whether a diagnostics plugin happens to be installed.
 */
function installContextLossGuard(m: ESEngineModule): void {
    if (lossGuardInstalled) return;
    lossGuardInstalled = true;
    const onLost = (e?: Event): void => {
        lostEventsSeen++;
        e?.preventDefault();
        // To the module and not through the bridge: between two Plays no App holds the bridge, and an engine that never heard
        // of the loss went on drawing with the objects of a context the browser had emptied.
        m.notifyDeviceLost?.(DeviceLostReason.ContextLost, 'The host reported the rendering context was lost');
    };

    // On the CANVAS, not on window: an unattached canvas has no path to window
    // at all — not even a capture phase — and the engine's own canvas is exactly
    // that in a headless host.
    const canvas = findWebGL2Context(m.GL)?.canvas as EventTarget | undefined;
    if (canvas?.addEventListener) {
        lossGuardTarget = 'canvas';
        canvas.addEventListener('webglcontextlost', onLost as EventListener);
        return;
    }
    lossGuardTarget = 'window';
    platformOnContextLost(() => onLost());
}

/** @internal Wired by the engine plugins — not part of the public API. */
let unitsSubscription: (() => void) | null = null;

export function initRendererAPI(wasmModule: ESEngineModule): void {
    // The frame measures inverse-square lights in metres: it is told what one is, now and whenever the project says.
    unitsSubscription?.();
    unitsSubscription = onWorldUnitsPerMeter((units) => {
        (wasmModule as unknown as { renderer_setWorldUnitsPerMeter?(u: number): void }).renderer_setWorldUnitsPerMeter?.(units);
    });
    bridge.connect(wasmModule);
    module = bridge.module;
    installContextLossGuard(module);
    viewProjectionPtr = module._malloc(16 * 4);
    lodInspectPtr = module._malloc(6 * 4);
    lightStatusPtr = module._malloc(9 * 4);
    backend = wasmBackend(module);
}

/** @internal Install a non-wasm backend (the native host's). Mirrors
 *  {@link initRendererAPI} for a core that has no heap to marshal through. */
export function setRendererBackend(next: RendererBackend | null): void {
    backend = next;
}

export function shutdownRendererAPI(): void {
    if (module && viewProjectionPtr) {
        module._free(viewProjectionPtr);
        viewProjectionPtr = 0;
    }
    if (module && lodInspectPtr) {
        module._free(lodInspectPtr);
        lodInspectPtr = 0;
    }
    if (module && lightStatusPtr) {
        module._free(lightStatusPtr);
        lightStatusPtr = 0;
    }
    bridge.disconnect();
    module = null;
    backend = null;
}

export const Renderer = {
    /** Transfer the module canvas and let the browser service context creation on its event loop. */
    async prepareThreadedSurface(core: ESEngineModule, backend: 'webgl2' | 'webgpu' = 'webgl2',
        readback = false, colorSpace?: 'gamma' | 'linear'): Promise<'threaded-webgl2' | 'threaded-webgpu'> {
        if (colorSpace) core.renderer_setColorSpace?.(colorSpace === 'linear' ? 1 : 0);
        if (!core.initRendererThreaded?.(backend === 'webgpu', ENGINE_WEBGPU_FEATURES.join(','), readback) || !core.renderThread_bootStatus) {
            throw new Error('This core could not start an OffscreenCanvas render thread.');
        }
        while (core.renderThread_bootStatus() === 0) await new Promise(resolve => setTimeout(resolve, 1));
        const status = core.renderThread_bootStatus();
        if (status === 1) return 'threaded-webgl2';
        if (status === 2) return 'threaded-webgpu';
        core.shutdownRenderer();
        throw new Error('Graphics context creation on the render thread failed.');
    },
    /** Completion on the CPU that owns rendering. GPU completion is a separate timeline. */
    renderThread: {
        get enabled(): boolean { return engine()?.renderThread_enabled?.() ?? false; },
        fence(): number { return engine()?.renderThread_fence?.() ?? 0; },
        complete(fence: number): boolean { return engine()?.renderThread_complete?.(fence) ?? fence === 0; },
        flush(): void { engine()?.renderThread_flush?.(); },
    },
    init(width: number, height: number): void {
        backend?.init(width, height);
    },

    resize(width: number, height: number): void {
        backend?.resize(width, height);
    },

    beginFrame(elapsedSec = 0): void {
        backend?.beginFrame(elapsedSec);
    },

    setOrigin(x: number, y: number, z: number): void {
        backend?.setOrigin?.(x, y, z);
    },

    /**
     * Measures parallax layers from a world point instead of the camera drawing the frame — the editor's view,
     * which shows layers where the game's camera would put them. `set = false` hands it back to the camera.
     */
    setParallaxAnchor(set: boolean, x = 0, y = 0): void {
        backend?.setParallaxAnchor?.(set, x, y);
    },

    updateTransforms(registry: { _cpp: CppRegistry }): void {
        // The writes a script made this frame reach the engine's stamps before anything composes or draws from them.
        flushEngineStamps(registry._cpp);
        backend?.updateTransforms(registry._cpp);
    },

    /**
     * Begins the pass. The clear rides begin as a load-op: `clearFlags` bit 0 =
     * color, bit 1 = depth; `clearColor` is the color value; `clearRect` scopes the
     * clear to a viewport region (omitted = the whole target). No flags = load.
     */
    begin(viewProjection: Float32Array, target?: RenderTargetHandle, clearFlags = 0,
          clearColor?: { x: number; y: number; z: number; w: number },
          clearRect?: { x: number; y: number; w: number; h: number }): void {
        backend?.begin(viewProjection, target ?? 0, clearFlags,
            clearColor?.x ?? 0, clearColor?.y ?? 0, clearColor?.z ?? 0, clearColor?.w ?? 1,
            clearRect?.x ?? 0, clearRect?.y ?? 0, clearRect?.w ?? 0, clearRect?.h ?? 0);
    },

    /**
     * begin() for a camera that sees the scene the previous camera collected (for a view covering both: setCollectView):
     * the list is drawn again from this view instead of collected again. False, with nothing opened, when there is none; the
     * caller then begins as usual. A headset's second eye.
     */
    beginReplay(viewProjection: Float32Array, target?: RenderTargetHandle, clearFlags = 0,
          clearColor?: { x: number; y: number; z: number; w: number },
          clearRect?: { x: number; y: number; w: number; h: number }): boolean {
        return backend?.beginReplay?.(viewProjection, target ?? 0, clearFlags,
            clearColor?.x ?? 0, clearColor?.y ?? 0, clearColor?.z ?? 0, clearColor?.w ?? 1,
            clearRect?.x ?? 0, clearRect?.y ?? 0, clearRect?.w ?? 0, clearRect?.h ?? 0) ?? false;
    },

    /** submitAll() for a pass beginReplay opened: the steps that depend on this camera's view, and not the collect. */
    submitReplay(registry: { _cpp: CppRegistry }, vpX: number, vpY: number, vpW: number, vpH: number): void {
        backend?.submitReplay?.(registry._cpp, vpX, vpY, vpW, vpH);
    },

    /**
     * The view the next cameras' scene is culled and collected for, until null or the next frame: one covering both eyes of a
     * headset, so the first eye's collect is the second's (beginReplay).
     */
    setCollectView(viewProjection: Float32Array | null): void {
        backend?.setCollectView?.(viewProjection);
    },

    flush(): void {
        backend?.flush();
    },

    end(): void {
        backend?.end();
    },

    /** Closes the frame — after every camera, after the screen post stack, and
     *  after the overlay. See RendererBackend.endFrame. */
    endFrame(): void {
        backend?.endFrame();
    },

    /** Whether the core can draw the frame's screen overlay. */
    hasScreenOverlay(): boolean {
        return backend?.hasScreenOverlay() ?? false;
    },

    beginScreenOverlay(projection: Float32Array,
                       vpX: number, vpY: number, vpW: number, vpH: number): void {
        backend?.beginScreenOverlay(projection, vpX, vpY, vpW, vpH);
    },

    submitScreenOverlay(registry: { _cpp: CppRegistry }): void {
        backend?.submitScreenOverlay(registry._cpp);
    },

    /** @internal Asked between beginScreenOverlay and the submit: true, and the pass draws what it already holds. */
    keepScreenOverlay(registry: { _cpp: CppRegistry }, hostStill: boolean): boolean {
        return backend?.keepScreenOverlay(registry._cpp, hostStill) ?? false;
    },

    hasScreenOverlayEffect(): boolean {
        return backend?.hasScreenOverlayEffect() ?? false;
    },

    setScreenOverlayEffect(material: number): void {
        backend?.setScreenOverlayEffect(material);
    },

    endScreenOverlay(target: RenderTargetHandle = 0): void {
        backend?.endScreenOverlay(target);
    },

    /**
     * Draws what {@link Draw} collected since the screen overlay over the whole
     * frame, its UI included, in this pixel rect and through the view-projection
     * Draw began with. Nothing collected draws nothing.
     */
    drawOverScreen(vpX: number, vpY: number, vpW: number, vpH: number, target: RenderTargetHandle = 0): void {
        backend?.drawOverScreen(vpX, vpY, vpW, vpH, target);
    },

    /** Whether the core can draw over the screen; one that cannot draws those callbacks with the scene. */
    hasDrawOverScreen(): boolean {
        return backend?.hasDrawOverScreen() ?? false;
    },

    submitAll(registry: { _cpp: CppRegistry }, vpX: number, vpY: number, vpW: number, vpH: number): void {
        backend?.submitAll(registry._cpp, vpX, vpY, vpW, vpH);
    },

    setStage(stage: RenderStage): void {
        backend?.setStage(stage);
    },

    /**
     * A render target: `flags` 1 with a depth buffer, 2 filtered linearly, 8 requests blendable half-float colour when supported. Its rows are bottom-up on every backend, and the texture
     * drawn into is the one read.
     */
    createRenderTarget(width: number, height: number, flags: number = 1): RenderTargetHandle {
        // What is drawn into it lasts as long as the device does.
        readSource(DeviceSource);
        return engine()?.renderer_createTarget?.(width, height, flags) ?? 0;
    },

    releaseRenderTarget(handle: RenderTargetHandle): void {
        engine()?.renderer_releaseTarget?.(handle);
    },

    getTargetTexture(handle: RenderTargetHandle): number {
        return engine()?.renderer_getTargetTexture?.(handle) ?? 0;
    },

    getTargetDepthTexture(handle: RenderTargetHandle): number {
        return engine()?.renderer_getTargetDepthTexture?.(handle) ?? 0;
    },

    /**
     * Bakes `material` through a PostProcess shader into a rect of render target `target` before the next frame,
     * with `a` and `b` as `u_bakeA` / `u_bakeB`. Returns a {@link Renderer.bakeState} ticket, 0 if unsupported.
     * @experimental
     */
    bakeMaterial(material: number, shader: number, target: RenderTargetHandle, x: number, y: number, w: number, h: number,
                 a: readonly [number, number, number, number], b: readonly [number, number, number, number]): number {
        return engine()?.renderer_queueMaterialBake?.(material, shader, target, x, y, w, h, a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3]) ?? 0;
    },

    /**
     * Where a bake stands: 0 waiting (its program may still be compiling), 1 drawn, -1 not drawable (no such target, shader or material,
     * or no renderer that bakes). A drawn or failed ticket is forgotten once asked, or after a few thousand newer ones.
     * @experimental
     */
    bakeState(ticket: number): number {
        if (!ticket) return -1;
        return engine()?.renderer_materialBakeState?.(ticket) ?? -1;
    },

    /** Adds a dependent, additive projection of instances of the screen triangle to the just-queued bake. */
    projectMaterialBake(ticket: number, material: number, target: number, instances: number): boolean {
        return engine()?.renderer_projectMaterialBake?.(ticket, material, target, instances) ?? false;
    },

    setClearColor(r: number, g: number, b: number, a: number): void {
        engine()?.renderer_setClearColor?.(r, g, b, a);
    },

    setViewport(x: number, y: number, w: number, h: number): void {
        backend?.setViewport(x, y, w, h);
    },

    /** Layers (bits 0..31) that sort by world Y within the layer — top-down occlusion. */
    setYSortLayers(mask: number): void {
        backend?.setYSortLayers(mask);
    },

    /** Debug console controls. A value of 1 permits independent submissions on capable devices. */
    consoleVariables: {
        get 'r.rdg.asynccompute'(): 0 | 1 { return backend?.getAsyncComputeEnabled?.() ? 1 : 0; },
        set 'r.rdg.asynccompute'(value: 0 | 1) { backend?.setAsyncComputeEnabled?.(value === 1); },
    },

    /** Permit independent GPU compute submissions. Disabled by default. */
    setAsyncComputeEnabled(enabled: boolean): void {
        backend?.setAsyncComputeEnabled?.(enabled);
    },

    /** Whether the current device has an independent compute queue. */
    supportsAsyncCompute(): boolean {
        return backend?.supportsAsyncCompute?.() ?? false;
    },

    /** The project's compute skin cache (see {@link SkinCacheConfig}); absent is the defaults. */
    setSkinCache(config: SkinCacheConfig | undefined): void {
        const c = config ?? SKIN_CACHE_DEFAULTS;
        backend?.setSkinCache?.(c.enabled ? 1 : 0, c.behavior === 'exclusive' ? 1 : 0, c.maxMegabytes);
    },

    /**
     * What the skin cache holds: whether it runs on this device (it needs compute), the meshes and bytes it holds, and this frame's
     * meshes it posed, the ones its budget refused, and the draws that read a posed copy. Zeroes where the core has none.
     */
    skinCacheStats(): { active: boolean; meshes: number; bytes: number; refused: number; posed: number; draws: number } {
        const stat = (i: number): number => backend?.skinCacheStat?.(i) ?? 0;
        return { active: stat(0) > 0, meshes: stat(1), bytes: stat(2), refused: stat(3), posed: stat(4), draws: stat(5) };
    },

    /**
     * Layers (bits 0..31) resolved by depth instead of paint order: opaque draws write depth, blended ones only test.
     * The live form of the `depthLayers` app option.
     */
    setDepthLayers(mask: number): void {
        backend?.setDepthLayers(mask);
    },

    /**
     * Layers (bits 0..31) drawn at the screen's resolution after a camera's post-processing, hidden where its scene stands in front: lettering in a
     * 3D scene stays sharp under a lowered render scale and temporal or fast antialiasing. They take the scene's exposure and the output curve, and
     * no other effect. Sprites, text, shapes and meshes take part. The live form of the `fullResolutionLayers` app option.
     */
    setFullResolutionLayers(mask: number): void {
        backend?.setFullResolutionLayers?.(mask);
    },

    /**
     * Layers (bits 0..31) whose draws are painted in hierarchy order: a sprite, a label and a shape stack as their entities do in the tree
     * (a preorder walk), instead of by shader and depth. The order a scene of nodes has in an authoring tool, and the one in which a panel
     * covers the text of the panel under it.
     */
    setTreeSortLayers(mask: number): void {
        backend?.setTreeSortLayers(mask);
    },

    /**
     * Sorting layers (bits 0..31) the NEXT collect draws — `Camera.cullingMask`.
     * Set per camera before submitting it; a layer with no bit (outside 0..31) is
     * drawn by every camera.
     */
    setCullingMask(mask: number): void {
        backend?.setCullingMask(mask);
    },

    /**
     * Names the view the NEXT collect looks from — the camera entity, so a level
     * chosen by how big something looks is remembered per camera. Set per camera
     * before submitting it; 0 is the shared default view.
     */
    setViewId(view: number): void {
        backend?.setViewId(view);
    },

    /** Preserve the perspective camera's clip distances for this view's scene collection. */
    setPerspectiveClipPlanes(nearPlane: number, farPlane: number): void {
        backend?.setPerspectiveClipPlanes?.(nearPlane, farPlane);
    },

    /**
     * Plans this frame's shadows for `viewProjection` rather than for each camera's own view, until null or the next frame: the
     * view a headset's two eyes share, so the second eye reuses the atlas the first drew instead of drawing its own.
     */
    setShadowView(viewProjection: Float32Array | null): void {
        backend?.setShadowView?.(viewProjection);
    },

    /**
     * Which view of its target the next cameras are, for what they remember between frames (a temporal pass's history, the
     * previous camera, each object's motion): a headset's two eyes draw into one target and each keeps its own. 0, the default,
     * is a target's only view; set it back after.
     */
    setTemporalView(view: number): void {
        backend?.setTemporalView?.(view);
    },

    /** Draws the screen's frames into a framebuffer the platform owns (an XR layer's), or back into the default one with 0. */
    setScreenTarget(nativeName: number): boolean {
        return backend?.setScreenTarget?.(nativeName) ?? nativeName === 0;
    },

    /**
     * What @p view decided about `entity`'s LOD last time it drew it, or null when
     * that view has not measured it — off screen, or carrying no LODGroup, which
     * is not the same as measuring it at level 0. Pass the owning world when several
     * registries share a renderer. Omitting it reads the last world collected. @experimental
     */
    lodInspect(view: number, entity: number, world?: LodWorld): LodDecision | null {
        if (!world) return backend?.lodInspect(view, entity) ?? null;
        const registry = world.getCppRegistry();
        const api = lodEngine(world);
        if (!registry || !api) return null;
        const read = (ptr: number) => readLodDecision(api, ptr, out => api.renderer_lodInspectInWorld
            ? api.renderer_lodInspectInWorld(registry, view >>> 0, entity >>> 0, out)
            : api.renderer_lodInspect?.(view >>> 0, entity >>> 0, out));
        if (api === module && lodInspectPtr) return read(lodInspectPtr);
        if (!api._malloc || !api._free) return null;
        return withMalloc({ _malloc: api._malloc, _free: api._free }, 6 * 4, read);
    },

    /**
     * What the last frames drew of `entity`'s Cluster LOD mesh, picked for the scene view: its triangles and clusters.
     * Null for a mesh without clusters, and for an entity not drawn lately (off screen, hidden). @experimental
     */
    clusterInspect(entity: number): ClusterDraw | null {
        return backend?.clusterInspect?.(entity) ?? null;
    },

    /**
     * Whether the GPU is still working on the frame last drawn. Asks without waiting; false where the device cannot tell.
     * The app's loop starts no frame while it is, so one frame at most is in flight. @experimental
     */
    framePending(): boolean {
        return backend?.framePending?.() ?? false;
    },

    /**
     * Show `level` for `entity` in `view`; `null` returns to automatic. View state only.
     *
     * @experimental
     */
    setLodPreview(view: number, entity: number, level: number | null, world?: LodWorld): void {
        if (!world) {
            backend?.setLodPreview(view, entity, level);
            return;
        }
        const registry = world.getCppRegistry();
        const api = lodEngine(world);
        if (!registry || !api) return;
        if (api.renderer_setLodPreviewInWorld) {
            api.renderer_setLodPreviewInWorld(registry, view >>> 0, entity >>> 0, level ?? -1);
        } else {
            api.renderer_setLodPreview?.(view >>> 0, entity >>> 0, level ?? -1);
        }
    },

    /**
     * Shade `view`'s meshes as `mode` says instead of as authored. @experimental
     *
     * View state, like a LOD preview. Clay is one neutral lit surface, albedo the base
     * colour with no light, wireframe a dark surface with its edges; a shadow map is
     * unaffected and a host that predates the mode ignores the call.
     */
    setViewShading(view: number, mode: ViewShading): void {
        backend?.setViewShading(view, VIEW_SHADING_CODE[mode]);
    },

    /**
     * Outline `entities` in `view` as an editor selection (empty clears). Skinned meshes and devices without float
     * targets are not outlined.
     *
     * @experimental
     */
    setViewSelection(view: number, entities: readonly number[]): void {
        backend?.setViewSelection?.(view, entities);
    },

    /** Whether this host outlines a selection itself (setViewSelection); where not, an editor draws its own. @experimental */
    outlinesSelection(): boolean {
        return backend?.outlinesSelection?.() ?? false;
    },

    /**
     * Give meshes loaded from now on an edge buffer, which a wireframe view draws. @experimental
     *
     * A second index buffer per mesh, so off unless an editor asks, and asked before the
     * assets load: a mesh realized earlier has none and is drawn as a plain surface.
     */
    setMeshEdgeBuffers(enabled: boolean): void {
        backend?.setMeshEdgeBuffers(enabled);
    },

    /**
     * Colour a skinned entity in `view` by one bind-matrix joint's weights; `null` stops.
     *
     * @experimental
     */
    setViewSkinWeights(view: number, entity: number | null, joint = 0): void {
        backend?.setViewSkinWeights(view, entity ?? 0, entity === null ? -1 : joint);
    },

    /**
     * What the light cap did to `entity` last frame, or null before lights were collected.
     *
     * @experimental
     */
    lightStatus(entity: number): LightStatus | null {
        return backend?.lightStatus(entity) ?? null;
    },

    hasPrimarySun(): boolean {
        return !!backend?.primarySun;
    },

    primarySun(): [number, number, number] | null | undefined {
        return backend?.primarySun?.();
    },

    /**
     * What the shadow atlas gave `entity` last frame, or null when it asked the
     * atlas for nothing. @experimental
     */
    shadowStatus(entity: number): ShadowStatus | null {
        return backend?.shadowStatus(entity) ?? null;
    },

    setTextureParams(textureId: number, minFilter: number, magFilter: number, wrapS: number, wrapT: number): void {
        engine()?.renderer_setTextureParams?.(textureId, minFilter, magFilter, wrapS, wrapT);
    },

    measureBitmapText(fontHandle: number, text: string, fontSize: number, spacing: number): { width: number; height: number } {
        if (!module) return { width: 0, height: 0 };
        return requireResourceManager().measureBitmapText(fontHandle, text, fontSize, spacing);
    },

    getStats(): RenderStats {
        return backend?.getStats() ?? NO_STATS;
    },

    captureNextFrame(): void {
        module?.renderer_captureNextFrame();
    },

    getCapturedData(): FrameCaptureData | null {
        if (!module) return null;
        return decodeFrameCapture(module);
    },

    hasCapturedData(): boolean {
        return module?.renderer_hasCapturedData() ?? false;
    },

    replayToDrawCall(drawCallIndex: number): void {
        if (!module) return;
        replayToDrawCallImpl(module, drawCallIndex);
    },

    /** Resolves with the replay snapshot once its async readback lands (see frameCapture). */
    getSnapshotImageData(): Promise<ImageData | null> {
        if (!module) return Promise.resolve(null);
        return getSnapshotImpl(module);
    },

    snapshotMatchesCapture(): boolean {
        return module ? snapshotMatchesImpl(module) : false;
    },
};
