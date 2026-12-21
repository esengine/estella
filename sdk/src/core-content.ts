// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    core-content.ts
 * @brief   Content surface: scenes, prefabs, assets, animation, audio,
 *          particles, tilemap, physics types.
 *
 * Data that flows in through the editor and loaders, with its runtime APIs. Physics
 * is here because its plugin types are part of the scene data. Re-exported by `core.ts`.
 */

// =============================================================================
// Asset Types Registry
// =============================================================================

export {
    type AssetContentType,
    type AddressableAssetType,
    type EditorAssetType,
    type AssetTypeEntry,
    getAssetTypeEntry,
    getEditorType,
    isKnownAssetExtension,
    getAllAssetExtensions,
    looksLikeAssetPath,
    getCustomExtensions,
    getWeChatPackOptions,
    getAssetMimeType,
    isCustomExtension,
} from './assetTypes';

// =============================================================================
// Asset
// =============================================================================

export {
    AsyncCache,
    Assets,
    AssetPlugin,
    assetPlugin,
    resolveDocumentRef,
    AssetRefCounter,
    Catalog,
    atlasCatalogFields,
    type CookedAtlasInfo,
    type CatalogData,
    type CatalogEntry,
    decodeImageBitmap,
    decodeImagePixels,
    fetchDecodePixels,
    HttpBackend,
    type Backend,
    imageBitmapOptions,
    type DecodedPixels,
    type AddressableManifest,
    type AddressableManifestGroup,
    type AddressableManifestAsset,
    contentHashHex,
    contentHashOf,
    type BundleMode,
    BUNDLE_MODES,
    normalizeBundleMode,
    ManifestModel,
    resolveAssetGroup,
    resolveAtlas,
    activeRemoteRoot,
    modeToDelivery,
    folderGroupMode,
    withFolderGroup,
    folderAlwaysInclude,
    withFolderAlwaysInclude,
    withActiveRemoteRoot,
    ASSET_GROUP_MODES,
    type AssetGroupMode,
    type AssetGroupDef,
    type AtlasDef,
    type ResolvedAtlas,
    type BuildProfile,
    type AssetGroupsConfig,
    type ResolvedAssetGroup,
    type AssetsData,
    type TextureInfo,
    type SpineLoadResult,
    type LocaleResult,
    type JsonResult,
    type AssetRefInfo,
    textureImportSettingsFrom,
    type ParsedTextureImportSettings,
    spineCullingContractFrom,
    spineManifestContractFrom,
    type SpineCullingRect,
    type SpineCullingContract,
    type SpineManifestContract,
    CompressedTextureFormat,
    compressedUploadDecision,
    RAW_PAYLOAD_UPLOAD,
    type TextureUploadDecision,
    type TextureUploadReason,
    type UploadedGpuFormat,
    textureFormatOf,
    type TextureFormatReport,
    type TextureFormatRecord,
    type ApplyUpdateResult,
    type UpdateStages,
    type UpdateStatus,
    type ContentCacheReport,
    type ContentCacheEntry,
    type CacheCleanupPreview,
    type CacheCleanupResult,
} from './asset';

/** When the live bindings that READ the asset graph have caught up with it —
 *  the second barrier of an update, the first being `Assets.applyUpdate`. */
export { LiveBindings, type LiveBindingsData } from './hotUpdateRebind';

// =============================================================================
// Resource budget (VRAM)
// =============================================================================

export { setTextureBudget, setRetainedBudget, getResourceStats, trimTextureCache, type ResourceStats } from './wasm/resourceManager';

/**
 * The `.esmesh` read/write door. Public because writing one is what an importer
 * does — a glTF cook, a plugin's own format — and reading one has to agree with
 * it exactly.
 *
 * @beta
 */
export {
    MeshChannel, MeshChannelType, MESH_MAX_BONES, packChannels, encodeMesh, decodeMesh, meshTriangleCount,
    encodeChannelTable, MESH_CLUSTER_BOUNDS_FLOATS, type MeshChannelDesc, type MeshData, type MeshMorphTargets,
    type MeshClusters, type MeshSkinChunks,
} from './asset/meshFormat';
/**
 * A skinned mesh made ready for the GPU skinning path: the influence limit, chunks for a skin past one draw's bones, and
 * a byte per joint index and weight. What an importer runs before writing a skinned `.esmesh`.
 *
 * @beta
 */
export {
    buildSkinnedMesh, fitSkinToBudget, SKIN_INFLUENCES, MIN_BONES_PER_CHUNK,
    type SkinBuildOptions, type SkinBuildReport,
} from './asset/skinChunks';
export type { MeshResult } from './asset/loaders/MeshAssetLoader';
/**
 * Gives a mesh the second UV set a baked lightmap is read through — no two
 * surfaces on one texel, which the UV set the art is wrapped in does not promise.
 * An import calls it; so would a tool that unwraps geometry it generated.
 *
 * @experimental Pre-1.0: the options will follow what a baker turns out to need.
 */
export {
    unwrapLightmapUV, type UnwrapOptions, type UnwrapResult,
} from './lightmap';
/**
 * Bakes lights into an atlas a `MeshLightmap` reads. Direct light, then what
 * bounced — the term a frame here cannot compute, and the way past its ceiling
 * of sixteen lights.
 *
 * @experimental Pre-1.0: the options will follow what an authoring panel needs.
 */
