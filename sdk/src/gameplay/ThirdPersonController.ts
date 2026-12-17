// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ThirdPersonController.ts
 * @brief   Input to a walking character, and its real motion back out to its animator.
 *
 * The animator gets the physics world's resulting motion, not the request: a character shoving a wall has a full
 * stick and no motion, and must not run on the spot. It solves no collision, owns no gravity and names no clip.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import { shortestAngleDelta } from '../math/scalar';
import type { Entity } from '../types';
import type { Vec3 } from '../types';

// These names live on `esengine` for authored content; the runtime does not.
export {
    TPC_SPEED, TPC_GROUNDED, TPC_JUMP, TPC_DODGE, TPC_ATTACK, TPC_SPRINT, TPC_STAGGER, DODGE_KEY, ATTACK_KEY, LOCK_KEY,
} from './vocabulary';

/** The fields of the `ThirdPersonController` component. @experimental */
export interface ThirdPersonControllerData {
    /** World units per second. */
    moveSpeed: number;
    /** Units per second squared. */
    acceleration: number;
    /** Applied when the stick centres. */
    deceleration: number;
    /** Degrees per second. */
    rotationSpeed: number;
    /** 0 disables jumping. */
    jumpSpeed: number;
    /** Share of `acceleration` applied off the ground, 0..1. */
    airControl: number;
    /** Read the stick in the camera's ground plane rather than the world's. */
    cameraRelative: boolean;
    /** Face the following camera's ground heading even while idle or strafing. */
    faceCameraForward?: boolean;
    /** Virtual joystick input id. Positive Y moves forward. */
    virtualMove?: string;
    virtualSprint?: string;
    /** The camera that defines "forward". 0 = the first ThirdPersonCamera found. */
    camera: Entity;
    /** Below this speed the animator is told the character stands still. */
    idleThreshold: number;
    /**
     * Cover ground by the gait's root motion: the stick picks the heading and the speed the animator is asked for.
     * Off, the stick sets the velocity and the animator is told the resulting speed.
     */
    rootMotion?: boolean;
    /** 0 is no sprint. With one, the dodge key held sprints and tapped dodges on release. */
    sprintSpeed?: number;
    /** Seconds after walking off an edge that a jump still counts as from the ground. */
    coyoteTime?: number;
    /** Seconds a jump pressed just before landing is remembered. */
    jumpBuffer?: number;
    /** Stamina per second. An empty bar drops to a run until the key is released. */
    sprintCost?: number;
    /** Stamina costs below: an empty bar refuses the action. */
    dodgeCost?: number;
    attackCost?: number;
    jumpCost?: number;
    /** 0 never swims (it walks along the bottom). Space rises, Ctrl or C dives. */
    swimSpeed?: number;
    /** Chest height above the centre; with it under water the character swims. */
    swimChest?: number;
    enabled: boolean;
}

/**
 * Drives a CharacterController3D from player input and reports the resulting motion to its Animator.
 *
 * @experimental
 */
