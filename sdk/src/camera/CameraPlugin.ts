// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    CameraPlugin.ts
 * @brief   Camera system plugin — collects cameras, computes view-projection, drives rendering
 */

import type { App, Plugin } from '../app/app';
import type { SystemDef } from '../ecs/system';
import { Schedule, defineSystem } from '../ecs/system';
import { Res, Time, type TimeData } from '../ecs/resource';
import { playModeOnly } from '../ecs/env';
import { FollowTarget } from './FollowTarget';
import { CameraBounds } from './CameraBounds';
import { CameraDeoccluder, CameraCollision } from './CameraDeoccluder';
import { PositionComposer } from './PositionComposer';
import { CameraTargetGroup, GroupFraming } from './CameraTargetGroup';
import { LookAtTarget } from './LookAtTarget';
import { CameraBrain, cameraRigUpdate } from './CameraRig';
import { applyCameraNoise } from './CameraNoise';
import { applyCameraImpulses, CameraImpulseSource } from './CameraImpulse';
import { StateDrivenCamera } from './StateDrivenCamera';
import { CameraDolly } from './CameraDolly';
import type { ESEngineModule, CppRegistry } from '../wasm';
import type { World } from '../ecs/world';
import type { Entity, Vec3 } from '../types';
import { UICameraInfo, type UICameraData } from '../ui/core/ui-camera-info';
import { CameraCommit, cameraCommitChanged, type CameraCommitData } from './CameraCommit';
import { CameraView, CameraViewAPI, PresentedCameraView, presentedCameraView } from './Camera';
import { q } from '../math/quat';
import { OrthographicViewSpans, prepareRenderView, RenderViewpoint, type Viewpoint } from './RenderViewpoint';
import { ScreenLayout, screenLayoutRect, screenProjection } from '../ui/core/screen-layout';
import { ScreenOverlay } from '../ui/core/screen-overlay';
import { Camera, ProjectionType, SceneOwner, ClearFlags, Transform } from '../ecs/component';
import { canvasRootEntities } from '../ui/core/canvas-roots';
import { uiLayoutRect, EDITOR_VIEW_ENTITY, type CanvasScale } from './uiLayoutRect';
import { EditorViewLighting, DEFAULT_EDITOR_VIEW_LIGHTING, pushEditorViewLighting } from './EditorViewLighting';
import { EditorViewShading, DEFAULT_EDITOR_VIEW_SHADING, pushEditorViewShading, pushEditorViewWeights, pushEditorViewSelection } from './EditorViewShading';
import type { ViewShading } from '../render/renderer';
import { EditorView, DEFAULT_EDITOR_VIEW, editorViewStandoff, editorViewEye, editorViewClipFar, editorViewClipNear, editorViewShownBackdrop, type EditorViewData } from './EditorView';
import { ScreenScaling, SCREEN_FIT_OFF } from './ScreenScaling';
import { RenderResolution } from './presentPlan';
import { cameraFarPlane, cameraViewportPixels, isFullFrame, orthographicFrame } from './cameraAspect';
import { CameraDirector, CameraEvent, cameraMotionNeedsFrame, createDirectorState, pickActive, resolveMainPOV, type CameraDirectorState, type CameraEventPayload } from './CameraDirector';
import { EventWriter, type EventWriterInstance } from '../ecs/event';
import { Input } from '../input/input';
import { pendingScenePreparation, pendingShaders } from '../render/shaderWarmup';
import { renderTargetSize } from '../render/renderTexture';
import { cameraClearColor } from './cameraClear';
import { EditorGrid } from './EditorGrid';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { Renderer, hasQueuedMaterialBakes } from '../render/renderer';
import type { RenderPipeline, Viewport } from '../render/renderPipeline';
import { DrawnContent } from '../render/renderDemand';
import { xrPresentation, placeEye, headingOf, sharedEyeView, type XRPresentationState } from '../xr/xrPresentation';
import { XRController, XRHead, syncXRPoses } from '../xr/xrComponents';
import { worldUnitsPerMeter } from '../ecs/worldUnits';
import { followRenderOrigin, pushRenderOrigin, renderOrigin } from '../render/renderOrigin';
import { updateVegetationWind } from '../render/vegetationWind';
import { updateModelWetness } from '../render/modelWetness';
import { updateTerrainWetness } from '../render/terrainWetness';
import { updateTerrainAreaMaps } from '../render/terrainAreaMaps';
import { runOriginFollowers } from '../render/originFollowers';
import { updateGroundBlendProjection } from '../render/groundBlendProjection';
import { updateSurfaceUp } from '../render/planetUp';
import { updateVoxelTextureProjection } from '../render/voxelTextureProjection';
import { updateModelDetailProjection } from '../render/modelDetail';
import { updateWaterTextureProjection } from '../render/waterTiling';
import { platformDevicePixelRatio } from '../platform';
import { SceneManager } from '../scene/sceneManager';
import {
    ortho, perspective, invertViewZ, invertViewOrbit, invertViewQuat, multiply,
    frustumCornersWorld, perspectiveFrustumCornersWorld, IDENTITY,
} from '../math/mat4';

// =============================================================================
// Camera Info
// =============================================================================

interface CameraInfo {
    entity: number;
    viewProjection: Float32Array;
    /** The same view-projection for the render origin (render/renderOrigin.ts): what the renderer is begun with. Equal to `viewProjection` while the origin is zero. */
    renderViewProjection: Float32Array;
    renderOrigin: Vec3;
    viewport: Viewport;
    clearFlags: number;
    priority: number;
    halfW: number;
    halfH: number;
    cameraX: number;
    cameraY: number;
    cameraZ: number;
    perspective: boolean;
    fov: number;
    forward: Vec3;
    right?: Vec3;
    orthoVerticalSpan: number;
    clipNear: number;
    clipFar: number;
    cullingMask: number;
    /** Offscreen target this camera draws into; 0 = the screen. */
    renderTarget: number;
    /** The camera snaps to the pixel grid (`Camera.pixelPerfect`): what it shows is pixel art. */
    pixelPerfect: boolean;
}

function acquireCameraInfo(pool: CameraInfo[], index: number): CameraInfo {
    if (index < pool.length) {
        return pool[index];
    }
    const info: CameraInfo = {
        entity: 0,
        viewProjection: new Float32Array(16),
        renderViewProjection: new Float32Array(16),
        renderOrigin: { x: 0, y: 0, z: 0 },
        viewport: { x: 0, y: 0, w: 0, h: 0 },
        clearFlags: 0,
        priority: 0,
        halfW: 0,
        halfH: 0,
        cameraX: 0,
        cameraY: 0,
        cameraZ: 0,
        perspective: false,
        fov: 0,
        forward: { x: 0, y: 0, z: -1 },
        orthoVerticalSpan: 0,
        clipNear: 0,
        clipFar: 0,
        cullingMask: 0xFFFFFFFF,
        renderTarget: 0,
        pixelPerfect: false,
    };
    pool.push(info);
    return info;
}

// =============================================================================
// Canvas / Ortho Helpers
// =============================================================================

/**
 * The two scene queries this plugin makes of the engine. On web they are module
 * functions over the embind registry; a native registry answers them itself (it
 * has no module to route them through — see createNativeRegistry), so ask the
 * registry first and fall through unchanged everywhere else.
 */
interface SceneQueryRegistry {
    getCanvasEntity?(): number;
    getCanvasEntities?(): number[];
    getCameraEntities?(): number[];
}

/**
 * The Canvas whose fit and background the frame uses: the first owned by a RUNNING
 * scene, else the first at all. Scene membership (SceneOwner) is an SDK component
 * the engine cannot see, so it enumerates and this chooses.
 */
function canvasEntityOf(
    module: ESEngineModule | null,
    registry: CppRegistry,
    world?: World,
    activeScenes?: Set<string>,
): number {
    const reg = registry as CppRegistry & SceneQueryRegistry;
    const all = reg.getCanvasEntities
        ? reg.getCanvasEntities.call(registry)
        : module?.registry_getCanvasEntities?.(registry);
    if (all && all.length > 0) {
        const roots = canvasRootEntities(all, entity => {
            if (!registry.hasParent(entity)) return null;
            const parent = registry.getParent(entity).entity;
            return registry.valid(parent) ? parent : null;
        });
        if (world && activeScenes) {
            for (const e of roots) {
                const owner = world.tryGet(e as Entity, SceneOwner);
                if (!owner || owner.scene === '' || activeScenes.has(owner.scene)) return e;
            }
        }
        return roots[0] ?? -1;
    }
    // An older core only answers the single-Canvas question.
    const own = reg.getCanvasEntity;
    if (own) return own.call(registry);
    return module?.registry_getCanvasEntity(registry) ?? -1;
}

