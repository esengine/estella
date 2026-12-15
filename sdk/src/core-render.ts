// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    core-render.ts
 * @brief   Rendering + graphics surface.
 *
 * Draw / Material / Geometry / PostProcess / Renderer APIs, render-pipeline
 * composition, render textures, frame capture, filters, graphics primitives,
 * texture parameters, and camera utilities.
 *
 * Re-exported wholesale by `core.ts`.
 */

// =============================================================================
// Filters
// =============================================================================

export { Filters } from './render/filters';
export { planarReflectionStatus, refreshPlanarReflection, type PlanarReflectionStatus } from './render/planarReflection';

export { LIGHT_FORWARD, lightAimRotation, lightAimOf } from './render/lightAim';

export {
    SpriteFilter,
    type OutlineFilterOptions,
    type DropShadowFilterOptions,
} from './render/spriteFilter';

// =============================================================================
// Graphics
// =============================================================================

export { Graphics, GRAPHICS_COPY_STRIDE, type GraphicsLineOptions, type GraphicsDrawOptions } from './render/graphics';

// =============================================================================
// Texture
// =============================================================================

export { TextureFilter, TextureWrap, setTextureFilter, setTextureWrap, setTextureParams, setTextureSliceBorder } from './render/textureParams';

// =============================================================================
// Camera
// =============================================================================

export { CameraView, CameraViewAPI, PresentedCameraView, presentedCameraView, type CameraLens } from './camera/Camera';
export { CameraCommit, onCameraCommitChanged, cameraCommitChanged, cameraParallaxCenter,
         type CameraCommitData, type CameraCommitListener } from './camera/CameraCommit';
export { EditorView, EditorHiddenEntities, DEFAULT_EDITOR_VIEW, editorViewHalfHeight, editorViewHalfExtent, editorViewWorldPerPixel, setEditorViewHalfHeight, editorViewIsOrbited, editorViewAxes, editorViewAxisAngles, editorViewBasis, editorViewEye, editorViewStandoff, editorViewClipFar, editorViewClipNear, editorViewWorkPlane, editorViewGridPlane, screenWorkAxes, worldAxisVector, moveEditorViewFocus, editorViewBoxExtent } from './camera/EditorView';
export type { EditorViewData, ScreenAxis, EditorViewBasis, EditorWorkPlane, WorldAxis } from './camera/EditorView';
export { EditorViewLighting, DEFAULT_EDITOR_VIEW_LIGHTING, EDITOR_EXPOSURE_RANGE, editorViewLightingIsOverriding, resetEditorViewLighting, editorViewLightingArgs, studioPreviewReport } from './camera/EditorViewLighting';
export type { EditorViewLightingData, EditorLightingMode, StudioPreviewReport, SkyUnavailable, SceneDark } from './camera/EditorViewLighting';
export { EditorViewShading, DEFAULT_EDITOR_VIEW_SHADING, editorViewShadingMode } from './camera/EditorViewShading';
export type { EditorViewShadingData } from './camera/EditorViewShading';
export { ScreenScaling, DEFAULT_SCREEN_SCALING, SCREEN_FIT_OFF } from './camera/ScreenScaling';
export type { ScreenScalingData } from './camera/ScreenScaling';
export { EditorGrid, DEFAULT_EDITOR_GRID } from './camera/EditorGrid';
export type { EditorGridData, GridColor } from './camera/EditorGrid';
export { installEditorGrid } from './camera/editorGridRenderer';
export { CameraDirector, setViewTarget, setTimelineShot, shakeCamera, BlendCurve, cameraDirectorReport, CameraEvent, CameraEventKind } from './camera/CameraDirector';
export { TrailerDirector, trailerPlan, trailerSeconds, trailerPlayer, shotAt, shotPose, pathPoint, lookRotation, clearEye } from './camera/TrailerDirector';
export type { TrailerPlan, TrailerShot, TrailerAct, TrailerPlace } from './camera/TrailerDirector';
export { FollowTarget } from './camera/FollowTarget';
export type { FollowTargetData } from './camera/FollowTarget';
export { LookAtTarget, aimStep, screenPointOf } from './camera/LookAtTarget';
export type { LookAtTargetData, AimLens } from './camera/LookAtTarget';
export { CameraBrain, cameraRigUpdate } from './camera/CameraRig';
export type { CameraBrainData } from './camera/CameraRig';
export { CameraDolly, DollyMode, dollyStep } from './camera/CameraDolly';
export type { CameraDollyData } from './camera/CameraDolly';
export { CameraNoise, cameraNoiseAt, noisyPOV } from './camera/CameraNoise';
export type { CameraNoiseData } from './camera/CameraNoise';
export { CameraBounds } from './camera/CameraBounds';
export type { CameraBoundsData } from './camera/CameraBounds';
export { CameraDeoccluder, CameraCollision } from './camera/CameraDeoccluder';
export { PositionComposer } from './camera/PositionComposer';
export { CameraImpulseSource, CameraImpulseListener, fireImpulse } from './camera/CameraImpulse';
export { StateDrivenCamera } from './camera/StateDrivenCamera';
export type { StateDrivenCameraData, StateCameraRule } from './camera/StateDrivenCamera';
export type { CameraImpulseSourceData, CameraImpulseListenerData } from './camera/CameraImpulse';
export { CameraTargetGroup, GroupFraming, GroupCenter, FramingMode, FramingAdjustment } from './camera/CameraTargetGroup';
export type { CameraTargetGroupData, GroupFramingData } from './camera/CameraTargetGroup';
export type { PositionComposerData } from './camera/PositionComposer';
export type { CameraDeoccluderData, CameraCollisionProbe } from './camera/CameraDeoccluder';
export type { CameraDirectorState, TimelineShot, CameraDirectorReport, CameraCandidateReport, CameraEventPayload } from './camera/CameraDirector';
export type { CameraPOV } from './camera/CameraPlugin';
export { cameraFrustumCorners, renderCameraFrame, syncScreenCameras } from './camera/CameraPlugin';
export type { CameraFields, CameraTransformFields } from './camera/CameraPlugin';
export { computeEffectiveOrthoSize, uiLayoutRect, EDITOR_VIEW_ENTITY, EDITOR_UI_ANCHOR } from './camera/uiLayoutRect';
export type { CameraExtents, CanvasScale, WorldRect } from './camera/uiLayoutRect';