export {
    bakeLightmap, type BakeOptions, type BakeResult, type BakeSurface, type BakeLight,
    type ProbeGrid, bakeHoldsStill, bakeReceiverOf, type BakeMobility, type BakeReceiver, type BakeComponentLike, BAKE_DEFAULTS,
    captureReflection, flatSky, type CapturedPanorama, type SkyRadiance,
    LIGHTMAP_RANGE, encodeLightmap, decodeLightmap, lightmapImage,
    bakeLightmapSteps, bakeRunner, jobLength, type BakeScene, type BakeJob, type BakeStep,
    skyRadiance, type SkySpec,
} from './lightmap';
/**
 * The `.esprobes` file a probe bake writes and a LightProbeVolume loads: version 2 binary half floats, and version 1's
 * JSON still read. One writer and one reader, so every bake door and the runtime agree on the bytes.
 *
 * @experimental Pre-1.0: a sparse grid will be a new version of this file.
 */
export {
    encodeProbeFile, decodeProbeFile, isBinaryProbeFile, PROBE_FILE_VERSION, PROBE_FILE_SPARSE_VERSION, PROBES_PER_BRICK,
    type ProbeVolumeDocument,
} from './lightmap';
/**
 * What a scene declares about its baked light: the knobs, and the fingerprint of
 * what the last bake read. The engine never looks at it — a bake is a
 * creation-time act — but every door into one does.
 *
 * @experimental Pre-1.0: the knobs follow what a baker turns out to need.
 */
export {
    BakedLighting, type BakedLightingData, bakeFingerprint, type BakeInputs, bakePlacements, type BakePlacement, type BakeEntityLike,
    bakeKeepsDirect, meshLightmapFields, MAX_SURFACE_LAMPS, type BakedLamps, bakeLightOf, bakeLightForward, bakeLightProblem, bakeLightProblemText, type AuthoredLight, type BakeLightContribution, type BakeLightProblem,
    sceneAmbientLights, sceneEnvironment, carriesEnvironment, type SceneAmbientLight, type AmbientSkip,
    type EnvironmentLightEntity,
} from './lightmap';
/**
 * A decal's geometry: the surface under a projector, cut to its box. Ordinary
 * triangles, so nothing downstream — lighting, shadows, instancing, culling,
 * picking — has to learn what a decal is; what wins it against the surface it
 * was cut from is the depth bias its material carries.
 *
 * @experimental Pre-1.0: the cut follows what an authoring panel needs.
 */
export {
    DecalProjector, type DecalProjectorData,
    bakeDecalMesh, receiverFromMesh, clipToProjector, projectorUV,
    DEFAULT_FACING_COSINE, CLIP_EPSILON,
    type DecalReceiver, type DecalBakeOptions, type ClipVertex, type ClipTriangle,
} from './decal';
/**
 * Nine coefficients, as the shader reads them. A panorama import and a probe
 * solve both produce these, and this is the one basis both go through.
 *
 * @experimental Pre-1.0: exported for the importers that write coefficients.
 */
export {
    shBasis, convolveCosine, evalIrradianceSH, SH_BASIS_SCALE, SH_COSINE_BAND, panoramaDirection, panoramaUV,
    samplePanorama, octDecode, octEncode, projectIrradianceSH, atlasLayout, encodeRgbm, decodeRgbm, prefilterOctahedral,
    type Panorama,
} from './lightmap';
/**
 * Stock geometry a `builtin:<id>` mesh ref names. Public because the editor's
 * pickers and Create menu are built from this list.
 *
 * @beta
 */
export {
    BUILTIN_MESH_TEMPLATES, builtinMeshTemplate, isBuiltinMeshRef,
    type BuiltinMeshTemplate,
} from './asset/builtinMeshes';
export { AssetScope, type AssetLease } from './asset/AssetLease';
/** A texture whose content is a canvas something else draws on, re-taken on demand:
 *  how a service outside the engine puts another runtime's pixels on a quad. */
export { createCanvasTexture, type CanvasTexture, type CanvasTextureOptions } from './asset/canvasTexture';
export { textureRecipeStats, type TextureRecipeStats } from './asset/textureRecipe';
export {
    sheetCols, sheetRows, sheetCellCount, sheetCellRect, sheetCellUv, type SheetGrid,
} from './asset/sheetGrid';
export type { GlImageSource } from './asset/glTextureUpload';

// =============================================================================
// Scene
// =============================================================================

export {
    loadSceneData,
    publishSceneTextureMetadata,
    loadSceneWithAssets,
    expandScenePrefabSources,
    createScenePrefabIdAllocator,
    resetWorldTo,
    loadComponent,
    remapEntityFields,
    updateCameraAspectRatio,
    findEntityByName,
    serializeScene,
    migrateSceneData,
    renumberEntityZero,
    RETIRED_COMPONENT_TYPES,
    RENAMED_COMPONENT_TYPES,
    SCENE_FORMAT_VERSION,
    registerSceneComponentCodec,
    sceneOutOfBandFields,
    getComponentAssetFields,
    getComponentAssetFieldDescriptors,
    getComponentSkeletalFieldDescriptor,
    type AssetFieldType,
    type SceneData,
    type SceneEntityData,
    type SceneComponentData,
    type PrefabMemberRef,
    type SceneMigrationResult,
    type SceneComponentCodec,
    type SceneLoadOptions,
    type SceneLoadProgressCallback,
    type MissingAssetCallback,
    MissingAssetsError,
    type SliceBorder,
} from './scene/scene';