function cameraEntitiesOf(module: ESEngineModule | null, registry: CppRegistry): number[] {
    const own = (registry as CppRegistry & SceneQueryRegistry).getCameraEntities;
    if (own) return own.call(registry);
    return module?.registry_getCameraEntities(registry) ?? [];
}

function findCanvasData(
    module: ESEngineModule | null,
    registry: CppRegistry,
    world?: World,
    activeScenes?: Set<string>,
) {
    const entity = canvasEntityOf(module, registry, world, activeScenes);
    if (entity < 0) return null;
    return registry.getCanvas(entity);
}

/**
 * The frame's Canvas: which entity it is, its data, and the fit a frame resolves from it. Resolved ONCE where a frame's
 * cameras are, and handed to everything that reads it - the cameras' fit, the screen and UI layout boxes, the clear
 * colour - so they cannot name different Canvases. Nothing else in a frame looks the Canvas up.
 */
export interface FrameCanvas {
    readonly entity: number;
    readonly data: ReturnType<CppRegistry['getCanvas']> | null;
    readonly fit: CanvasScale | null;
}

/** @internal Exported for the test that holds it to the running scene. */
export function resolveFrameCanvas(
    app: App,
    module: ESEngineModule | null,
    registry: CppRegistry,
    world?: World,
    activeScenes?: Set<string>,
): FrameCanvas {
    const entity = canvasEntityOf(module, registry, world, activeScenes);
    const data = entity < 0 ? null : registry.getCanvas(entity);
    return { entity, data, fit: resolveFitSource(app, data) };
}

/** The scenes running now, or undefined when no scene manager says: what scopes a frame's cameras and its Canvas. */
function runningScenes(app: App): Set<string> | undefined {
    if (!app.hasResource(SceneManager)) return undefined;
    const running = app.getResource(SceneManager).getActiveScenes();
    return running.length > 0 ? new Set(running) : undefined;
}

// =============================================================================
// Camera POV (authored view parameters, decoupled from the baked matrix)
// =============================================================================

/**
 * A camera's authored view parameters, before presentation. The director blends these; `buildCameraInfo` turns one
 * into the renderer-facing CameraInfo (canvas scaling, projection, rotation).
 */
export interface CameraPOV {
    entity: number; // source entity, or -1 for a synthetic POV (e.g. the editor view)
    isActive: boolean; // the authoritative "this is the main camera" flag (director input)
    x: number;
    y: number;
    z: number;
    rotation: number; // Z rotation, radians
    /**
     * The camera's full orientation, when it is turned off the 2D plane. Absent
     * for a rotation purely about Z — which every 2D camera is, and which the
     * scalar above already says — so turning this on cannot move a 2D scene.
     */
    tilt?: { x: number; y: number; z: number; w: number };
    /** Orbit in radians about the focus (x, y, focusZ) — an eye that stands off
     *  the -Z axis. Absent (the 2D case) keeps the rotation-about-Z view exactly
     *  as it was; `z` is then the eye's own depth rather than a standoff. */
    orbit?: { yaw: number; pitch: number; focusZ: number };
    projection: number; // ProjectionType
    orthoSize: number; // authored ortho half-height
    fov: number;
    near: number;
    far: number;
    viewport: { x: number; y: number; z: number; w: number };
    clearFlags: number;
    priority: number;
    pixelPerfect: boolean;
    /** Sorting layers this camera renders; bit i = layer i. */
    cullingMask: number;
    /** Offscreen target this camera draws into; 0 = the screen. */
    renderTarget: number;
}

/**
 * Snap a world coordinate to the camera's pixel grid (one cell = one rendered pixel,
 * in world units). Rounding the camera position to this grid is what makes pixel-perfect
 * rendering stable — static sprites land on the same texels every frame instead of
 * shimmering as the camera drifts by sub-pixel amounts. worldPerPixel <= 0 is a no-op.
 */
export function snapToPixelGrid(value: number, worldPerPixel: number): number {
    return worldPerPixel > 0 ? Math.round(value / worldPerPixel) * worldPerPixel : value;
}

/**
 * The Camera fields a POV is read from. Named as a shape rather than as one
 * registry's return type, because the editor reads the same fields off its own
 * projected World.
 *
 * @beta
 */
export interface CameraFields {
    isActive: boolean;
    projectionType: number;
    orthoSize: number;
    fov: number;
    nearPlane: number;
    farPlane: number;
    viewport: { x: number; y: number; z: number; w: number };
    clearFlags: number;
    priority: number;
    pixelPerfect: boolean;
    /** Absent on a core built before the field; that camera drew every layer. */
    cullingMask?: number;
    /** Absent on a core built before the field; that camera drew to the screen. */
    renderTarget?: number;
}

/**
 * The placement a POV is read from — see {@link CameraFields}. WORLD, because a
 * camera's view is its own transform inverted, and a camera parented to anything
 * (a rig, the player) sits where the hierarchy puts it.
 *
 * @beta
 */
export interface CameraTransformFields {
    worldPosition: { x: number; y: number; z: number };
    worldRotation: { x: number; y: number; z: number; w: number };
}

function readCameraPOV(
    entity: number,
    camera: CameraFields,
    transform: CameraTransformFields,
    position = transform.worldPosition,
): CameraPOV {
    const q = transform.worldRotation;
    return {
        entity,
        isActive: camera.isActive,
        x: position.x,
        y: position.y,
        z: position.z,
        rotation: 2 * Math.atan2(q.z, q.w), // quaternion → Z angle (2D convention)
        // Kept only when the Z angle cannot express it: a camera not looking straight down -Z.
        tilt: (q.x !== 0 || q.y !== 0) ? { x: q.x, y: q.y, z: q.z, w: q.w } : undefined,
        projection: camera.projectionType,
        orthoSize: camera.orthoSize,
        fov: camera.fov,
        near: camera.nearPlane,
        far: camera.farPlane,
        viewport: { x: camera.viewport.x, y: camera.viewport.y, z: camera.viewport.z, w: camera.viewport.w },
        clearFlags: camera.clearFlags,
        priority: camera.priority,
        pixelPerfect: camera.pixelPerfect,
        // An older core answers undefined and drew every layer.
        cullingMask: camera.cullingMask ?? 0xFFFFFFFF,
        renderTarget: camera.renderTarget ?? 0,
    };
}

/**
 * Apply design-resolution ortho scaling only to full-screen scene cameras.
 * Sub-viewport and texture cameras keep their authored zoom; null `canvas`
 * preserves raw orthoSize for editor views. Rotation uses invertViewZ.
 */