// =============================================================================
// Draw API
// =============================================================================

export {
    Draw,
    BlendMode,
    shutdownDrawAPI,
    type DrawAPI,
    type DrawTriangles,
    DRAW_COPY_STRIDE, type DrawTrianglesBuffer,
    type DrawTrianglesOptions,
} from './render/draw';

// =============================================================================
// Material API
// =============================================================================

export {
    Material,
    ShaderSources,
    shutdownMaterialAPI,
    isTextureRef,
    CullMode,
    MATERIAL_FORMAT_VERSION,
    type ShaderHandle,
    type MaterialHandle,
    type MaterialOptions,
    type MaterialData,
    type MaterialAssetData,
    type UniformValue,
    type TextureRef,
} from './render/material';

export { renderMeshPreview, renderMeshSetPreview, DEFAULT_PREVIEW_ORBIT, type PreviewDraw } from './render/assetPreview';
export type { PreviewOrbit } from './render/assetPreview';
export {
    createPreviewApp, clearPreviewWorld, loadPreviewScene, framePreview, aimPreviewWorld, renderPreviewWorld,
    type PreviewAppOptions, type PreviewFraming,
} from './app/previewApp';
export { SkeletalPreview } from './render/skeletalPreview';
export type { SkeletalPreviewBatch } from './render/skeletalPreview';

export {
    BUILTIN_SHADER_TEMPLATES,
    builtinShaderTemplate,
    type BuiltinShaderTemplate,
} from './render/builtinShaders';

// What a `.esshader` declares, read from its source: the editor's parameter panel, the
// built-in templates' defaults and setUniform's "no such param" all read the one parser.
export {
    reflectEsshader,
    paramDefaultValue,
    type ShaderParam,
    type ShaderParamType,
    type ShaderReflection,
} from './render/shaderReflect';

export {
    compileMaterialGraph,
    newMaterialGraph,
    newMaterialSubgraph,
    flattenSubgraphs,
    subgraphInputs,
    extractSubgraph,
    subgraphOutputType,
    subgraphRefs,
    validateSubgraph,
    addNode,
    moveNode,
    connect,
    disconnect,
    removeNode,
    NODE_SPECS,
    type MaterialGraph,
    type MaterialGraphNode,
    type SubgraphResolver,
    type SubgraphInput,
    type GraphNodeType,
    type GraphType,
    type NodeSpec,
    type NodePort,
    type NodeParamSpec,
} from './render/materialGraph';

// =============================================================================
// Geometry API
// =============================================================================

export {
    Geometry,
    DataType,
    shutdownGeometryAPI,
    type GeometryHandle,
    type GeometryOptions,
    type VertexAttributeDescriptor,
} from './render/geometry';

// =============================================================================
// PostProcess API
// =============================================================================