// The scene FILE's own vocabulary: a cook that reads a document has to tell its
// two kinds of entry apart the same way the loader does.
export { isPrefabEntry, type SceneEntry } from './scene/sceneEntry';

/**
 * Structural problems in an authored document, in one vocabulary for scenes and
 * prefabs alike — what every gate that reads one judges by.
 *
 * @experimental Pre-1.0: diagnostic codes may gain members as checks are added.
 */
export { validateScene } from './scene/validateScene';
export type {
    DocumentDiagnostic,
    DocumentDiagnosticSeverity,
    DocumentEntityId,
    DocumentNode,
} from './document/diagnostics';

/**
 * Every asset a scene references, bucketed by declared type — the input to
 * releasing what a document acquired.
 *
 * @beta Pre-1.0: the type vocabulary follows the loader registry.
 */
export { discoverSceneAssets, type SceneAssetRefs } from './asset/discoverAssets';

// =============================================================================
// Scene Manager
// =============================================================================

export {
    SceneManager,
    SceneManagerState,
    SceneLoadCancelled,
    wrapSceneSystem,
    type SceneConfig,
    type SceneContext,
    type SceneRetirement,
    type SceneStatus,
    type TransitionOptions,
} from './scene/sceneManager';

export {
    SceneStreaming,
    SceneStreamingController,
    computeStreaming,
    type StreamCell,
    type StreamDecision,
    type StreamPolicy,
    type SceneStreamingConfig,
    type SceneStreamHost,
} from './scene/sceneStreaming';

export { sceneManagerPlugin } from './scene/scenePlugin';
export { NodeVisibility, ParticleModelUnits, ImportedScenePlugin } from './imported-scene';

// =============================================================================
// World Residency
// =============================================================================

export {
    StreamedWorld,
    StreamPlane,
    WorldPersistent,
    ExcludeFromFarProxy,
    RememberState, WorldMemory, WorldMemoryRes, type RememberStateData, type WorldMemoryData,
    WorldStreamingSource,
    WorldStreamer,
    WorldStreaming,
    DEFAULT_STREAMING_POLICY,
    type StreamingPolicy,
    type SlowStreamingPolicy,
    desiredResidency,
    distanceToCell,
    cellAt,
    cellSquare,
    manifestPlane,
    planeSecond,
    worldResidencyPlugin,
    worldResidencySystem,
    worldCellDocumentPath,
    worldResidencyReport,
    persistentEntityRows,
    stableEntityId,
    partitionWorld,
    cutWorld,
    prefabRootOf,
    resolvePrefabRoots,
    cellDocumentPath,
    worldManifestPath,
    registryEntityFields,
    WORLD_DIR,
    farProxySettings, farProxySurfaces, createFarProxySurfaceReader, farProxyPath, farProxyMeshPath, farProxySceneName, groupFarProxy, assembleFarProxies, deferFarProxies,
    createFarProxyBuilder,
    type FarProxySettings, type FarProxySurface, type FarProxySkip, type FarProxyPart, type FarProxyGroup, type FarProxyHost,
    type AssembledFarProxy,
    type StreamedWorldData,
    type WorldStreamingSourceData,
    type WorldCell,
    type WorldManifest,
    type ResidencySource,
    type ResidencyDecision,
    type CellResidency,
    type WorldStreamHost,
    type WorldStreamerStatus,
    type WorldResidencyReport,
    type PartitionOptions,
    type PartitionedCell,
    type PrefabRoot,
    type WorldPartition,
    type CutWorld,
    ProceduralChunks, ProceduralChunksRes, chunksOf, streamingSourcesOf, previewViewpoint,
    type ChunkLayer, type ChunkSource, type ChunkState, type ChunkLayerStatus,
} from './residency/index';

export {
    SceneOrigins,
    enableSceneOrigins,
    sceneOriginsEnabled,
    recordSceneOrigins,
    sceneOriginOf,
} from './scene/sceneOrigins';

export {
    transitionTo,
    type TransitionConfig,
} from './scene/sceneTransition';

// =============================================================================
// Prefab
// =============================================================================

export {
    instantiatePrefab,
    type PrefabData,
    type PrefabEntityData,
    type PrefabOverride,
    type NestedPrefabRef,
    type InstantiatePrefabOptions,
    type InstantiatePrefabResult,
} from './prefab';

export {
    flattenPrefab,
    applyOverrides,
    bucketOverridesByEntity,
    remapComponentEntityRefs,
    cloneComponents,
    cloneComponentData,
    cloneMetadata,
    collectNestedPrefabPaths,
    preloadNestedPrefabs,
    capturePrefabSource,
    createPrefabSourceLoader,
    PrefabSourceUnavailable,
    type PrefabSource,
    migratePrefabData,
    PREFAB_FORMAT_VERSION,
    diffAgainstSource,
    applyOverridesToSource,
    validateOverrides,
    validatePrefab,
    expandInstance,
    collapseInstance,
    expandEntry,
    collapseEntry,
    preparePrefabEntryCollapse,
    rebuildChildren,
    extractPrefab,
    applyDeltaToSource,
    buildVariant,
    collectExternalEntityRefs,
    type PrefabEntityId,
    type ProcessedEntity,
    type FlattenContext,
    type FlattenResult,
    type ComponentData as PrefabComponentData,
    type MigrationResult,
    type DiffOptions,
    type ValidateResult,
    type StaleOverride,
    type PrefabDiagnostic,
    type PrefabDiagnosticSeverity,
    type ValidatePrefabOptions,
    type AddedEntity,
    type PrefabInstanceDelta,
    type PrefabInstanceEntry,
    type SyncPrefabResolver,
    type ExtractEntity,
    type SourceDelta,
    type ExternalEntityRef,
} from './prefab/index';