export function buildCameraInfo(
    pov: CameraPOV,
    width: number,
    height: number,
    canvas: CanvasScale | null,
    pool: CameraInfo[],
    index: number,
    policy: RenderResolution = RenderResolution.Surface,
): CameraInfo {
    // Projection and pixel snapping use the render pass's surface, or a portrait target stretches the view.
    const viewport = cameraViewportPixels(pov, { width, height });
    const aspect = Math.max(1, viewport.w) / Math.max(1, viewport.h);
    let projection: Float32Array;
    let halfW = 0;
    let halfH = 0;
    let clipFar = cameraFarPlane(pov.far);
    let clipNear = -clipFar;
    // Pixel-perfect is orthographic only. The snapped eye also drives cameraX/Y.
    let camX = pov.x;
    let camY = pov.y;

    if (pov.projection === ProjectionType.Orthographic) {
        const frame = orthographicFrame(pov, viewport, canvas, policy);
        const { gridW, gridH } = frame;
        halfW = frame.halfW;
        halfH = frame.halfH;
        projection = ortho(-halfW, halfW, -halfH, halfH, clipNear, clipFar);
        if (pov.pixelPerfect) {
            // Snap the view's edges, not its centre: an odd pixel count would put texels half a pixel off.
            camX = snapToPixelGrid(pov.x - halfW, (2 * halfW) / gridW) + halfW;
            camY = snapToPixelGrid(pov.y - halfH, (2 * halfH) / gridH) + halfH;
        }
    } else {
        // A zero near plane collapses all perspective depth, so invalid bounds take the component defaults.
        clipNear = Number.isFinite(pov.near) && pov.near > 0
            ? pov.near : Math.min(Camera._default.nearPlane, clipFar / 2);
        if (clipFar <= clipNear) clipFar = Math.max(Camera._default.farPlane, clipNear * 2);
        projection = perspective(pov.fov * Math.PI / 180, aspect, clipNear, clipFar);
    }

    // Orbit (editor navigation), tilt (a scene camera on 3D content), or the 2D rotation about Z.
    const view = pov.orbit
        ? invertViewOrbit(camX, camY, pov.orbit.focusZ, pov.orbit.yaw, pov.orbit.pitch, pov.z)
        : pov.tilt
            ? invertViewQuat(camX, camY, pov.z, pov.tilt.x, pov.tilt.y, pov.tilt.z, pov.tilt.w)
            : invertViewZ(camX, camY, pov.z, Math.cos(pov.rotation), Math.sin(pov.rotation));
    const cam = acquireCameraInfo(pool, index);
    cam.entity = pov.entity;
    cam.viewProjection.set(multiply(projection, view));
    const origin = renderOrigin();
    cam.renderOrigin.x = origin.x;
    cam.renderOrigin.y = origin.y;
    cam.renderOrigin.z = origin.z;
    if (origin.x === 0 && origin.y === 0 && origin.z === 0) {
        cam.renderViewProjection.set(cam.viewProjection);
    } else {
        // The same view with the eye at the origin.
        const near = pov.orbit
            ? invertViewOrbit(camX - origin.x, camY - origin.y, pov.orbit.focusZ - origin.z, pov.orbit.yaw, pov.orbit.pitch, pov.z)
            : pov.tilt
                ? invertViewQuat(camX - origin.x, camY - origin.y, pov.z - origin.z, pov.tilt.x, pov.tilt.y, pov.tilt.z, pov.tilt.w)
                : invertViewZ(camX - origin.x, camY - origin.y, pov.z - origin.z, Math.cos(pov.rotation), Math.sin(pov.rotation));
        cam.renderViewProjection.set(multiply(projection, near));
    }
    cam.viewport = viewport;
    cam.clearFlags = pov.clearFlags;
    cam.priority = pov.priority;
    cam.halfW = halfW;
    cam.halfH = halfH;
    cam.cameraX = camX;
    cam.cameraY = camY;
    cam.cameraZ = pov.z;
    cam.perspective = pov.projection === ProjectionType.Perspective;
    cam.fov = pov.fov;
    cam.forward = { x: -view[2], y: -view[6], z: -view[10] };
    cam.right = cam.perspective ? { x: view[0], y: view[4], z: view[8] } : undefined;
    cam.orthoVerticalSpan = Math.abs(view[4]) * halfW + Math.abs(view[5]) * halfH;
    cam.clipNear = clipNear;
    cam.clipFar = clipFar;
    cam.cullingMask = pov.cullingMask;
    cam.renderTarget = pov.renderTarget;
    cam.pixelPerfect = pov.pixelPerfect && pov.projection === ProjectionType.Orthographic;
    return cam;
}

const _frustumPool: CameraInfo[] = [];

/**
 * The eight world-space corners of what a camera sees, near face then far (order of {@link frustumCornersWorld}),
 * for a `width` x `height` frame.
 *
 * @beta
 */
export function cameraFrustumCorners(
    camera: CameraFields,
    transform: CameraTransformFields,
    width: number,
    height: number,
    canvas: CanvasScale | null,
    result?: Float32Array,
): Float32Array {
    const pov = readCameraPOV(0, camera, transform);
    const info = buildCameraInfo(pov, width, height, canvas, _frustumPool, 0);
    if (info.perspective) {
        const eye = { x: info.cameraX, y: info.cameraY, z: info.cameraZ };
        return perspectiveFrustumCornersWorld(info.viewProjection, eye, info.clipNear, info.clipFar, result);
    }
    return frustumCornersWorld(info.viewProjection, result);
}

// =============================================================================
// Camera Collection
// =============================================================================

/** Authored POVs of the scene's cameras (scene-filtered), no matrices built yet. */
function collectCameraPOVs(
    module: ESEngineModule | null,
    registry: CppRegistry,
    width: number,
    height: number,
    world?: World,
    activeScenes?: Set<string>,
): CameraPOV[] {
    if (width === 0 || height === 0) return [];
    const cameraEntities = cameraEntitiesOf(module, registry);
    if (cameraEntities.length === 0) return [];

    const filtered = activeScenes && world
        ? cameraEntities.filter((e: number) => {
            const owner = world.tryGet(e as Entity, SceneOwner);
            if (!owner || owner.scene === '') return true;
            return activeScenes.has(owner.scene);
        })
        : cameraEntities;

    const out: CameraPOV[] = [];
    for (const e of filtered) {
        // Read through the world: the registry getters allocate an object per field, twice a frame per camera.
        if (world) {
            const entity = e as Entity;
            const transform = world.get(entity, Transform);
            out.push(readCameraPOV(e, world.get(entity, Camera), transform, renderWorldPosition(world, entity, transform)));
        } else {
            out.push(readCameraPOV(e, registry.getCamera(e), registry.getTransform(e)));
        }
    }
    return out;
}

/** An explicit preview can inspect a camera that is not active in gameplay. */
function previewCameraPOV(world: World, entity: Entity): CameraPOV | null {
    if (!world.isEntityActive(entity)) return null;
    const camera = world.tryGet(entity, Camera);
    const transform = world.tryGet(entity, Transform);
    return camera && transform ? readCameraPOV(entity, camera, transform, renderWorldPosition(world, entity, transform)) : null;
}

export function collectCameras(
    module: ESEngineModule | null,
    registry: CppRegistry,
    width: number,
    height: number,
    world?: World,
    activeScenes?: Set<string>,
    pool: CameraInfo[] = [],
): CameraInfo[] {
    const povs = collectCameraPOVs(module, registry, width, height, world, activeScenes);
    if (povs.length === 0) return [];
    const canvas = findCanvasData(module, registry, world, activeScenes);
    const cameras = povs.map((pov, i) => buildCameraInfo(pov, width, height, canvas, pool, i));
    cameras.sort((a, b) => a.priority - b.priority);
    return cameras;
}

// =============================================================================
// Editor View (dedicated editor camera — overrides scene cameras when active)
// =============================================================================

/**
 * CameraInfo for the editor view: the same view-projection path as scene cameras, with a full-frame viewport and
 * raw orthoSize.
 */
export function editorCameraInfo(
    view: EditorViewData,
    width: number,
    height: number,
    pool: CameraInfo[],
): CameraInfo {
    // A synthetic full-frame POV; a null canvas keeps the raw orthoSize (UI gets its box from uiLayoutRect).
    const pov: CameraPOV = {
        entity: EDITOR_VIEW_ENTITY,
        isActive: true,
        x: view.x,
        y: view.y,
        // The eye's distance, which perspective projects from and an orbit turns at.
        z: editorViewStandoff(view),
        rotation: 0,
        // Always an orbit: at yaw = pitch = 0 it is the head-on 2D view.
        orbit: {
            yaw: (view.yaw ?? 0) * Math.PI / 180,
            pitch: (view.pitch ?? 0) * Math.PI / 180,
            focusZ: view.z ?? 0,
        },
        projection: view.perspective ? ProjectionType.Perspective : ProjectionType.Orthographic,
        orthoSize: view.orthoSize,
        fov: view.fov,
        near: editorViewClipNear(view),
        far: editorViewClipFar(view),
        viewport: { x: 0, y: 0, z: 1, w: 1 },
        clearFlags: ClearFlags.ColorAndDepth,
        priority: 0,
        pixelPerfect: false, // editor navigation pans/zooms freely — no pixel snapping
        // The editor's eye shows every layer.
        cullingMask: 0xFFFFFFFF,
        renderTarget: 0,
    };
    return buildCameraInfo(pov, width, height, null, pool, 0);
}

/**
 * The cameras to render and sync this frame, one answer for drawing and screen/world queries: the editor view if
 * active, else the director's main view followed by any sub-viewport cameras. `advance` ticks the director's blend.
 */
/**
 * The design-resolution fit: project ScreenScaling when `scaleMode >= 0`, else the scene's UI Canvas, else null.
 * Camera and UI layout both resolve it here.
 */
function resolveFitSource(app: App, canvas: CanvasScale | null): CanvasScale | null {
    if (app.hasResource(ScreenScaling)) {
        const s = app.getResource(ScreenScaling);
        if (s.scaleMode > SCREEN_FIT_OFF) {
            return {
                designResolution: { x: s.designWidth, y: s.designHeight },
                scaleMode: s.scaleMode,
                matchWidthOrHeight: s.matchWidthOrHeight,
            };
        }
    }
    return canvas;
}

/**
 * The registry lists active render passes. A game or a timeline can still
 * explicitly select a standby camera for the main view. Look up only those
 * requested cameras through the World, leaving inactive overlays and render
 * targets out of the frame.
 */