export const ThirdPersonController: ComponentDef<ThirdPersonControllerData> =
    defineComponent<ThirdPersonControllerData>('ThirdPersonController', {
        moveSpeed: 320,
        acceleration: 2400,
        deceleration: 3200,
        rotationSpeed: 720,
        jumpSpeed: 0,
        airControl: 0.3,
        cameraRelative: true,
        faceCameraForward: false,
        virtualMove: '',
        virtualSprint: '',
        camera: 0 as Entity,
        idleThreshold: 8,
        rootMotion: false,
        sprintSpeed: 0,
        coyoteTime: 0.12,
        jumpBuffer: 0.14,
        sprintCost: 9,
        dodgeCost: 22,
        attackCost: 9,
        jumpCost: 6,
        swimSpeed: 0,
        swimChest: 30,
        enabled: true,
    }, {
    // Authored at 100 units a metre and scaled to the project (ecs/worldUnits.ts).
    worldUnitFields: ['moveSpeed', 'acceleration', 'deceleration', 'jumpSpeed', 'idleThreshold', 'sprintSpeed', 'swimSpeed', 'swimChest'],
        entityFields: ['camera'],
        fields: {
            camera: { tooltip: 'Whose forward the stick is read against.' },
            faceCameraForward: { tooltip: 'Face along the camera while stationary, backing up or strafing.' },
            virtualMove: { tooltip: 'Virtual joystick input id. Leave empty for keyboard only.' },
            virtualSprint: { tooltip: 'Virtual button input id for sprint.' },
            rotationSpeed: { unit: '°/s' },
            airControl: { min: 0, max: 1, step: 0.05, advanced: true },
            idleThreshold: { min: 0, step: 0.05, advanced: true },
            jumpSpeed: { min: 0, tooltip: 'Upward speed a jump starts with. 0 = cannot jump.' },
            sprintSpeed: { min: 0, tooltip: 'Top speed while the dodge key is held. 0 = no sprint, and the dodge key dodges the moment it goes down.' },
            coyoteTime: { min: 0, step: 0.01, unit: 's', tooltip: 'After walking off an edge, how long a jump still counts as from the ground.' },
            jumpBuffer: { min: 0, step: 0.01, unit: 's', tooltip: 'How long a jump pressed too early is remembered, to happen on landing.' },
            sprintCost: { min: 0, unit: '/s', advanced: true, tooltip: 'Stamina a second of sprinting takes. Needs a Stamina on this entity.' },
            dodgeCost: { min: 0, advanced: true, tooltip: 'Stamina a dodge takes. Needs a Stamina on this entity.' },
            attackCost: { min: 0, advanced: true, tooltip: 'Stamina an attack takes. Needs a Stamina on this entity.' },
            jumpCost: { min: 0, advanced: true, tooltip: 'Stamina a jump takes. Needs a Stamina on this entity.' },
            swimSpeed: { min: 0, category: 'Water', tooltip: 'Top speed swimming. 0 never swims: it walks along the bottom. In water to the chest it swims along the stick; Space rises, Ctrl or C dives, and with neither it floats up to the surface.' },
            swimChest: { category: 'Water', advanced: true, tooltip: "How far above the character's centre its chest is. Under the water there, it swims." },
            rootMotion: { tooltip: 'Cover ground by the travel the animation itself states: the stick chooses the heading and the speed it asks the animator for, and the gait that answers moves the character. Needs an AnimatorRootMotion on this entity and states with Root Motion on.' },
        },
    });

// =============================================================================
// The decisions, as pure functions
// =============================================================================

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** Two ground-plane axes the stick is read against. */
export interface MoveBasis {
    forward: Vec3;
    right: Vec3;
}

/** For a controller reading its stick without a camera. */
export const WORLD_BASIS: MoveBasis = {
    forward: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
};

/**
 * A unit ground vector, or zero when the stick is centred (a stop, not a direction). `input.y` is forward,
 * `input.x` right.
 */
export function desiredDirection(
    input: { x: number; y: number }, basis: MoveBasis,
): Vec3 {
    const x = basis.forward.x * input.y + basis.right.x * input.x;
    const z = basis.forward.z * input.y + basis.right.z * input.x;
    const length = Math.hypot(x, z);
    if (length < 1e-6) return { x: 0, y: 0, z: 0 };
    return { x: x / length, y: 0, z: z / length };
}

export { approachVelocity } from './movement';

/** Degrees about world up. */
export function facingYaw(direction: Vec3): number {
    return Math.atan2(-direction.x, -direction.z) * RAD2DEG;
}

export { shortestAngleDelta } from '../math/scalar';

/**
 * A rate, not a displacement: the animator reports per rendered frame while the character steps on its own clock,
 * so adding the displacement would move twice on a frame with two steps.
 */
export function rootMotionVelocity(
    delta: { x: number; z: number }, seconds: number,
): { x: number; z: number } {
    if (seconds <= 0) return { x: 0, z: 0 };
    return { x: delta.x / seconds, z: delta.z / seconds };
}

/** Turns the shortest way round, so crossing the -180/180 seam does not spin the long way. */
export function turnToward(from: number, to: number, degreesPerSecond: number, dt: number): number {
    const delta = shortestAngleDelta(from, to);
    if (degreesPerSecond <= 0) return to;
    const step = degreesPerSecond * dt;
    if (Math.abs(delta) <= step) return to;
    return from + Math.sign(delta) * step;
}

export function yawQuaternion(yawDeg: number): { w: number; x: number; y: number; z: number } {
    const half = yawDeg * DEG2RAD * 0.5;
    return { w: Math.cos(half), x: 0, y: Math.sin(half), z: 0 };
}

/** Degrees; assumes a rotation about world up only. */
export function yawOfQuaternion(q: { w: number; y: number }): number {
    return 2 * Math.atan2(q.y, q.w) * RAD2DEG;
}