export { Prefabs, PrefabServer, PrefabsPlugin, prefabsPlugin, type SpawnOverride, type PreparedSpawnable } from './prefab/prefabServer';
export { Breakable, BreakablePlugin, breakablePlugin, Broke, burstVelocity, setBodyPusher, type BreakableData, type BodyPusher, type BrokePayload } from './breakable/breakable';

// =============================================================================
// Runtime Loader
// =============================================================================

export type { RuntimeProjectSettings } from './runtime/projectSettings';
export {
    loadRuntimeScene,
    createRuntimeSceneConfig,
    initRuntime,
    sceneUsesI18n,
    sceneUsesPhysics,
    sceneUses3DPhysics,
    type RuntimeAssetSource,
    type LoadRuntimeSceneOptions,
    type RuntimeInitConfig,
} from './runtime/runtimeLoader';

// The packaged-realm assembly (WeChat, native) + the game.config.json contract the
// export pipeline writes and every runtime reads.
export {
    loadPackagedAssetIndex,
    loadPackagedScenes,
    indexPackagedManifest,
    catalogFromManifest,
    createPackagedAssetSource,
    applyAssetRefResolvers,
    registerPackagedSideModules,
    packagedAppOptions,
    applyPackagedRenderDemand,
    startPackagedRendering,
    packagedRuntimeInit,
    glContextAttributes,
    type PackagedAssetIndex,
    type PackagedAssetSourceOptions,
    type PackagedGameConfig,
} from './runtime/packagedRuntime';
export { loadWork, setLoadWork, type LoadWork, type LoadWorkProgress } from './runtime/loadWork';
export {
    worldSnapshot,
    inspectableTypes,
    translateAssetHandles,
    type WorldSnapshot,
    type WorldSnapshotOptions,
    type SnapshotEntity,
    type SnapshotComponent,
} from './runtime/worldSnapshot';
export { startDebugChannel } from './runtime/debugChannelHook';
export {
    DEBUG_CHANNEL_PROTOCOL,
    type DebugChannelConfig,
    type DebugControl,
    type DebugChannelMessage,
    type DebugChannelQuery,
} from './runtime/debugChannelProtocol';

// =============================================================================
// Preview
// =============================================================================


// =============================================================================
// Animation
// =============================================================================

export {
    Tween,
    TweenAPI,
    TweenHandle,
    EasingType,
    TweenTarget,
    TweenState,
    LoopMode,
    ValueTweenHandle,
    SpriteAnimator,
    SpriteAnimation,
    SpriteAnimationAPI,
    Animator,
    AnimatorController,
    AnimatorControllerAPI,
    registerAnimatorController,
    getRegisteredAnimatorController,
    clearAnimatorControllerStore,
    evaluateAnimatorTransitions,
    resolveParams,
    selectBlendClip,
    motionOf,
    selectBlendStop,
    blend1DPair,
    blend2DWeights,
    dominantBlendPoint,
    MotionRegistry,
    blend1DMotionDriver,
    blend2DMotionDriver,
    isBlend1D,
    isBlend2D,
    spriteMotionDriver,
    SPRITE_MOTION,
    SPINE_MOTION,
    type AnimatorWindow,
    type AnimatorDebugView,
    type AnimatorMotion,
    type AnimatorClipMotion,
    type AnimatorBlend1DMotion,
    type AnimatorBlend2DMotion,
    type AnimatorBlendPoint,
    type AnimatorBlendStop,
    type MotionContext,
    type MotionDriver,
    type MotionSpan,
    type MotionEvent,
    type MotionWindow,
    type RootMotionDelta,
    AnimatorEvent,
    type AnimatorEventPayload,
    type AnimatorEventSink,
    AnimatorRootMotion,
    type AnimatorRootMotionData,
    type AnimatorData,
    type AnimatorBlend1D,
    type AnimatorBlendThreshold,
    type AnimatorSpineMotion,
    type SpineAnimationDriver,
    type AnimatorParam,
    type AnimatorParamType,
    type AnimatorCondition,
    type AnimatorTransition,
    type AnimatorState,
    type AnimatorControllerDef,
    type AnimatorParamValues,
    type AnimatorEvalResult,
    evaluateAnimatorPath,
    enterStatePath,
    leafStateOf,
    animatorLayerCount,
    animatorLayer,
    animatorScopes,
    layerState,
    setLayerState,
    ANIMATOR_FORMAT_VERSION,
    migrateAnimatorController,
    MaskReach,
    solveAnimatorIK,
    parseAvatar,
    emptyAvatar,
    avatarResolver,
    travelRatio,
    AVATAR_FORMAT_VERSION,
    overlayPose,
    addPoseOver,
    STATE_PATH_SEP,
    type AnimatorSubMachine,
    type AnimatorScope,
    type AnimatorLayer,
    type AnimatorLayerBlend,
    type AnimatorMask,
    type AnimatorIK,
    type GroundContext,
    type GroundHit,
    type GroundProbe,
    type AnimatorIKKind,
    type AnimatorAvatar,
    type JointResolver,
    type AnimatorMigration,
    type LayerReach,
    type AnimatorPathEvalResult,
    emptyAnimatorController,
    animatorEdges,
    addAnimatorState,
    removeAnimatorState,
    moveAnimatorState,
    renameAnimatorState,
    setAnimatorInitial,
    setAnimatorStateClip,
    setAnimatorStateMotion,
    setAnimatorStateProps,
    addAnimatorTransition,
    removeAnimatorTransition,
    updateAnimatorTransition,
    setAnimatorConditions,
    addAnimatorLayer,
    removeAnimatorLayer,
    updateAnimatorLayer,
    moveAnimatorLayer,
    addAnimatorIK,
    removeAnimatorIK,
    updateAnimatorIK,
    addAnimatorParam,
    removeAnimatorParam,
    updateAnimatorParam,
    type AnimatorEdge,
    AnimationPlugin,
    animationPlugin,
    type TweenOptions,
    type BezierPoints,
    type SpriteAnimatorData,
    type SpriteAnimClip,
    type SpriteAnimFrame,
    type SpriteAnimEvent,
    type SpriteAnimEventHandler,
    parseAnimClipData,
    parseAnimClipAsset,
    serializeAnimClip,
    createAnimClip,
    createAnimClipFromTextures,
    extractAnimClipTexturePaths,
    animClipSheetCols,
    animClipSheetRows,
    animClipCellRect,
    animClipCellUv,
    animClipDrivesPivot,
    animClipDrivesSize,
    animClipFramePivot,
    animClipFrameSize,
    ANIM_CLIP_FORMAT_VERSION,
    DEFAULT_ANIM_CLIP_PIVOT,
    type AnimClipAssetData,
    type AnimClipFrameData,
    type AnimClipSheetData,
    type AnimClipEventData,
    type AnimClipPivotData,
    type AnimClipVec2,
    type AnimClipSizing,
    TweenGroup,
    TweenSequence,
    type Completable,
    type TweenFactory,
    GripPose,
    registerGripPose,
    gripPose,
    gripPoseNames,
    gripPoseStatus,
    gripPoseByJoint,
    gripPoseFromJson,
    gripHandJoints,
    GripSurface,
    GripSurfaceShape,
    gripSurfaceLines,
    type GripSurfaceData,
    type GripJoint,
    type GripPoseData,
    type GripPoseDef,
    type GripFinger,
    type GripThumb,
    type GripHandStatus,
    GripProfile,
    GripHolder,
    GripHand,
    GripPlacement,
    GripMirror,
    releaseGripHolds,
    registerFingerPose,
    fingerPose,
    captureFingerPose,
    gripHolderStatus,
    slerpQuat,
    type GripProfileData,
    type GripHolderData,
    type FingerPoseDef,
} from './animation';