function includeDirectedCameras(
    candidates: CameraPOV[], director: CameraDirectorState, world: World, activeScenes?: Set<string>,
): void {
    const needsColor = candidates.some(camera => (camera.clearFlags & ClearFlags.Color) !== 0);
    const include = (entity: number): boolean => {
        if (entity < 0) return false;
        if (candidates.some(camera => camera.entity === entity)) return true;
        const id = entity as Entity;
        const camera = previewCameraPOV(world, id);
        if (!camera || camera.renderTarget !== 0 || !isFullFrame(camera.viewport)
            || (needsColor && (camera.clearFlags & ClearFlags.Color) === 0)) return false;
        const owner = activeScenes ? world.tryGet(id, SceneOwner) : undefined;
        if (owner?.scene && !activeScenes?.has(owner.scene)) return false;
        candidates.push(camera);
        return true;
    };
    include(director.hasPending ? director.pendingTarget : director.target);
    const shot = director.timelineShot;
    if (shot && include(shot.to) && shot.from !== null) include(shot.from);
}

/** The project's render policy, or Surface when nothing set one. */
function presentPolicy(app: App): RenderResolution {
    return (app.hasResource(ScreenScaling) ? app.getResource(ScreenScaling).renderPolicy : undefined) ?? RenderResolution.Surface;
}

function resolveCameras(
    app: App,
    module: ESEngineModule | null,
    cppRegistry: CppRegistry,
    width: number,
    height: number,
    world: World | undefined,
    activeScenes: Set<string> | undefined,
    frameCanvas: FrameCanvas,
    pool: CameraInfo[],
    now: number,
    mode: 'peek' | 'tick' | 'redraw',
): CameraInfo[] {
    const advance = mode === 'tick';
    const followsOrigin = mode !== 'peek';
    if (app.hasResource(EditorView)) {
        const view = app.getResource(EditorView);
        if (view.active && width > 0 && height > 0) {
            if (followsOrigin) { const eye = editorViewEye(view); followRenderOrigin(eye.x, eye.y, eye.z); }
            return [editorCameraInfo(view, width, height, pool)];
        }
    }

    const povs = collectCameraPOVs(module, cppRegistry, width, height, world, activeScenes);
    // Handheld drift applies to the view, not the Transform, before the director picks and blends. Play mode only.
    if (world && playModeOnly()) {
        applyCameraNoise(world, povs, now);
        // Impulses shake each listening camera by its distance, on the drawn view, before the blend.
        applyCameraImpulses(world, povs, now);
    }
    const canvas = frameCanvas.fit;
    // Texture cameras do not compete for the screen and render first: the main view usually samples them.
    const offscreen = povs.filter((p) => p.renderTarget !== 0).sort((a, b) => a.priority - b.priority);
    const onScreen = povs.filter((p) => p.renderTarget === 0);
    const { fullFrame, overlays } = splitOnScreenCameras(onScreen);
    const director = app.hasResource(CameraDirector) ? app.getResource(CameraDirector) : null;
    if (world && director) includeDirectedCameras(fullFrame, director, world, activeScenes);
    // Resolve the presented view before anchoring the frame.
    let mainViews = fullFrame;
    if (director) {
        const main = resolveMainPOV(director, fullFrame, now, advance);
        mainViews = main ? [main] : [];
    } else {
        fullFrame.sort((a, b) => a.priority - b.priority);
    }
    if (followsOrigin) {
        const eye = mainViews[0] ?? overlays[0];
        if (eye) followRenderOrigin(eye.x, eye.y, eye.z);
    }
    // The present policy sizes a camera's target, so projection and drawing share one pixel grid.
    const policy = presentPolicy(app);
    const out: CameraInfo[] = [];
    for (const p of offscreen) out.push(buildCameraInfo(p, width, height, canvas, pool, out.length, policy));
    for (const p of mainViews) out.push(buildCameraInfo(p, width, height, canvas, pool, out.length, policy));
    // Sub-viewport cameras (minimaps, picture-in-picture) render on top.
    for (const p of overlays) {
        out.push(buildCameraInfo(p, width, height, canvas, pool, out.length, policy));
    }
    return out;
}

/**
 * Where the editor view measures parallax from, or null to use the drawing camera (play mode). With the preview
 * on, the scene camera the game would open on; otherwise the world origin.
 */
export function editorParallaxAnchor(
    app: App,
    module: ESEngineModule | null,
    cppRegistry: CppRegistry,
    width: number,
    height: number,
    world: World | undefined,
    activeScenes: Set<string> | undefined,
): { x: number; y: number } | null {
    if (!app.hasResource(EditorView)) return null;
    const view = app.getResource(EditorView);
    if (!view.active) return null;
    if (!view.parallaxPreview) return { x: 0, y: 0 };
    const onScreen = collectCameraPOVs(module, cppRegistry, width, height, world, activeScenes)
        .filter((p) => p.renderTarget === 0);
    const { fullFrame } = splitOnScreenCameras(onScreen);
    if (fullFrame.length === 0) return { x: 0, y: 0 };
    const main = pickActive(fullFrame);
    return { x: main.x, y: main.y };
}

// =============================================================================
// UICameraInfo Sync
// =============================================================================

/**
 * The aspect the design box is fitted to, when it is NOT the surface's — the
 * editor's design view lays UI out for the DEVICE it simulates, not the panel
 * showing it. Zero is every shipped frame. Mirrors uiLayoutRect's editor branch
 * from the same inputs, so the design frame and the layout cannot disagree.
 */
function simulatedScreenAspect(app: App, fit: CanvasScale | null): number {
    if (!fit || !app.hasResource(EditorView)) return 0;
    const view = app.getResource(EditorView);
    if (!view.active) return 0;
    return view.uiPreviewAspect > 0
        ? view.uiPreviewAspect
        : fit.designResolution.x / fit.designResolution.y;
}

/**
 * The screen domain, published from the fit and the surface and from NOTHING
 * else — `screenLayoutRect` has no parameter a camera could reach. Unconditional,
 * including with no camera at all: a HUD is not something a camera grants.
 */
function publishScreenLayout(app: App, fit: CanvasScale | null, width: number, height: number): void {
    if (!app.hasResource(ScreenLayout)) return;
    const aspect = simulatedScreenAspect(app, fit);
    Object.assign(
        app.getResource(ScreenLayout),
        aspect > 0
            ? screenLayoutRect(fit, height * aspect, height)
            : screenLayoutRect(fit, width, height),
    );
}

/**
 * Publish the camera this frame was drawn from, as a copy.
 *
 * After the submit, never from the early peek: the value names a picture, and a
 * peek draws nothing. Copied because UICameraInfo's array is rewritten in place,
 * so a view onto it would change under a reader mid-gizmo.
 */
function commitCamera(
    app: App, cam: CameraInfo | null, uiCam: UICameraData, anchor: CameraCommitData['parallaxAnchor'],
): void {
    const commit = app.getResource(CameraCommit);
    if (!cam) {
        if (commit.valid) {
            commit.valid = false;
            cameraCommitChanged(commit);
        }
        return;
    }
    const rebasedMoved = copyRebasedProjection(commit, cam);
    const parallaxMoved = commit.parallaxAnchor?.x !== anchor?.x || commit.parallaxAnchor?.y !== anchor?.y;
    const cullingMask = cam.cullingMask >>> 0;
    const moved = !commit.valid || rebasedMoved || parallaxMoved
        || commit.cullingMask !== cullingMask
        || commit.vpX !== uiCam.vpX || commit.vpY !== uiCam.vpY
        || commit.vpW !== uiCam.vpW || commit.vpH !== uiCam.vpH
        || !sameMatrix(commit.viewProjection, cam.viewProjection);
    commit.viewProjection.set(cam.viewProjection);
    commit.cullingMask = cullingMask;
    if (parallaxMoved) commit.parallaxAnchor = anchor;
    commit.vpX = uiCam.vpX;
    commit.vpY = uiCam.vpY;
    commit.vpW = uiCam.vpW;
    commit.vpH = uiCam.vpH;
    commit.revision = uiCam.revision;
    commit.valid = true;
    if (moved) cameraCommitChanged(commit);
}

/** Exact: the question is whether the projection moved, not whether two cameras
 *  are close enough to look alike. */
function sameMatrix(a: Float32Array, b: Float32Array): boolean {
    for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
    return true;
}

