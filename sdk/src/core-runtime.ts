// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    core-runtime.ts
 * @brief   ECS runtime surface: types, components, world, app, systems,
 *          queries, events, commands, resources, input, env.
 *
 * Re-exported wholesale by `core.ts`. External consumers should import
 * from `esengine` (the package root), not from this file directly.
 */

// =============================================================================
// Defaults
// =============================================================================

export {
    DEFAULT_DESIGN_WIDTH,
    DEFAULT_DESIGN_HEIGHT,
    DEFAULT_PIXELS_PER_UNIT,
    DEFAULT_TEXT_CANVAS_SIZE,
    DEFAULT_SPRITE_SIZE,
    DEFAULT_FONT_FAMILY,
    DEFAULT_FONT_SIZE,
    DEFAULT_LINE_HEIGHT,
    DEFAULT_MAX_DELTA_TIME,
    DEFAULT_FALLBACK_DT,
    DEFAULT_GRAVITY,
    DEFAULT_FIXED_TIMESTEP,
    DEFAULT_SPINE_SKIN,
} from './defaults';

// =============================================================================
// Types
// =============================================================================

export {
    type Entity,
    INVALID_ENTITY,
    type TextureHandle,
    INVALID_TEXTURE,
    type FontHandle,
    INVALID_FONT,
    INVALID_MATERIAL,
    type Vec2,
    type Vec3,
    type Vec4,
    type Color,
    type Quat,
    vec2,
    vec3,
    vec4,
    color,
    quat,
} from './types';

// =============================================================================
// Components
// =============================================================================

export {
    defineComponent,
    defineTag,
    isBuiltinComponent,
    getComponentDefaults,
    getUserComponent,
    clearUserComponents,
    unregisterComponent,
    registerComponent,
    getComponent,
    getComponentFieldMeta,
    getReplicatedFields,
    getComponentRegistry,
    getUserComponents,
    getUserComponentFingerprint,
    enumOptions,
    type ComponentDef,
    type BuiltinComponentDef,
    type AnyComponentDef,
    type ComponentData,
    type ComponentMetadata,
    type FieldMeta,
    // The three shapes ComponentMetadata is BUILT from. Exported because a project
    // that declares one has to name them, and a frozen signature may only name
    // types a creator can spell.
    type AssetRef,
    type AssetFieldMeta,
    type SkeletalFieldMeta,
    Transform,
    LocalTransform,
    WorldTransform,
    Sprite,
    ShapeRenderer,
    ShapeType,
    Light,
    LightType,
    SpriteMaskInteraction,
    SpriteDrawMode,
    ShadowCaster2D,
    Emitter2D,
    GlobalIllumination2D,
    LightProbeVolume,
    type LightProbeVolumeData,
    Occluder,
    type OccluderData,
    ReflectionProbe,
    type ReflectionProbeData,
    PlanarReflection,
    type PlanarReflectionData,
    ReflectionAxis, ReflectionQuality, ReflectionUpdate,
    SortingGroup,
    GroupOpacity,
    SpriteMask,
    TrailRenderer,
    SpringBone,
    SpringBoneCollider,
    Billboard,
    type BillboardData,
    BillboardMode,
    Impostor,
    type ImpostorData,
    MeshRenderer,
    type MeshRendererData,
    type MeshRendererGeometry,
    Camera,
    Canvas,
    Velocity,
    Parent,
    Children,
    BitmapText,
    SpineAnimation,
    DragonBonesAnimation,
    Name,
    Disabled,
    RuntimeOnly,
    SceneOwner,
    Marker,
    ProjectionType,
    ClearFlags,
    ScaleMode,
    type TransformData,
    type LocalTransformData,
    type WorldTransformData,
    type SpriteData,
    type ShapeRendererData,
    type LightData,
    type ShadowCaster2DData,
    type Emitter2DData,
    type GlobalIllumination2DData,
    type SortingGroupData,
    type GroupOpacityData,
    type SpriteMaskData,
    type CameraData,
    type CanvasData,
    type VelocityData,
    type ParentData,
    type ChildrenData,
    type BitmapTextData,
    type TrailRendererData,
    type SpringBoneData,
    type SpringBoneColliderData,
    type SpineAnimationData,
    type DragonBonesAnimationData,
    type RigidBody2DData,
    type BoxCollider2DData,
    type CircleCollider2DData,
    type CapsuleCollider2DData,
    type NameData,
    type SceneOwnerData,
    type MarkerData,
    ParticleEmitter,
    EmitterShape,
    SimulationSpace,
    SubEmitterTrigger,
    ParticleEasing,
    ParticleCollisionMode,
    ParticleCollisionFallback,
    ParticleRenderMode,
    type ParticleEmitterData,
    ParticleForceField,
    ParticleCollider,
    ParticleColliderShape,
    type ParticleColliderData,
    ForceFieldType,
    type ParticleForceFieldData,
    PostProcessVolume,
    type PostProcessVolumeData,
    Weather,
    type WeatherData,
    TimeOfDay,
    type TimeOfDayData,
} from './ecs/component';

