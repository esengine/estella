// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
export { controllerMoveInput, isControllerInputBlocked, isControllerMouseButtonDown, setControllerInputBlocked } from './controllerInput';
export {
    ThirdPersonController,
    desiredDirection,
    approachVelocity,
    facingYaw,
    shortestAngleDelta,
    turnToward,
    rootMotionVelocity,
    TPC_SPEED,
    TPC_GROUNDED,
    TPC_JUMP,
    TPC_DODGE,
    TPC_ATTACK,
    TPC_SPRINT,
    TPC_STAGGER,
    yawQuaternion,
    yawOfQuaternion,
    WORLD_BASIS,
    DODGE_KEY,
    ATTACK_KEY,
    LOCK_KEY,
    type ThirdPersonControllerData,
    type MoveBasis,
} from './ThirdPersonController';
export {
    BuildPiece, BuildSocket, BuildGhost, Builder,
    matesOf, socketsFit, composeFrame, mateFrame, groundPose, snapCandidates, snapPiece, pieceBox, pieceOf, pieceBlockers, isGround, pieceFrame, socketsOf, builtSockets, socketsNear, linkPiece, removePiece, pieceZone, pieceZoneId, footingOn,
    type BuildPieceData, type BuildSocketData, type BuildFrame, type SocketSpec, type BuiltSocket, type BuildSnap, type BuildAim, type BuildAimOptions, type BuilderOptions, type BuildZones, type BuildZone, type BuildFooting, type BuildQueries,
} from './building';
export {
    BuildCatalog, BuildServer, BuildClient,
    type BuildCatalogEntry, type BuildServerLink, type BuildClientLink, type BuildServerOptions, type BuildPlacement, type BuildVerdict, type BuildRefusal,
} from './buildAuthority';
export { keepPieceZones } from './pieceZones';
export { PathTraffic, PathTrafficAPI, samplePath, type TrafficPathOptions, type TrafficKindOptions } from './pathTraffic';
export {
    stepMovement, moveModeOf, restingMemory, swimTarget,
    type MoveMode, type MoveIntent, type MoveEnvironment, type MoveTuning, type MoveMemory, type MoveResult,
} from './movement';
export { setWaterQuery, waterAt, type WaterAtPoint, type WaterQuery } from '../runtime/waterAt';
export { setGravityField, gravityAt, type GravityAt, type GravityField } from '../physics3d/gravityField';

export {
    FirstPersonController, FirstPersonViewModel, lookAfter, walkDirection, crouchAfter, yawRotation, pitchRotation,
    type FirstPersonControllerData, type FirstPersonViewModelData,
} from './FirstPersonController';

export {
    ThirdPersonCamera,
    orbitOffset,
    cameraGroundBasis,
    dampFactor,
    clampPitch,
    thirdPersonFraming,
    blendFraming,
    type ThirdPersonCameraData,
    type ThirdPersonView,
    type ThirdPersonFraming,
} from './ThirdPersonCamera';

export {
    Hunter,
    decideHunterState,
    huntTargets,
    staggerHunter,
    hunterStrikeWindow,
    type HunterData,
    type HunterPhase,
    type HunterState,
    type HunterSituation,
} from './Hunter';

export {
    Health,
    Damage,
    applyDamage,
    tickHealth,
    restoreToFull,
    type HealthData,
    type DamagePayload,
    type DamageOutcome,
} from './Health';

export {
    Stamina,
    canSpendStamina,
    spendStamina,
    regenerateStamina,
    type StaminaData,
} from './Stamina';

export {
    MeleeAttack,
    MeleeAttacks,
    resolveMeleeHits,
    sweepMeleeWindows,
    COMBAT_ATTACK_START,
    COMBAT_HIT,
    COMBAT_ATTACK_END,
    COMBAT_ATTACK_ACTIVE,
    COMBAT_COMBO_WINDOW,
    COMBAT_INVULNERABLE,
    type MeleeAttackData,
    type MeleeOverlapQuery,
    type MeleeWindowSource,
} from './MeleeAttack';

export {
    GameplayPlugin,
    gameplayPlugin,
    thirdPersonSprintState,
    requestMotion,
    observeMotion,
    updateCameras,
    pickLockTarget,
} from './GameplayPlugin';

export {
    gridCellAt,
    gridCellCentre,
    snapToGrid,
    snapFootprint,
    checkPlacement,
    type PlacementGrid,
    type GridCell,
    type PlacementRect,
    type SnappedFootprint,
    type PlacementProbes,
    type PlacementCheck,
} from './placement';

export {
    nearestEntities,
    visitNearbyEntities,
    nearestMarkers,
    type NearEntity,
    type NearestOptions,
} from './nearest';