// =============================================================================
// Sprite libraries: named pictures, drawn by a category and a label
// =============================================================================

export {
    SpriteResolver, installSpriteResolver, loadSpriteLibrary, releaseSpriteLibrary, releaseSpriteLibraries, spriteLibraryPicture, parseSpriteLibrary, spriteLibraryLabel,
    type SpriteResolverData, type LibraryPicture, type SpriteLibraryData, type SpriteLibraryCategory, type SpriteLibraryLabel,
} from './spritelib';

// =============================================================================
// Surfaces: what a touched point is made of
// =============================================================================

export {
    SurfaceMaterial, groundSurfaceAt, loadPhysicalMaterial, preloadSurfaces, registerSurfaceResolver, resolveMaterialRef, parsePhysicalMaterial,
    type GroundSurface, type SurfaceMaterialData, type SurfaceResolver, type PhysicalMaterialData, playSurfaceSound, type SurfaceSoundKind,
    SurfaceImpact, type SurfaceImpactData, playSurfaceEffect, playMaterialEffect, playSurfaceImpact, type SurfaceEffectKind, type ImpactHit,
} from './surface';

// =============================================================================
// Audio
// =============================================================================

export {
    Audio,
    AudioAPI,
    type AudioBufferStats,
    AudioPlugin,
    audioPlugin,
    AudioSource,
    SoundEventSource,
    triggerSoundEventSource,
    stopSoundEventSource,
    type SoundEventSourceData,
    AudioListener,
    AudioBus,
    AudioMixer,
    BUILTIN_AUDIO_BUSES,
    builtinBusVolume,
    AudioPool,
    parseBusEffects,
    parseAudioProjectConfig,
    parseSoundEvent,
    SoundEventSelector,
    SoundEvents,
    SoundEventPlayback,
    type SoundEventEmitter,
    type SoundEventHandle,
    type SoundEventStatus,
    type SoundEventRejection,
    type SoundEventStats,
    type SoundEventAsset,
    type SoundEventClip,
    type SoundEventMode,
    type SoundEventSelection,
    type SoundEventVariantShare,
    type SoundEventSelectionResult,
    applyAudioProjectConfig,
    type AudioProjectConfig,
    type AudioLoadType,
    type AudioBusDecl,
    type BusEffectDef,
    type FilterEffectDef,
    type ReverbEffectDef,
    type CompressorEffectDef,
    type BusDuckRule,
    AttenuationModel,
    calculateAttenuation,
    calculatePanning,
    spatialDistance,
    type AudioHandle,
    type AudioBufferHandle,
    type PlayConfig,
    type PlatformAudioBackend,
    type AudioDelivery,
    type AudioBackendInitOptions,
    type AudioPluginConfig,
    type AudioBusConfig,
    type AudioMixerConfig,
    type SpatialAudioConfig,
    type AudioSourceData,
    type AudioListenerData,
    type PooledAudioNode,
} from './audio';