export {
    RigidBody2D,
    BoxCollider2D,
    CircleCollider2D,
    CapsuleCollider2D,
    SegmentCollider2D,
    PolygonCollider2D,
    ChainCollider2D,
    OneWayPlatform2D,
    HingeJoint2D,
    DistanceJoint2D,
    SliderJoint2D,
    FixedJoint2D,
    WheelJoint2D,
    MotorJoint2D,
    BodyType,
} from './physics/PhysicsComponents';

export {
    CharacterController2D,
    type CharacterController2DData,
    CharacterDynamicBodies,
} from './physics/CharacterController2D';
export { PlatformerController2D, type PlatformerController2DData } from './physics/PlatformerController2D';
export { readPixelsPerUnit } from './physics/pixelsPerUnit';

export {
    readCollider2DShapes,
    shapeOffset,
    shapeCenter,
    collider2DOutline,
    CAPSULE_ARC_SEGMENTS,
    MIN_CHAIN_POINTS,
    type Collider2DShape,
    type Collider2DInstance,
    type Collider2DOutline,
} from './physics/ColliderShape2D';

export {
    computePolygonHull,
    MAX_POLYGON_VERTICES,
    MIN_POLYGON_VERTICES,
} from './physics/polygonHull2D';

export {
    decomposePolygon2D,
    type PolygonDecomposition,
} from './physics/polygonDecompose2D';

export {
    RigidBody3D,
    BoxCollider3D,
    SphereCollider3D,
    CapsuleCollider3D,
    MeshCollider3D,
    ConvexCollider3D,
    CharacterController3D,
    type RigidBody3DData,
    type BoxCollider3DData,
    type SphereCollider3DData,
    type CapsuleCollider3DData,
    type MeshCollider3DData,
    type ConvexCollider3DData,
    type CharacterController3DData,
} from './physics3d/Physics3DComponents';

export {
    PointJoint3D,
    HingeJoint3D,
    SliderJoint3D,
    DistanceJoint3D,
    FixedJoint3D,
    SwingTwistJoint3D, SixDOFJoint3D, JointMotion3D, joint3DSettingsError,
    type PointJoint3DData,
    type HingeJoint3DData,
    type SliderJoint3DData,
    type DistanceJoint3DData,
    type FixedJoint3DData,
    type SwingTwistJoint3DData, type SixDOFJoint3DData,
    readJoint3D,
    type Joint3DShape,
} from './physics3d/Physics3DJoints';
export {
    Ragdoll, RagdollJoint, RagdollProfile, RagdollFacing, ragdollPlan, classifyBone, BONE_LIMITS,
    type RagdollData, type RagdollJointData, type RagdollPlan, type BoneClass,
} from './physics3d/ragdoll';