export {
    PostProcess,
    PostProcessAPI,
    PostProcessStack,
    type OutputTransform,
    type HdrFormat,
    type EffectDef,
    type ComputeEffectSource,
    type EffectUniformDef,
    registerEffect,
    getEffectDef,
    uniformInUnits,
    uniformIsChoice,
    getEffectTypes,
    getAllEffectDefs,
    effectQualityGroup,
    registerWeatherPreset,
    weatherPresetId,
    weatherPresetNames,
    blendWeather,
    currentWeather,
    WeatherDrive,
    WEATHER_CLEAR,
    WEATHER_MIST,
    WEATHER_OVERCAST,
    WEATHER_RAIN,
    WEATHER_STORM,
    WEATHER_SNOW,
    skyClockState,
    setSkyClockState,
    seekSkyClock,
    type SkyClockState,
    weatherAt,
    hourAt,
    type WeatherStart,
    type WeatherMoment,
    seekSceneClock,
    sceneClock,
    WEATHER_NONE,
    type WeatherState,
    type WeatherPreset,
    timeOfDayAt,
    sunPosition,
    currentTimeOfDay,
    TimeDrive,
    type TimeOfDayState,
    defineSkyEffect,
    type SkyEffectSource,
    qualityRunsEffect,
} from './postprocess';

// =============================================================================
// Renderer API
// =============================================================================

export {
    Renderer,
    RenderStage,
    shutdownRendererAPI,
    type RenderTargetHandle,
    type RenderStats,
    type LodDecision,
    type ClusterDraw,
    type ViewShading,
    type LightStatus,
    type ShadowStatus,
} from './render/renderer';

// =============================================================================
// Device Loss
// =============================================================================

export {
    DeviceStatus,
    DeviceLostReason,
    getDeviceStatus,
    getDeviceIdentity,
    type DeviceIdentity,
    getDeviceLostReport,
    reportDeviceLost,
    recoverDevice,
    deviceGeneration,
    onDeviceRestored,
    type DeviceRestoredListener,
    getContextLossGuardInfo,
} from './render/renderer';

/**
 * What the engine drew, from the backend that drew it — so a capture is not the
 * display's opinion of the frame.
 *
 * @beta Pre-1.0: the frame-advance callback may become a schedule hook.
 */
/**
 * What a WebGPU device has to be created with for the engine to use everything
 * it ships — compressed textures above all.
 *
 * @beta
 */
export {
    ENGINE_WEBGPU_FEATURES,
    engineWebGPUFeatures,
    type WebGPUAdapterLike,
} from './render/webgpuFeatures';

/**
 * Acquiring the device a WebGPU boot needs, before the module that reads it
 * exists — one answer for every host rather than one each.
 *
 * @beta
 */
export {
    acquireWebGPUDevice,
    type RenderBackendRequest,
    type WebGPUBootResult,
} from './render/webgpuBoot';

export {
    captureFramePixels,
    canCaptureFramePixels,
    captureTargetPixels,
    canCaptureTargetPixels,
    type FramePixels,
} from './render/framePixels';

export {
    LayerOrder,
    layerOrderOf,
    layerFrontness,
    compareDrawRank,
    rankPickCandidates,
    type DrawRank,
    type PickCandidate,
} from './render/layerOrder';

export {
    BatchBreak,
    CapturePass,
    RenderType,
    captureFrame,
    replayDraw,
    type DrawCallInfo,
    type FrameCaptureData,
    type NextFrame,
    type ReplaySnapshot,
} from './render/frameCapture';
export {
    captureFrameReport,
    frameDebugReport,
    replayFrameDraw,
    type DeviceHealth,
    type FrameAssetNames,
    type FrameDebugReport,
    type FrameReplayImage,
} from './render/frameDebugReport';

// =============================================================================
// RenderTexture API
// =============================================================================

export {
    RenderTexture,
    type RenderTextureHandle,
    type RenderTextureOptions,
} from './render/renderTexture';

export {
    TextureAtlas,
    type TextureAtlasHandle,
    type TextureAtlasOptions,
    type AtlasEntry,
} from './render/textureAtlas';

export { uvRectFromPixels, type UvRect } from './render/uvRect';

export {
    TextureCanvas,
    type TextureCanvasHandle,
    type TextureCanvasOptions,
} from './render/textureCanvas';

// =============================================================================
// Render Pipeline
// =============================================================================

export {
    RenderPipeline,
    type Viewport,
    type RenderParams,
    type CameraRenderParams,
} from './render/renderPipeline';
export { setRenderOriginStep, placeRenderOrigin, renderOrigin, type RenderOriginState } from './render/renderOrigin';
export { renderWorldPosition } from './render/renderWorldPosition';