// =============================================================================
// Platform services (ads, share, achievements, the app's own native code)
// =============================================================================

export {
    Achievements, AchievementsAPI, createLocalAchievements,
    Ads, AdsAPI, createMockAdProvider, createTakeover,
    Identity, IdentityAPI,
    NativeChannel, type NativeChannelApi,
    ServicesPlugin, servicesPlugin,
    type AchievementProvider,
    type AdProvider, type MockAdProviderOptions, type Takeover, type TakeoverHost,
    type LoginResult,
} from './services';

// =============================================================================
// Video
// =============================================================================

export {
    VideoPlayer,
    VideoAPI,
    VideoPlugin,
    videoPlugin,
    Video,
    type VideoHandle,
    type VideoPlayOptions,
    type VideoData,
    type PlatformVideoBackend,
    type VideoStreamHandle,
    type VideoStreamOptions,
} from './video';

// =============================================================================
// Particle
// =============================================================================

export {
    Particle,
    ParticleAPI,
    ParticlePlugin,
    particlePlugin,
    EffectLifetime,
    type EffectLifetimeData,
    ParticleCollisionEvent,
    type ParticleCollisionEventPayload,
    type ParticleCollisionStats,
    type ParticleCollisionBudget,
} from './particle';

// =============================================================================
// Trail
// =============================================================================

export {
    Trail,
    TrailAPI,
    TrailPlugin,
    trailPlugin,
} from './trail';

// =============================================================================
// Spring bones
// =============================================================================

export {
    SpringBoneRes,
    SpringBoneAPI,
    type SpringBoneParticle,
    SpringBonePlugin,
    springBonePlugin,
} from './springbone';

// =============================================================================
// MeshRenderer
// =============================================================================