export {
    Physics3DDebugDraw,
    drawPhysics3DDebug,
    type Physics3DDebugDrawConfig,
} from './physics3d/Physics3DDebugDraw';

export {
    readCollider3DShapes,
    collider3DWireframe,
    placeCollider3DWireframe,
    rotateVec3ByQuat,
    COLLIDER3D_RING_SEGMENTS,
    type Collider3DShape,
    type Collider3DInstance,
    type Collider3DComponent,
} from './physics3d/ColliderShape3D';

// =============================================================================
// Resources
// =============================================================================

export {
    defineResource,
    Res,
    ResMut,
    Time,
    type ResourceDef,
    type ResDescriptor,
    type ResMutDescriptor,
    type ResMutInstance,
    type TimeData,
} from './ecs/resource';

export { Storage } from './util/storage';
export { Scores } from './services/scores';

// =============================================================================
// Input
// =============================================================================

export {
    Input,
    InputState,
    InputPlugin,
    inputPlugin,
    inputEventCallbacks,
    GamepadButton,
    GamepadAxis,
    XRButton,
    XRAxis,
    xrPadIndex,
    isXRPadIndex,
    type XRHandedness,
    type TouchPoint,
} from './input/input';

export { framebufferToPointer } from './input/pointerProjection';

export type { GamepadSnapshot } from './platform/types';

export {
    InputRouter,
    inputRouter,
    type InputHandler,
    type Modifiers,
} from './input/inputRouter';

export { GestureDetector, type SwipeDirection } from './input/gesture';

// =============================================================================
// Input Map (named actions bound to keys, buttons and axes)
// =============================================================================

export {
    defineInputMap,
    loadInputMapAsset,
    parseInputMapAsset,
    InputMap,
    Key,
    MouseButton,
    GpButton,
    GpAxis,
    Keys1D,
    Keys2D,
    Stick,
    XrButton,
    XrStick,
    Virtual,
    Button,
    Axis1D,
    Axis2D,
    type Binding,
    type ActionDef,
    type ActionType,
    type InputMapAsset,
    type ListenOptions,
} from './input/inputMap';

// =============================================================================
// Query
// =============================================================================

export {
    Query,
    Mut,
    Added,
    Changed,
    Removed,
    With,
    Without,
    And,
    Or,
    Not,
    QueryInstance,
    RemovedQueryInstance,
    type FilterExpr,
    type QueryArg,
    type QueryBuilder,
    type QueryDescriptor,
    type QueryResult,
    // What QueryResult is spelled with — computed, never supplied, but a frozen
    // signature may only name types a reader can look up.
    type ComponentsData,
    type UnwrapQueryArg,
    type MutWrapper,
    type AddedWrapper,
    type ChangedWrapper,
    type RemovedQueryDescriptor,
} from './ecs/query';

// =============================================================================
// Events
// =============================================================================

export {
    defineEvent,
    EventWriter,
    EventReader,
    EventRegistry,
    EventWriterInstance,
    EventReaderInstance,
    type EventDef,
    type EventWriterDescriptor,
    type EventReaderDescriptor,
} from './ecs/event';

// The per-entity, string-named channel (the other half of the story above:
// `defineEvent` is the global typed bus, this is "what happened to THIS
// entity"). `ui/` re-exports the same objects as UIEventQueue / UIEvents.
export {
    EntityEventQueue,
    EntityEvents,
    type EntityEvent,
    type EntityEventHandler,
    type EntityEventObservation,
} from './ecs/entityEvents';

// Authored event → action wiring (the data form of `events.on(e, 'click', …)`).
export {
    EventBinding,
    eventBindingPlugin,
    EventBindingPlugin,
    resolveBindingTarget,
    type EventBindingRow,
    type EventBindingData,
} from './eventBinding';

// =============================================================================
// Commands
// =============================================================================

export {
    Commands,
    CommandsInstance,
    EntityCommands,
    type CommandsDescriptor,
} from './ecs/commands';