/** Compare the resolved render passes, including overlays and render textures. */
function sameCameraViews(previous: readonly CameraInfo[], next: readonly CameraInfo[]): boolean {
    return previous.length === next.length && next.every((cam, index) => {
        const old = previous[index]!;
        const { viewport, renderOrigin: origin } = cam;
        return old.entity === cam.entity && old.renderTarget === cam.renderTarget && old.priority === cam.priority
            && old.clearFlags === cam.clearFlags && old.cullingMask === cam.cullingMask && old.pixelPerfect === cam.pixelPerfect
            && old.perspective === cam.perspective && old.clipNear === cam.clipNear && old.clipFar === cam.clipFar
            && old.cameraX === cam.cameraX && old.cameraY === cam.cameraY && old.cameraZ === cam.cameraZ
            && old.halfW === cam.halfW && old.halfH === cam.halfH
            && old.viewport.x === viewport.x && old.viewport.y === viewport.y
            && old.viewport.w === viewport.w && old.viewport.h === viewport.h
            && old.renderOrigin.x === origin.x && old.renderOrigin.y === origin.y && old.renderOrigin.z === origin.z
            && sameMatrix(old.renderViewProjection, cam.renderViewProjection);
    });
}

function parallaxCenterFor(anchor: CameraCommitData['parallaxAnchor'], origin: CameraInfo['renderOrigin']) {
    return anchor && { x: anchor.x - origin.x, y: anchor.y - origin.y };
}

/** Publish the relative matrix with the exact origin it was built against. */
function copyRebasedProjection(target: Pick<CameraCommitData, 'rebasedProjection'>, cam: CameraInfo): boolean {
    const { x, y, z } = cam.renderOrigin;
    const previous = target.rebasedProjection;
    if (x === 0 && y === 0 && z === 0) {
        target.rebasedProjection = undefined;
        return previous !== undefined;
    }
    const next = previous ?? { origin: { x, y, z }, viewProjection: new Float32Array(16) };
    const moved = !previous || next.origin.x !== x || next.origin.y !== y || next.origin.z !== z
        || !sameMatrix(next.viewProjection, cam.renderViewProjection);
    if (moved) {
        next.origin.x = x;
        next.origin.y = y;
        next.origin.z = z;
        next.viewProjection.set(cam.renderViewProjection);
        target.rebasedProjection = next;
    }
    return moved;
}

// Texture passes run first, but only a screen camera can describe where a
// pointer lands or what the composited screen was drawn through.
function primaryScreenCamera(cameras: CameraInfo[]): CameraInfo | null {
    return cameras.find(cam => cam.renderTarget === 0 && hasViewportPixels(cam)) ?? null;
}

function hasViewportPixels(cam: CameraInfo): boolean {
    return cam.viewport.w > 0 && cam.viewport.h > 0;
}

// A screen effect may run as the last camera pass only if that camera owns
// every output pixel, with no letterbox or second camera to composite.
function fullScreenCamera(cameras: CameraInfo[], width: number, height: number, policy?: RenderResolution): Entity | undefined {
    if (cameras.length !== 1 || (policy ?? RenderResolution.Surface) !== RenderResolution.Surface) return;
    const cam = cameras[0];
    const { x, y, w, h } = cam.viewport;
    if (cam.renderTarget === 0 && cam.clearFlags === ClearFlags.ColorAndDepth && x === 0 && y === 0 && w === width && h === height) {
        return cam.entity as Entity;
    }
    return undefined;
}

function screenCamerasClearDepth(cameras: CameraInfo[]): boolean {
    return cameras.every(cam => cam.renderTarget !== 0 || !hasViewportPixels(cam)
        || (cam.clearFlags & ClearFlags.Depth) !== 0);
}

// A depth-only camera can lay colour over a previous view. Independent views
// and offscreen cameras do not need a shared screen composition surface.
function screenCamerasShareColor(cameras: CameraInfo[]): boolean {
    for (const [index, cam] of cameras.entries()) {
        if (cam.renderTarget !== 0 || !hasViewportPixels(cam) || (cam.clearFlags & ClearFlags.Color) !== 0) continue;
        const view = cam.viewport;
        for (let earlier = 0; earlier < index; ++earlier) {
            const base = cameras[earlier];
            if (base.renderTarget !== 0 || !hasViewportPixels(base)) continue;
            const rect = base.viewport;
            if (rect.x < view.x + view.w && view.x < rect.x + rect.w
                && rect.y < view.y + view.h && view.y < rect.y + rect.h) return true;
        }
    }
    return false;
}

function cameraPassTarget(cam: CameraInfo, screenTarget = 0): number | null {
    if (!hasViewportPixels(cam)) return null;
    if (cam.renderTarget === 0) return screenTarget;
    return renderTargetSize(cam.renderTarget) ? cam.renderTarget : null;
}

// Picking and layout use top-left pixels. The renderer uses bottom-left
// framebuffer coordinates on both backends. XR supplies its own device rect.
function framebufferViewport(cam: CameraInfo, screenHeight: number): Viewport {
    const vp = cam.viewport;
    const height = cam.renderTarget ? renderTargetSize(cam.renderTarget)?.height ?? screenHeight : screenHeight;
    const y = height - vp.y - vp.h;
    return y === vp.y ? vp : { ...vp, y };
}

function cameraViewpoint(camera: CameraInfo): Viewpoint {
    return {
        camera: camera.entity >= 0 ? camera.entity as Entity : undefined,
        position: { x: camera.cameraX, y: camera.cameraY, z: camera.cameraZ },
        forward: camera.forward,
        perspective: camera.perspective,
        ...(camera.perspective ? {
            right: camera.right, fov: camera.fov, aspect: Math.max(1, camera.viewport.w) / Math.max(1, camera.viewport.h), far: camera.clipFar,
        } : { orthoHalfHeight: camera.halfH, orthoHalfDepth: camera.clipFar }),
    };
}

function syncUICameraInfo(app: App, frameCanvas: FrameCanvas, width: number, height: number, cameras: CameraInfo[]): void {
    publishScreenLayout(app, frameCanvas.fit, width, height);
    let spans: Map<number, number> | null = null;
    for (const camera of cameras) {
        if (camera.perspective || !hasViewportPixels(camera)) continue;
        (spans ??= new Map()).set(camera.entity, camera.orthoVerticalSpan);
    }
    app.insertResource(OrthographicViewSpans, spans);
    const uiCam = app.getResource(UICameraInfo);
    uiCam.screenW = width;
    uiCam.screenH = height;
    const cam = primaryScreenCamera(cameras);
    const eye = cam ?? cameras.find(camera => cameraPassTarget(camera) !== null);
    app.insertResource(RenderViewpoint, eye ? {
        ...cameraViewpoint(eye),
        onScreen: cam !== null,
        otherViews: cameras.length > 1 ? cameras.filter(other => other !== eye && cameraPassTarget(other) !== null).map(cameraViewpoint) : undefined,
    } : null);
    if (cam) {
        uiCam.viewProjection.set(cam.viewProjection);
        copyRebasedProjection(uiCam, cam);
        // Publish the revision together with the matrix it names.
        uiCam.revision++;
        const box = cam.viewport;
        // screenToWorld maps through the rect the picture lands in, which letterboxing makes differ from the camera's.
        const policy = app.hasResource(ScreenScaling)
            ? app.getResource(ScreenScaling).renderPolicy
            : undefined;
        const shown = app.pipeline?.cameraPresentPlan(box, 2 * cam.halfH, policy);
        uiCam.vpX = box.x + (shown?.x ?? 0);
        uiCam.vpY = box.y + (shown?.y ?? 0);
        uiCam.vpW = shown?.width ?? box.w;
        uiCam.vpH = shown?.height ?? box.h;
        // The UI layout box. The editor view keeps a fixed design box so zooming does not reflow UI (see uiLayoutRect).
        const previewAspect = app.hasResource(EditorView) ? app.getResource(EditorView).uiPreviewAspect : 0;
        const rect = uiLayoutRect(cam, frameCanvas.fit, width, height, previewAspect);
        uiCam.worldLeft = rect.left;
        uiCam.worldRight = rect.right;
        uiCam.worldBottom = rect.bottom;
        uiCam.worldTop = rect.top;
        uiCam.valid = true;
    } else {
        uiCam.valid = false;
        uiCam.revision++;
    }
    publishScreenOverlay(app, width, height, uiCam, cameras);
}

/**
 * How the screen domain reaches the framebuffer this frame: {@link
 * screenProjection} over the whole surface, which is every shipped frame.
 *
 * The editor's design VIEW is the one exception: there the screen box is shown
 * inside the scene so it can be zoomed while it is authored.
 */