// =============================================================================
// Custom Draw Callbacks
// =============================================================================

export {
    registerDrawCallback,
    unregisterDrawCallback,
    clearDrawCallbacks,
    type DrawCallback,
    type DrawCallbackOptions,
    type DrawFrameInfo,
    type OverScreenDrawOptions,
    registerPreSceneDrawCallback,
    unregisterPreSceneDrawCallback,
    registerOverScreenDrawCallback,
    unregisterOverScreenDrawCallback,
    type PreSceneDrawCallback,
    type PreSceneDrawInfo,
} from './render/customDraw';
export { SKIN_CACHE_DEFAULTS, isDefaultSkinCache, type SkinCacheConfig } from './render/skinCache';
export { QualityController, judgeFrames, parseQualityConfig, resolveQualityProfile, defaultQualityProfile, defaultQualityMode, MOST_WATER_WAVES } from './render/quality';
export { QUALITY_SETTINGS, QUALITY_SETTING_GROUPS, qualitySetting, qualitySettingDefaults, parseQualitySetting, qualitySettingRequirementsMet } from './render/qualitySettings/index';
export type {
    QualitySetting, QualityNumberSetting, QualityBooleanSetting, QualityChoiceSetting, QualityEnumSetting, QualityEffectUniform,
    QualitySettingGroup, QualitySettingGroupInfo, QualitySettingKey, QualitySettingText, QualitySettingValue, QualitySettingValueOf,
    QualitySettingValues, QualitySettingPreferences,
} from './render/qualitySettings/index';
export type {
    QualityConfig, QualityProfile, QualityLevel, QualityMode, QualityPreferences,
    QualityReport, QualitySample, FrameVerdict, DeviceQualityInfo, DeviceQualityRule,
} from './render/quality';
export { Quality } from './render/qualityRuntime';
export { probeVolumeLayout, type ProbeVolumeLayout } from './render/probeLayout';
export { warmShaders, shadersCompiled, pendingShaders, holdShaderWarmup } from './render/shaderWarmup';
export { RenderDemand } from './render/renderDemand';
export { buildPathGeometry, mergeGeometry, cubicBezier, quadraticBezier, circlePoints } from './render/vectorPath';
export type { PathStyle, PathFill, PathStroke, PathColor, LineJoin, LineCap } from './render/vectorPath';
export { setPath, clearPath } from './render/pathRenderer';
export { RainShelter, RainUpright, uprightOf, uprightRects, drynessOf, maskRects, shelterMaskSizeOf, ellipseStripsOf, type RainShelterData, type RainUprightData, type Upright, type Shelter, type MaskRect } from './render/rainShelter';
export { Footsteps, StepSurface, StepKind, surfaceAt, footAt, stampLook, type FootstepsData, type StepSurfaceData } from './render/footsteps';
export { decidePower, type PowerPolicy, type PowerDecision, type PowerLevel } from './render/power';
export { SwayPusher, nearestPushers, SWAY_PUSHERS, type SwayPusherData, type PushValue } from './render/swayPush';
export {
    Water2D, Water2DSplashes, Water2DSplashQueue, rippleSlotFor, waterRest, waterBounds, splashHeight, WATER_2D_RIPPLE_UNIFORMS,
    type Water2DData, type RippleSlot,
} from './render/water2d';
export { WATER_2D_RIPPLES } from './render/water2dShader';
export {
    WindWake, WindBurst, emitWindBurst, windLean, springAt, WIND_PASSES, WIND_FRONTS, WIND_RING,
    type WindWakeData, type WindBurstData, type WindPass, type WindFront,
} from './render/windField';
export { FogOfWar, ExploredGrid, fanDistances, exploredToString, exploredFromString, type FogOfWarData } from './render/fogOfWar';
export { SightViewer, SightTarget, segmentBlocked, seesPoint, sightRingOf, ringContains, currentSightRings, type SightViewerData, type SightTargetData, type SightRing, type SightPoint } from './render/sight';
export { CoverFade, CoverFadeTarget, coveredGround, coversPoint, stepFade, type CoverFadeData } from './render/coverFade';
export { BlobShadow, setBlobShadowGround, buildBlobMesh, blobAlpha, type BlobShadowData, type BlobShadowGround } from './render/blobShadow';
export type { RenderOnDemandOptions } from './render/renderDemand';
export type { ShaderWarmup, ShaderWarmupOptions } from './render/shaderWarmup';