// =============================================================================
// Speculation (a gameplay step that can be taken back)
// =============================================================================

export {
    Speculation,
    SpeculationInstance,
    replay,
    type SpeculationOutcome,
    type ReplayReport,
} from './ecs/speculation';

// =============================================================================
// Transactions (editor undo/redo)
// =============================================================================

export {
    Transaction,
    TransactionManager,
    type TransactionOp,
    type TransactionManagerOptions,
} from './ecs/transaction';

// =============================================================================
// System
// =============================================================================

export { registerModuleState } from './ecs/aot/moduleState';

export {
    Schedule,
    defineSystem,
    defineSystemSet,
    addSystem,
    addStartupSystem,
    addSystemToSchedule,
    addSystemSetToSchedule,
    GetWorld,
    SystemRunner,
    type GetWorldDescriptor,
    type SystemDef,
    type SystemParam,
    type SystemOptions,
    type SystemTouches,
    type SystemSet,
    type SystemSetOptions,
    type InferParam,
    type InferParams,
} from './ecs/system';

/**
 * What the schedule can say about itself: which systems' order nobody decided,
 * and how much of it is inherently sequential.
 *
 * @beta
 */
export type { Ambiguity } from './app/ambiguity';

// =============================================================================
// Behavior (per-entity scripted behavior → one ECS system)
// =============================================================================

export {
    defineBehavior,
    type BehaviorDef,
    type BehaviorContext,
} from './behavior';

// =============================================================================
// Compiled systems (AOT)
// =============================================================================

/**
 * What a build wrote beside a compiled-systems module: which twins it holds, and
 * the two digests that say what it was built against. A packaged runtime reads
 * one and hands it to `App.installCompiledSystems` (docs/REARCH_AOT.md).
 */
export type { AotManifest, AotModuleConfig, AotSystemDecl } from './ecs/aot/AotSystems';
export type { AotCallSite, AotCallArg } from './ecs/aot/AotCalls';

// =============================================================================
// World
// =============================================================================

export { World } from './ecs/world';
export { PTR_LAYOUTS } from './wasm/ptrLayouts.generated';
export type { PtrLayout } from './wasm/ptrLayouts.generated';
export { writePtrField, readPtrField } from './ecs/bridge/BuiltinBridge';

// =============================================================================
// App
// =============================================================================

export {
    App,
    addPlugin,
    captureProjectRegistrations,
    flushPendingRegistrations,
    type FrameCosts,
    type FrameTiming,
    type Plugin,
    type PluginDependency,
    type WebAppOptions,
    type RenderSurfaceSource,
} from './app/app';
export { runGameStartup, type GameStartup } from './runtime/gameStartup';
export { instantiateWasmModule } from './wasm/instantiateModule';
export { frameStatsReport, PROBE_READS_PER_LOOKUP, type FrameStatsReport } from './runtime/frameStats';
export { forwardConsole, type ConsoleLevel } from './runtime/consoleForward';

// =============================================================================
// Subsystem observability
// =============================================================================

export { SubsystemRegistry } from './app/subsystems';
export type {
    SubsystemStatus,
    SubsystemPhase,
    SubsystemActivity,
    SubsystemEvent,
} from './app/subsystems';

// The embedding contract — how a HOST instantiates the engine and hands it a
// registry — is `esengine/wasm`, not this entry. A game is written against the
// engine; only something embedding it needs to name the module.

// =============================================================================
// Environment
// =============================================================================

export {
    setEditorMode,
    isEditor,
    isRuntime,
    setPlayMode,
    isPlayMode,
    playModeOnly,
    setFxEditPreview,
    isFxEditPreview,
    fxPreviewOrPlayMode,
} from './ecs/env';

export type { RunCondition } from './app/app';

export { probeRegistrations, loadEngineModulesOf } from './hotReload';
export type { ProbedRegistrations } from './hotReload';