function publishScreenOverlay(
    app: App,
    width: number,
    height: number,
    uiCam: UICameraData,
    cameras: CameraInfo[],
): void {
    if (!app.hasResource(ScreenOverlay)) return;
    const overlay = app.getResource(ScreenOverlay);
    overlay.surfaceW = width;
    overlay.surfaceH = height;
    // A layer any camera shows is shown this frame.
    let mask = 0;
    let hasScreenCamera = false;
    for (const cam of cameras) {
        if (cam.renderTarget !== 0) continue;
        hasScreenCamera = true;
        mask |= cam.cullingMask ?? 0xFFFFFFFF;
    }
    overlay.layerMask = (hasScreenCamera ? mask : 0xFFFFFFFF) >>> 0;
    const primary = primaryScreenCamera(cameras);

    if (primary?.entity === EDITOR_VIEW_ENTITY && app.hasResource(EditorView) && app.getResource(EditorView).screenUi === false) {
        // A still from the editor's eye leaves out the screen UI (EditorView.screenUi).
        overlay.active = false;
        return;
    }
    if (uiCam.valid && primary?.entity === EDITOR_VIEW_ENTITY) {
        overlay.projection.set(uiCam.viewProjection);
        overlay.vpX = uiCam.vpX;
        overlay.vpY = uiCam.vpY;
        overlay.vpW = uiCam.vpW;
        overlay.vpH = uiCam.vpH;
        overlay.active = true;
        return;
    }

    const screen = app.hasResource(ScreenLayout) ? app.getResource(ScreenLayout) : null;
    if (!screen?.valid) {
        overlay.active = false;
        return;
    }
    screenProjection(screen, overlay.projection, overlay.perspective);
    overlay.vpX = 0;
    overlay.vpY = 0;
    overlay.vpW = width;
    overlay.vpH = height;
    overlay.active = true;
}

type ClearColor = { x: number; y: number; z: number; w: number };

/** The colour a camera of this frame clears to; the editor's own eye has a backdrop in place of an empty canvas's black. */
function frameClearColor(app: App, camera: Entity, canvas: ClearColor | undefined): ClearColor | undefined {
    if ((camera as number) === EDITOR_VIEW_ENTITY && app.hasResource(EditorView)) {
        const shown = editorViewShownBackdrop(app.getResource(EditorView), canvas);
        // The grid's pass draws the horizon over this clear, and only over this clear.
        if (app.hasResource(EditorGrid)) app.getResource(EditorGrid).horizon = shown?.horizon ?? null;
        if (shown) return { x: shown.color[0], y: shown.color[1], z: shown.color[2], w: 1 };
    }
    return cameraClearColor(camera, canvas);
}

/**
 * Draws `rig` through each eye of a headset: the rig camera's position and heading, then the eye's own pose and the headset's
 * projection, into the eye's rectangle of the session's framebuffer. The rig's clip planes are handed to the session for the
 * next frame's projections, so the depth the headset composites with is the scene's.
 */
function drawEyes(app: App, pipeline: RenderPipeline, xr: XRPresentationState, rig: CameraInfo, registry: CppRegistry,
    elapsed: number, clearColor: { x: number; y: number; z: number; w: number } | undefined): void {
    // Controllers and head are placed through this rig next frame.
    xr.rigEntity = rig.entity;
    const t = app.world.tryGet(rig.entity as Entity, Transform) as CameraTransformFields | null;
    const camera = app.world.tryGet(rig.entity as Entity, Camera) as CameraFields | null;
    if (camera) {
        xr.wantNear = camera.nearPlane > 0 ? camera.nearPlane : xr.wantNear;
        xr.wantFar = camera.farPlane > xr.wantNear ? camera.farPlane : xr.wantFar;
    }
    const position = t?.worldPosition ?? { x: rig.cameraX, y: rig.cameraY, z: 0 };
    const heading = t ? headingOf(t.worldRotation) : 0;
    const unitsPerMeter = worldUnitsPerMeter();
    const origin = renderOrigin();
    // Both eyes share one shadow plan; per eye, the atlas would be drawn twice and kept by neither.
    const shared = sharedEyeView({ position, heading }, xr.views, unitsPerMeter, origin);
    if (shared) Renderer.setShadowView(shared);
    // Likewise one collect for the shared view.
    if (shared) Renderer.setCollectView(shared);
    for (let i = 0; i < xr.views.length; i++) {
        const eye = xr.views[i]!;
        // Each eye has its own temporal history.
        Renderer.setTemporalView(i + 1);
        const placed = placeEye({ position, heading }, eye, unitsPerMeter, origin);
        prepareRenderView(app, { position: placed.position, perspective: true,
            forward: q.rotate(placed.orientation, { x: 0, y: 0, z: -1 }) });
        pipeline.renderCamera({
            registry: { _cpp: registry },
            viewProjection: placed.viewProjection,
            renderViewProjection: placed.renderViewProjection,
            renderOrigin: origin,
            viewportPixels: eye.viewport,
            clearFlags: rig.clearFlags,
            elapsed,
            cameraEntity: rig.entity,
            clearColor: cameraClearColor(rig.entity as Entity, clearColor),
            cullingMask: rig.cullingMask,
            renderTarget: 0,
            replay: i > 0 && shared !== null,
        });
    }
    // Later texture cameras are their targets' only view.
    Renderer.setTemporalView(0);
    if (shared) { Renderer.setShadowView(null); Renderer.setCollectView(null); }
}

/**
 * Which on-screen cameras compete to be the main view and which are laid over it. A full-frame camera that does not clear colour is drawn over
 * what another one drew (a UI camera over the world's): it is a layer on the main view, not a candidate to be it. With nothing else to lay it
 * over, it is the main view. Sub-viewport cameras are layers too; the layers are in priority order.
 * @internal
 */
export function splitOnScreenCameras(onScreen: CameraPOV[]): { fullFrame: CameraPOV[]; overlays: CameraPOV[] } {
    const clearsColour = (p: CameraPOV): boolean => (p.clearFlags & ClearFlags.Color) !== 0;
    const all = onScreen.filter((p) => isFullFrame(p.viewport));
    const fullFrame = all.some(clearsColour) ? all.filter(clearsColour) : all;
    const overlays = onScreen.filter((p) => !fullFrame.includes(p)).sort((a, b) => a.priority - b.priority);
    return { fullFrame, overlays };
}

// =============================================================================
// Camera Plugin
// =============================================================================

function prepareCameraRenderOrigin(app: App): void {
    pushRenderOrigin((x, y, z) => { Renderer.setOrigin(x, y, z); }, app.world);
    updateVegetationWind();
    updateModelWetness();
    updateTerrainWetness();
    updateTerrainAreaMaps();
    runOriginFollowers();
    updateGroundBlendProjection();
    updateSurfaceUp(app);
    updateVoxelTextureProjection();
    updateModelDetailProjection();
    updateWaterTextureProjection();
}