export {
    MeshRendererAPI,
    MeshRenderers,
    MeshRendererPlugin,
    meshRendererPlugin,
} from './render/meshRenderer';
export {
    StaticBatch, StaticBatching, StaticBatchingRes, StaticBatchPlugin, staticBatchPlugin,
    StaticBatchState, type StaticBatchData, type StaticBatchSummary,
} from './render/staticBatchPlugin';
export {
    CompositeBatch, CompositeBatching, CompositeBatchingRes, CompositeBatchPlugin, compositeBatchPlugin,
    type CompositeBatchData,
} from './render/compositeBatchPlugin';
export {
    planComposite, rootLocalMatrix, COMPOSITE_DEFAULTS,
    type CompositeLimits, type CompositePart, type CompositePlan, type CompositeChunk, type CompositeInstanceSet,
} from './render/compositeBatch';
// Terrain and Foliage are optional modules (`esengine/terrain`, `esengine/foliage` install them). Their API stays reachable from
// here: a shared chunk is side-effect-free, so what nothing uses is not bundled.
export {
    Terrain, TerrainExtent, Terrains, TerrainsRes, TerrainPlugin, terrainPlugin, NOISE_PROVIDER, type TerrainData, type TerrainStatus,
} from './terrain/terrainPlugin';
export { paintWeights } from './terrain/paint';
export { Planet, Planets, PlanetPlugin, planetPlugin, type PlanetData, type PlanetStatus } from './terrain/planetPlugin';
export { registerPlanetProvider, planetProvider, type PlanetProvider, type PlanetRegion } from './terrain/planetProvider';
export {
    FACES, direction, faceOf, levelsFor, nodeAt, nodePoint, nodeRect, selectSphereNodes, sphereNodeKey, type SphereNode, type SphereTreeParams,
} from './terrain/sphere';
export {
    Foliage, FoliageField, FoliageRes, FoliagePlugin, foliagePlugin, type FoliageData,
} from './foliage/foliagePlugin';
// Grooms are an optional module too (`esengine/groom`).
export { Groom, GroomRes, GroomResource, GroomPlugin, groomPlugin, type GroomData } from './groom/groomPlugin';
// Gaussian splats are an optional module too (`esengine/splat`).
export { GaussianSplat, GaussianSplatRes, GaussianSplatResource, GaussianSplatPlugin, gaussianSplatPlugin, type GaussianSplatData } from './splat/splatPlugin';
// Generated worlds are an optional module too (`esengine/worldgen`).
export {
    WorldGen, WorldZone, PlacedObject, ZoneShapeKind, WorldGens, WorldGenRes, WorldGenPlugin, worldGenPlugin,
    type WorldGenData, type WorldZoneData, type PlacedObjectData, type WorldGenStatus,
} from './worldgen/worldgenPlugin';
export {
    registerWorldRules, worldRules,
    type WorldRules, type BiomeDef, type BiomeCondition, type BiomeRecipe, type Recipe, type RecipeMember, type PlacementLayer,
} from './worldgen/rules';
export { WorldPlan, type Placement, type Group, type Rejection } from './worldgen/plan';
export { Zones, type ZoneDef, type ZoneShape } from './worldgen/zones';
export { PlacementDiffs, type PlacementChange, type PlacementDiffsData } from './worldgen/diffs';
// Splines and water are optional modules too (`esengine/spline`, `esengine/water`).
export {
    VoxelTerrain, VoxelTerrains, VoxelTerrainsRes, VoxelPlugin, voxelPlugin,
    type VoxelTerrainData, type VoxelTerrainStatus, type VoxelEditEvent,
} from './voxel/voxelPlugin';
export {
    VOXEL_MATERIALS, VoxelField,
    type VoxelEditOptions, type VoxelEditResult, type VoxelFieldData, type VoxelFieldOptions, type VoxelHit, type VoxelOp, type VoxelPoint, type VoxelSample, type VoxelShape, type VoxelSource,
} from './voxel/field';
export { heightVoxelSource, noiseVoxelSource, VoxelMaterial, type VoxelNoiseParams } from './voxel/source';
export { Bone2D, IK2D, BoneConstraint2D, BoneConstraintKind, type Bone2DData, type IK2DData, type BoneConstraint2DData } from './rig2d/rig2dPlugin';
export { Bakes, BakesRes, bakesOf, finish, type WorkJob, type BakeProgress } from './runtime/bakes';
export { CollisionGeometry, CollisionGeometryRes, collisionGeometryOf, type CollisionPiece } from './runtime/collisionGeometry';
export { Spline, SplinePlugin, splinePlugin, PathFollower, PathMode, PathOrient, pathPlace, type SplineData, type PathFollowerData } from './spline/splinePlugin';
export { TerrainBand2D, buildTerrainBand, type TerrainBand2DData, type TerrainBandBuild } from './spline/terrainBand2D';
export { SplineCurve, SPLINE_POINT_TYPES, type SplinePoint, type SplineNearest, type SplinePointType, type SplinePointValue } from './spline/curve';
export {
    WaterBody, WaterForm, Waters, WatersRes, WaterPlugin, waterPlugin, type WaterBodyData, type WaterSample, type WaterBreakerSample,
} from './water/waterPlugin';
export { WAVE_SET, waveFade, waveHeight, waveSlope, type WaveParams } from './water/waves';
export { WaterZone, WaterField, currentShare, type WaterZoneData, type FieldSample } from './water/zone';
export { buildOceanMesh, oceanReach, oceanSnap } from './water/waterMesh';
export {
    Waterfall, WaterfallAnchor, buildWaterfall, waterfallAnchorPoint, waterfallFlight, waterfallHeading,
    type WaterfallAnchorData, type WaterfallData, type WaterfallLanding, type WaterfallLip,
} from './water/waterfall';
export { WATERFALL_SHADER_TEMPLATE } from './water/waterfallShader';
export { polygonSdf, shoreDamp, type Point2 } from './water/shore';
export { findBasins, drainPath, type Basin, type BasinMap, type BasinOptions } from './water/basins';
export {
    scatterCell, buildGrassMesh, buildInstancedMesh, buildBillboardMesh, rng,
    type Plant, type Ground, type ScatterParams, type BladeParams, type CardRect,
} from './foliage/builder';
export {
    erodeHeightfield, erosionJob, heightfieldFromPixels, HeightmapFormat, proceduralHeightfield, sampleHeight, terrainNormal,
    type Eroded, type ErosionParams, type Heightfield, type ProceduralParams,
} from './terrain/heightfield';
export { FieldSource, NoiseSource, ModifiedSource, flattenModifier, noised, type LayerWeights, type NoiseParams, type Splat, type TerrainRegionOptions, type TerrainRegionSamples, type TerrainSource, type TerrainModifier } from './terrain/source';
export { TiledSource, parseTerrainTiles, TERRAIN_TILE_BUDGET, type TerrainTilesDocument, type TerrainTileEntry, type TerrainTileStats, type TerrainImage } from './terrain/tiles';
export { packLayers, parseTerrainLayer, TerrainLayerAssetLoader, type LayerImage, type LayerSource, type PackedLayers, type TerrainLayerDef } from './terrain/layers';
export { boxDistance, levelRange, nodeKey, parentOf, selectNodes, type QuadtreeParams, type TerrainNode } from './terrain/quadtree';
export { makePage, PageTable, PAGE_SIDE, PAGE_TEXELS, PATCH_CELLS, type Page, type PageImage } from './terrain/pages';
export { buildPatchMesh } from './terrain/patch';
export {
    noiseProvider, ProviderSource, registerTerrainProvider, terrainProvider, TerrainUnavailable,
    type TerrainProvider, type TerrainRegion, type TerrainSamples,
} from './terrain/provider';
export {
    mergeMeshes, planStaticBatches, STATIC_BATCH_DEFAULTS,
    channelSignature as staticBatchLayout, layoutRefusal as staticBatchLayoutRefusal, staticBatchKey,
    type StaticBatchState as StaticBatchDrawState,
    type StaticBatchGroup, type StaticBatchLimits, type StaticBatchRefusal, type StaticBatchReport,
} from './render/staticBatch';
export {
    TextureStreamingPlugin, textureStreamingPlugin, TextureStreaming, TextureStreamingRes, TEXTURE_STREAMING_DEFAULTS,
    planStreaming, streamTargetEdge, streamedBytes,
    type StreamedTexture, type StreamMove, type TextureStreamingOptions,
} from './render/textureStreaming';
export {
    ImpostorPlugin, impostorPlugin, ImpostorAtlases, ImpostorAtlasesRes, IMPOSTOR_BAKE_LAYER,
    impostorEncode, impostorDecode, impostorFrameDirection, impostorPictureUp, impostorKindKey,
} from './render/impostor';
export { drawBudgetReport, type DrawBudgetReport, type DrawPass, type DrawPassShare } from './render/drawBudget';

// =============================================================================
// Tilemap
// =============================================================================


