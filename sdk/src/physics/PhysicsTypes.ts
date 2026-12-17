// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PhysicsTypes.ts
 * @brief   Shared 2D physics data types, kept dependency-free to avoid import cycles.
 */

import type { Entity, Vec2 } from '../types';
import type { GroundSurface } from '../surface/surface';
import { defineResource } from '../ecs/resource';

// =============================================================================
// Plugin configuration
// =============================================================================

export interface Physics2DPluginConfig {
    gravity?: Vec2;
    fixedTimestep?: number;
    subStepCount?: number;
    contactHertz?: number;
    contactDampingRatio?: number;
    contactSpeed?: number;
    collisionLayerMasks?: number[];
    /** Default true. */
    enableSleep?: boolean;
    /** Anti-tunnelling for fast bodies; default true. */
    enableContinuous?: boolean;
    /** m/s; <= 0 keeps the Box2D default. */
    restitutionThreshold?: number;
    /** <= 0 keeps the Box2D default. */
    maxLinearSpeed?: number;
}

export type ResolvedPhysics2DConfig =
    Required<Omit<Physics2DPluginConfig, 'collisionLayerMasks'>>
    & Pick<Physics2DPluginConfig, 'collisionLayerMasks'>;

// =============================================================================
// Collision events
// =============================================================================

export interface CollisionEnterEvent {
    entityA: Entity;
    entityB: Entity;
    normalX: number;
    normalY: number;
    contactX: number;
    contactY: number;
}

export interface SensorEvent {
    sensorEntity: Entity;
    visitorEntity: Entity;
}

/** An impact faster than the world's hit threshold. */
export interface CollisionHitEvent {
    entityA: Entity;
    entityB: Entity;
    pointX: number;
    pointY: number;
    normalX: number;
    normalY: number;
    /** World units/s. */
    approachSpeed: number;
}

/** @beta */
export interface Physics2DEventsData {
    collisionEnters: CollisionEnterEvent[];
    collisionExits: Array<{ entityA: Entity; entityB: Entity }>;
    collisionHits: CollisionHitEvent[];
    sensorEnters: SensorEvent[];
    sensorExits: SensorEvent[];
}

/**
 * Collision and trigger events, accumulated over a frame's fixed steps and published once per frame
 * in PostUpdate.
 *
 * @beta
 */
export const Physics2DEvents = defineResource<Physics2DEventsData>({
    collisionEnters: [],
    collisionExits: [],
    collisionHits: [],
    sensorEnters: [],
    sensorExits: []
}, 'Physics2DEvents');

// =============================================================================
// Query result shapes
// =============================================================================

export interface RaycastHit {
    entity: Entity;
    point: Vec2;
    normal: Vec2;
    fraction: number;
    /** From `SurfaceMaterial`; absent otherwise and while the material loads. */
    surface?: GroundSurface;
}

export type ShapeCastHit = RaycastHit;

/** Displacement in pixels, velocity in pixels/s. */
export interface MoverResult {
    dx: number;
    dy: number;
    velX: number;
    velY: number;
    isOnFloor: boolean;
    isOnWall: boolean;
    isOnCeiling: boolean;
    floorNormalX: number;
    floorNormalY: number;
    /** Null when airborne. */
    floorEntity: Entity | null;
    /** Dynamic bodies pressed against, normals facing the character. Absent when none. */
    hits?: { entity: Entity; normalX: number; normalY: number }[];
}

export interface MoverOptions {
    /** Platform velocity in pixels/s; excluded from the reported velocity. */
    carry?: Vec2;
    /** Passes through every one-way surface. */
    dropThrough?: boolean;
    ignoreDynamic?: boolean;
    /** A slope too steep to stand on is a wall. */
    blockSteepSlopes?: boolean;
    /** Only a grounded character can step over a ledge. */
    wasOnFloor?: boolean;
    /** Pixels. */
    stepHeight?: number;
}

export interface MassData {
    mass: number;
    inertia: number;
    centerOfMass: Vec2;
}

// =============================================================================
// WASM buffer strides
// =============================================================================

export const COLLISION_EVENT_STRIDE = 6;
/** [entityA, entityB, px, py, nx, ny, approachSpeed] */
export const HIT_EVENT_STRIDE = 7;
export const CAST_HIT_STRIDE = 6;

// =============================================================================
// Quaternion <-> Z angle (2D physics lives in XY)
// =============================================================================

export function quatToAngleZ(q: { w: number; x: number; y: number; z: number }): number {
    return Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
}

export function angleZToQuat(angle: number): { w: number; x: number; y: number; z: number } {
    const half = angle * 0.5;
    return { w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) };
}