export function cameraPlugin(
    getViewportSize?: () => { width: number; height: number },
): Plugin {
    return {
        name: 'camera',
        profileDomain: 'render',
        build(app: App) {
            // Null on the native core, where the registry answers (see canvasEntityOf / cameraEntitiesOf).
            const module = app.wasmModule;
            const cppRegistry = app.world.getCppRegistry()!;
            const pipeline = app.pipeline!;
            // Per plugin instance, so two Apps never share CameraInfo scratch.
            const cameraInfoPool: CameraInfo[] = [];
            // The early UI peek must not overwrite the last submitted views.
            let nextDemandPool: CameraInfo[] = [], drawnDemandPool: CameraInfo[] = [];
            let drawnDemandViews: readonly CameraInfo[] = [];
            let drawnDemandPolicy: RenderResolution | undefined;
            const drawnContent = new DrawnContent();
            // Last size sent to the renderer; resize only on change.
            let lastResizeW = 0;
            let lastResizeH = 0;

            // Inactive by default; the editor activates it in edit mode.
            app.insertResource(EditorView, { ...DEFAULT_EDITOR_VIEW });
            // Untouched view lighting leaves the scene's own.
            app.insertResource(EditorViewLighting, { ...DEFAULT_EDITOR_VIEW_LIGHTING });
            let lastViewLighting = '';
            // Untouched view shading renders shaded.
            app.insertResource(EditorViewShading, { ...DEFAULT_EDITOR_VIEW_SHADING });
            let lastViewShading: ViewShading | null = null;
            let lastViewWeights = '';
            let lastViewSelection = '';
            // '' means the drawing camera, the engine's default.
            let lastParallaxAnchor = '';
            // Fresh director state per App; see setViewTarget and shakeCamera.
            app.insertResource(CameraDirector, createDirectorState());
            // Published by this plugin, not the core bootstrap: the native core never runs corePlugin.
            app.insertResource(CameraView, new CameraViewAPI(app));
            // CameraView is the camera being resolved; PresentedCameraView is the one that drew the picture.
            app.insertResource(PresentedCameraView, presentedCameraView(app));

            const viewport = getViewportSize ?? (() => {
                const dpr = platformDevicePixelRatio();
                return {
                    width: window.innerWidth * dpr,
                    height: window.innerHeight * dpr,
                };
            });

            const uiCameraSyncSystem: SystemDef = {
                _id: Symbol('UICameraSyncSystem'),
                _name: 'UICameraSyncSystem',
                _runWhenPaused: true,
                _params: [],
                _fn: () => {
                    const { width, height } = viewport();
                    const now = app.getResource(Time).elapsed;
                    // Peek without advancing the blend, with the same scenes and Canvas the render will use.
                    const activeScenes = runningScenes(app);
                    const frameCanvas = resolveFrameCanvas(app, module, cppRegistry, app.world, activeScenes);
                    const cameras = resolveCameras(app, module, cppRegistry, width, height, app.world, activeScenes, frameCanvas, cameraInfoPool, now, 'peek');
                    syncUICameraInfo(app, frameCanvas, width, height, cameras);
                },
            };

            const renderSystem: SystemDef = {
                _id: Symbol('RenderSystem'),
                _name: 'RenderSystem',
                _params: [],
                _fn: () => {
                    if (!pipeline.renderingEnabled) return;
                    // In a headset the screen is the session framebuffer, both eyes side by side.
                    const xr = xrPresentation(app);
                    const { width, height } = xr ? { width: xr.framebufferWidth, height: xr.framebufferHeight } : viewport();
                    if (width === 0 || height === 0) return;
                    // Materials and camera motion run on gameplay's clock.
                    const elapsed = app.getResource(Time).elapsed;
                    const activeScenes = runningScenes(app);
                    const frameCanvas = resolveFrameCanvas(app, module, cppRegistry, app.world, activeScenes);
                    const editorView = app.hasResource(EditorView) && app.getResource(EditorView).active;
                    const renderPolicy = presentPolicy(app);
                    const resolveFrameCameras = (pool: CameraInfo[]) => {
                        app.measureFrameScope('render.updateTransforms', () =>
                            Renderer.updateTransforms({ _cpp: cppRegistry }));
                        return app.measureFrameScope('render.resolveCameras', () =>
                            resolveCameras(app, module, cppRegistry, width, height, app.world, activeScenes, frameCanvas, pool, elapsed, 'tick'));
                    };
                    // Render demand compares the final camera state; a GPU frame opens only if needed.
                    const onDemand = !xr && pipeline.demand.enabled;
                    let demandViews: CameraInfo[] | undefined;
                    if (onDemand) {
                        if (!editorView && app.hasResource(CameraDirector) && cameraMotionNeedsFrame(app.getResource(CameraDirector), elapsed)) {
                            pipeline.demand.request();
                        }
                        demandViews = resolveFrameCameras(nextDemandPool);
                        // Two policies can share a matrix and size yet place the picture differently.
                        if (drawnDemandPolicy !== renderPolicy || !sameCameraViews(drawnDemandViews, demandViews)) {
                            pipeline.demand.request();
                        }
                        if (!pipeline.shouldRender({
                            width, height,
                            worldVersion: app.world.getWorldVersion(),
                            contentChanged: drawnContent.changed(cppRegistry, elapsed),
                            pendingShaders: pendingShaders(app),
                            materialBaking: hasQueuedMaterialBakes(),
                            scenePreparing: pendingScenePreparation(app) > 0,
                            input: app.hasResource(Input) ? app.getResource(Input) : null,
                        })) return;
                        drawnContent.begin();
                    }

                    if (width !== lastResizeW || height !== lastResizeH) {
                        app.measureFrameScope('render.resize', () => Renderer.resize(width, height));
                        lastResizeW = width;
                        lastResizeH = height;
                    }

                    const clearColor: { x: number; y: number; z: number; w: number } | undefined = frameCanvas.data?.backgroundColor;

                    pipeline.setActiveScenes(activeScenes ?? null);

                    // Parallax in the editor view follows the game camera. Sent only on change.
                    lastViewLighting = pushEditorViewLighting(
                        module, app.getResource(EditorViewLighting),
                        app.hasResource(EditorView) && app.getResource(EditorView).active,
                        lastViewLighting);
                    lastViewShading = pushEditorViewShading(
                        app.getResource(EditorViewShading),
                        app.hasResource(EditorView) && app.getResource(EditorView).active,
                        lastViewShading);
                    lastViewWeights = pushEditorViewWeights(
                        app.getResource(EditorViewShading),
                        app.hasResource(EditorView) && app.getResource(EditorView).active,
                        lastViewWeights);
                    lastViewSelection = pushEditorViewSelection(
                        app.getResource(EditorViewShading),
                        app.hasResource(EditorView) && app.getResource(EditorView).active,
                        lastViewSelection);
                    pipeline.beginFrame(elapsed);
                    const cameras = demandViews ?? resolveFrameCameras(cameraInfoPool);

                    prepareCameraRenderOrigin(app);

                    // Parallax in the editor's view follows the game camera, not the view's eye. Pushed only on change.
                    const anchor = editorParallaxAnchor(app, module, cppRegistry, width, height, app.world, activeScenes);
                    const anchorKey = anchor ? `${anchor.x},${anchor.y}` : '';
                    if (anchorKey !== lastParallaxAnchor) {
                        Renderer.setParallaxAnchor(anchor !== null, anchor?.x ?? 0, anchor?.y ?? 0);
                        lastParallaxAnchor = anchorKey;
                    }

                    app.measureFrameScope('render.uiCameraSync', () =>
                        syncUICameraInfo(app, frameCanvas, width, height, cameras));

                    // JS-side frame dispatch, to tell orchestration apart from the cpp.render.* and gpu.* scopes.
                    app.measureFrameScope('render.submit', () => {
                        if (cameras.length === 0) {
                            pipeline.render({
                                registry: { _cpp: cppRegistry },
                                viewProjection: IDENTITY,
                                width, height, elapsed,
                                clearColor,
                                // Opening the frame twice would age the render-target pool twice.
                                frameAlreadyBegun: true,
                            });
                        } else {
                            const xrRig = xr ? primaryScreenCamera(cameras) : null;
                            const independentScreenDepth = !xr && screenCamerasClearDepth(cameras);
                            pipeline.beginScreenCapture(independentScreenDepth && screenCamerasShareColor(cameras),
                                xr ? undefined : fullScreenCamera(cameras, width, height, renderPolicy));
                            for (const cam of cameras) {
                                if (xr && cam.renderTarget === 0) {
                                    // A headset shows one camera through both eyes; other screen cameras have no screen there.
                                    if (cam === xrRig) drawEyes(app, pipeline, xr, cam, cppRegistry, elapsed, clearColor);
                                    continue;
                                }
                                const target = cameraPassTarget(cam);
                                if (target === null) continue;
                                prepareRenderView(app, cameraViewpoint(cam));
                                pipeline.renderCamera({
                                    registry: { _cpp: cppRegistry },
                                    viewProjection: cam.viewProjection,
                                    renderViewProjection: cam.renderViewProjection,
                                    perspectiveClip: cam.perspective ? cam : undefined,
                                    independentScreenDepth,
                                    renderOrigin: cam.renderOrigin,
                                    parallaxCenter: parallaxCenterFor(anchor ?? undefined, cam.renderOrigin),
                                    viewportPixels: framebufferViewport(cam, height),
                                    clearFlags: cam.clearFlags,
                                    elapsed,
                                    cameraEntity: cam.entity,
                                    clearColor: frameClearColor(app, cam.entity as Entity, clearColor),
                                    cullingMask: cam.cullingMask,
                                    renderTarget: target,
                                    // Matching render size to world height keeps worldPerPixel at 1.
                                    worldHeight: 2 * cam.halfH,
                                    renderPolicy,
                                    pixelArt: cam.pixelPerfect,
                                });
                            }
                            pipeline.endScreenCapture();
                            Renderer.setViewport(0, 0, width, height);
                        }

                        // Screen overlay comes last, after post effects, even with no camera. A headset has no screen to pin it to.
                        if (!xr && app.hasResource(ScreenOverlay)) {
                            pipeline.renderScreenOverlay({ _cpp: cppRegistry },
                                                         app.getResource(ScreenOverlay));
                        }
                        // Editor tools draw over the screen UI.
                        if (!xr) pipeline.renderOverScreen();
                        if (xr) {
                            xr.drawnFrames++;
                            if (!xr.frameActive) xr.missedFrames++;
                        }
                        // Returns the borrowed swapchain image.
                        pipeline.endFrame();
                    }, { remainder: 'wait' });

                    // Commit after submit, so a failed render publishes nothing.
                    if (demandViews) {
                        const available = drawnDemandPool;
                        drawnDemandPool = nextDemandPool;
                        nextDemandPool = available;
                        drawnDemandViews = demandViews;
                        drawnDemandPolicy = renderPolicy;
                        drawnContent.take(cppRegistry, elapsed);
                    }
                    commitCamera(app, primaryScreenCamera(cameras), app.getResource(UICameraInfo), anchor ?? undefined);
                },
            };

            // Camera rigs run after Update, so targets are framed where they are now, and before camera collection, so the
            // director blends moved cameras. Play mode only.
            app.addSystemToSchedule(Schedule.PostUpdate, defineSystem(
                [Res(Time)],
                (time: TimeData) => {
                    // Each rig measures its own viewport; the primary camera may be split-screen.
                    const view = app.getResource(UICameraInfo);
                    const cpp = app.world.getCppRegistry();
                    const fit = cpp && app.world.getEntitiesWithComponents([CameraBounds]).length > 0
                        ? resolveFrameCanvas(app, module, cpp, app.world, runningScenes(app)).fit : null;
                    const screen = { width: view.screenW, height: view.screenH, fit, policy: presentPolicy(app) };
                    const director = app.hasResource(CameraDirector) ? app.getResource(CameraDirector) : null;
                    const collision = app.hasResource(CameraCollision) ? app.getResource(CameraCollision) : null;
                    // Resolve world poses now, or every stage frames a moving target one frame late.
                    if (cpp) Renderer.updateTransforms({ _cpp: cpp });
                    cameraRigUpdate(app.world, time.delta, screen, director, collision);
                },
                { name: 'CameraRigSystem' },
            ), { runIf: playModeOnly, activeWhen: [FollowTarget, CameraDolly, PositionComposer, LookAtTarget, CameraTargetGroup, GroupFraming, CameraDeoccluder, CameraBounds, CameraBrain, CameraImpulseSource, StateDrivenCamera] });

            // Hands and head follow after Update has moved the rig.
            app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([], () => {
                if (!xrPresentation(app)) return;
                const cpp = app.world.getCppRegistry();
                // Take the rig's pose as Update left it.
                if (cpp) Renderer.updateTransforms({ _cpp: cpp });
                syncXRPoses(app);
            }, { name: 'XRPoseSystem' }), { activeWhen: [XRController, XRHead] });

            app.addSystemToSchedule(Schedule.First, uiCameraSyncSystem);
            app.addSystemToSchedule(Schedule.Last, renderSystem);
            // The director's decisions reach the CameraEvent bus after rendering; systems read them next frame.
            app.addEvent(CameraEvent);
            app.addSystemToSchedule(Schedule.Last, defineSystem(
                [Res(CameraDirector), EventWriter(CameraEvent)],
                (director: CameraDirectorState, events: EventWriterInstance<CameraEventPayload>) => {
                    if (director.pendingEvents.length === 0) return;
                    for (const e of director.pendingEvents) events.send(e);
                    director.pendingEvents.length = 0;
                },
                { name: 'CameraEventSystem' },
            ));
        },
    };
}