// =============================================================================
// Physics types (the plugin + config surface; simulation lives in the package)
// =============================================================================

export type {
    PhysicsWasmModule,
    PhysicsModuleFactory,
    Physics2DPluginConfig,
    Physics2DEventsData,
    CollisionEnterEvent,
    CollisionHitEvent,
    SensorEvent,
} from './physics';

// =============================================================================
// AI — Navigation (a grid for cells, a polygon mesh for geometry)
// =============================================================================


// =============================================================================
// AI — State machines (pure-TS interpreter, .esfsm data + named registry)
// =============================================================================


// =============================================================================
// AI — Behavior trees (pure-TS interpreter, .esbt data + shared registry)
// =============================================================================


// =============================================================================
// Script graph — the `.esgraph` authoring form: events, an exec wire, data wires
// =============================================================================


// =============================================================================
// AI — Perception (sight/FOV sensing into a Perception component)
// =============================================================================


// =============================================================================
// Gameplay — the NAMES authored content reaches it by; the runtime is
// `esengine/gameplay`. From their own module rather than from './gameplay',
// which would put the components and the solver back.
// =============================================================================

export {
    TPC_SPEED,
    TPC_GROUNDED,
    TPC_JUMP,
    TPC_DODGE,
    TPC_ATTACK,
    TPC_SPRINT,
    TPC_STAGGER,
    DODGE_KEY,
    ATTACK_KEY,
    LOCK_KEY,
    COMBAT_ATTACK_START,
    COMBAT_HIT,
    COMBAT_ATTACK_END,
    COMBAT_ATTACK_ACTIVE,
    COMBAT_COMBO_WINDOW,
    COMBAT_INVULNERABLE,
} from './gameplay/vocabulary';

/** What a game says about its own run, for the observation seam a packaged game
 *  already has. Core rather than `esengine/gameplay`: every host reads it. */
export { Playthrough, type PlaythroughData, type PlaythroughValue } from './runtime/playthrough';

// =============================================================================
// Timeline (Sequencer)
// =============================================================================

export {
    TimelinePlugin,
    timelinePlugin,
    timelineSignalType,
    type TimelineSignalEventData,
    parseTimelineAsset,
    Timeline,
    TimelineAPI,
    TimelinePlayer,
    TIMELINE_MOTION,
    createTimelineMotionDriver,
    type TimelinePlayerData,
} from './timeline';
// Authoring + pure-TS evaluation surface for the editor Sequencer.
export {
    sampleTimeline, sampleTimelineInWorld, evaluateChannel, applyWrapMode,
    serializeTimelineAsset, serializeTimelineToJson, resolveChildEntity, parseAnimationClip,
    TrackType, InterpType, WrapMode, TIMELINE_FORMAT_VERSION, playableTimeline,
    sampleTimelineSpriteFrames, projectTimelineSpriteFrame, type TimelineSpriteFrame, type TimelineFrameImage,
    isRootPlacementChannel, sampleRootPlacement, createRootPlacement,
    playheadRuns, runCrosses, collectCustomEvents, collectSignals, TimelineEvent, TimelinePlayback, TimeDilation, sampleAnimationTracks, animationClipWeights, extrapolatedTime, forgetAnimationRests, rootPlacementAt, TimelineAudioVoices, audioClipGain, TimelineSpawns, spawnClipActive, type TimelineSpawner, type PreparedTimelineSpawn, timelineShakenPOV, TIMELINE_VIEW_SHAKE, type TimelineShakeDeps, resolveTimelinePath, isBoundPath, splitBoundPath,
    type RootPlacement, type PlayheadRun, type TimelineSignal, type TimelineEventPayload, type TimelinePlaybackPayload,
    type CustomEvent, type CustomEventTrack,
    type SampleWorld, type SampleDeps, type SampleOptions,
    type TimelineAsset, type Track, type PropertyTrack, type PropertyChannel, type Keyframe,
    type SpriteAnimTrack, type AudioTrack, type ActivationTrack, type SpineTrack, type AnimFramesTrack,
    type CameraClip, type CameraTrack, type SequenceClip, type SequenceTrack, type AnimationTrack, type AnimationClipItem, type AnimationExtrapolation, type AnimationTrackBlend, type SpawnClip, type SpawnTrack, type CameraShakeItem, type CameraShakeTrack,
    MAX_SEQUENCE_DEPTH, collectSequenceLayers, wouldNestCycle, resolveShot, resolveActiveShot,
    type SequenceLayer, type SequenceLookup, type ShotState, type ActiveShot,
} from './timeline';

// =============================================================================
// Gameplay AI — the VERB VOCABULARY only; the runtimes are `esengine/ai`. From
// their own modules rather than from './ai', which would put those back.
// =============================================================================

export {
    aiRegistry,
    registerAction,
    registerCondition,
    registerValue,
    noInput,
    type AiContext,
} from './ai/fsm/AiContext';

export {
    AiRegistry,
    invokeAction,
    type AiAction,
    type AiCondition,
    parseActionArg,
    formatActionArg,
    type AiParamDef,
    type AiParamValue,
    type AiParams,
    type AiActionSpec,
    type AiActionInput,
    type AiOutputDef,
    type AiOutputs,
    type AiValueSpec,
} from './ai/fsm/registry';

export {
    Blackboard,
    evalGuard,
    evalGuards,
} from './ai/fsm/Blackboard';

export type { CompareOp, BlackboardGuard } from './ai/fsm/types';