/**
 * Draw a camera's current world without stepping gameplay. With `target` the screen is left as it was (restore its
 * camera state with {@link syncScreenCameras}). False with a target while a screen-level effect stack is on.
 */
export function renderCameraFrame(app: App, width: number, height: number, entity?: number, target?: number,
    options?: { colorOnly?: boolean }): boolean {
    const pipeline = app.pipeline;
    const registry = app.world.getCppRegistry();
    const module = app.wasmModule;
    if (!pipeline || !registry || width <= 0 || height <= 0) return false;
    if (target && pipeline.screenEffectsActive) return false;
    const elapsed = pipeline.frameElapsed;
    const anchor = app.getResource(CameraCommit).parallaxAnchor;
    let drewCamera = false;
    let presented: CameraInfo | null = null;
    Renderer.resize(width, height);
    pipeline.beginFrame(elapsed, target ?? 0);
    try {
        Renderer.updateTransforms({ _cpp: registry });
        const frameCanvas = resolveFrameCanvas(app, module, registry, app.world);
        let cameras: CameraInfo[];
        if (entity === undefined) {
            cameras = resolveCameras(app, module, registry, width, height, app.world, undefined, frameCanvas, [], elapsed, target ? 'peek' : 'redraw');
        } else {
            const pov = previewCameraPOV(app.world, entity as Entity);
            if (!pov) return false;
            if (!target) followRenderOrigin(pov.x, pov.y, pov.z);
            cameras = [buildCameraInfo({ ...pov, renderTarget: 0 }, width, height, frameCanvas.fit, [], 0, presentPolicy(app))];
        }
        if (!cameras.length) return false;
        prepareCameraRenderOrigin(app);
        const clearColor = frameCanvas.data?.backgroundColor;
        const policy = app.hasResource(ScreenScaling) ? app.getResource(ScreenScaling).renderPolicy : undefined;
        syncUICameraInfo(app, frameCanvas, width, height, cameras);
        if (entity !== undefined || target) {
            Renderer.setViewport(0, 0, width, height);
            Renderer.begin(IDENTITY, target ?? 0, 3, clearColor, { x: 0, y: 0, w: width, h: height });
            Renderer.end();
        }
        const independentScreenDepth = !target && screenCamerasClearDepth(cameras);
        if (!target) pipeline.beginScreenCapture(independentScreenDepth && screenCamerasShareColor(cameras),
            fullScreenCamera(cameras, width, height, policy));
        const colorOnlyTarget = !!target && options?.colorOnly === true && cameras.every(cam =>
            cameraPassTarget(cam, target) !== target || (cam.clearFlags & ClearFlags.Depth) !== 0);
        for (const cam of cameras) {
            const passTarget = cameraPassTarget(cam, target);
            if (passTarget === null) continue;
            prepareRenderView(app, cameraViewpoint(cam));
            pipeline.renderCamera({ registry: { _cpp: registry }, viewProjection: cam.viewProjection, renderViewProjection: cam.renderViewProjection,
                perspectiveClip: cam.perspective ? cam : undefined,
                independentScreenDepth,
                colorOnlyTarget: colorOnlyTarget && passTarget === target,
                renderOrigin: cam.renderOrigin, parallaxCenter: parallaxCenterFor(anchor, cam.renderOrigin),
                viewportPixels: framebufferViewport(cam, height), clearFlags: cam.clearFlags, elapsed, cameraEntity: cam.entity,
                clearColor: frameClearColor(app, cam.entity as Entity, clearColor), cullingMask: cam.cullingMask,
                worldHeight: 2 * cam.halfH, renderPolicy: policy, renderTarget: passTarget,
                pixelArt: cam.pixelPerfect });
            drewCamera = true;
        }
        if (!target) pipeline.endScreenCapture();
        Renderer.setViewport(0, 0, width, height);
        if (app.hasResource(ScreenOverlay)) pipeline.renderScreenOverlay({ _cpp: registry }, app.getResource(ScreenOverlay), target ?? 0);
        pipeline.renderOverScreen();
        if (!target) presented = primaryScreenCamera(cameras);
    } finally {
        pipeline.endFrame();
    }
    // A redraw keeps the parallax override the render system pushed.
    if (presented) commitCamera(app, presented, app.getResource(UICameraInfo), anchor);
    return drewCamera;
}

/** Publish what a frame of the screen at this size says about its cameras (the renderer's size, the UI's camera, the screen
 * layout) without drawing it: what a host owes the screen after {@link renderCameraFrame} drew a camera into a target at another
 * size. Drawing the whole screen again only to say this cost a full editor frame every camera-preview refresh. */
export function syncScreenCameras(app: App, width: number, height: number): void {
    const pipeline = app.pipeline;
    const registry = app.world.getCppRegistry();
    const module = app.wasmModule;
    if (!pipeline || !registry || width <= 0 || height <= 0) return;
    Renderer.resize(width, height);
    const frameCanvas = resolveFrameCanvas(app, module, registry, app.world);
    const cameras = resolveCameras(app, module, registry, width, height, app.world, undefined, frameCanvas, [], pipeline.frameElapsed, 'peek');
    syncUICameraInfo(app, frameCanvas, width, height, cameras);
}
