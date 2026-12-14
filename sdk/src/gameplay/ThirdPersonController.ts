// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ThirdPersonController.ts
 * @brief   Input to a walking character, and the character's real motion back
 *          out to its animator.
 *
 * @details It decides what the player WANTS - a direction in the camera's ground
 *          plane, a speed to reach it at, a jump - and asks
 *          CharacterController3D for it. What actually happens is the physics
 *          world's answer, and that answer, not the request, is what reaches the
 *          animator: a character shoving a wall has a full stick and no motion,
 *          and it must not be running on the spot.
 *
 *          It solves no collision, owns no gravity (the character controller
 *          carries the vertical component), and names no animation clip.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import { shortestAngleDelta } from '../math/scalar';
import type { Entity } from '../types';
import type { Vec3 } from '../types';

// The names authored content reaches this through live on `esengine`; the
// runtime does not, so they are declared apart from it.
export {
    TPC_SPEED, TPC_GROUNDED, TPC_JUMP, TPC_DODGE, TPC_ATTACK, TPC_SPRINT, TPC_STAGGER, DODGE_KEY, ATTACK_KEY, LOCK_KEY,
} from './vocabulary';

/** The fields of the `ThirdPersonController` component. @experimental */
export interface ThirdPersonControllerData {
    /** Top speed on the ground, world units per second. */
    moveSpeed: number;
    /** How fast it reaches that speed, units per second squared. */
    acceleration: number;
    /** How fast it sheds it when the stick centres. */
    deceleration: number;
    /** How fast it turns to face where it is going, degrees per second. */
    rotationSpeed: number;
    /** Upward speed a jump starts with; 0 disables jumping. */
    jumpSpeed: number;
    /** How much of `acceleration` applies while off the ground, 0..1. */
    airControl: number;
    /** Read the stick in the camera's ground plane rather than the world's. */
    cameraRelative: boolean;
    /** Face the following camera's ground heading even while idle or strafing. */
    faceCameraForward?: boolean;
    /** Optional virtual joystick input id. Positive Y moves forward. */
    virtualMove?: string;
    /** Optional virtual button input id for sprinting. */
    virtualSprint?: string;
    /** The camera that defines "forward". 0 = the first ThirdPersonCamera found. */
    camera: Entity;
    /** Speed under which the animator is told the character is standing still. */
    idleThreshold: number;
    /**
     * Walk by the animation's own travel. The stick then says which way to face
     * and how fast it would like to go, the animator is told that speed and picks
     * a gait for it, and the gait's root motion is what covers the ground: the
     * feet land where the clip put them. Off, the stick sets the velocity and the
     * animator is told what speed came of it.
     */
    rootMotion?: boolean;
    /**
     * Top speed while sprinting; 0 is no sprint. With one, the dodge key is held to sprint and tapped to dodge, the
     * dodge going out when the tap is let go.
     */
    sprintSpeed?: number;
    /** Seconds after walking off an edge that a jump still counts as from the ground. */
    coyoteTime?: number;
    /** Seconds a jump pressed just before landing is remembered, to go on landing. */
    jumpBuffer?: number;
    /** What a sprint costs a second, from a Stamina on the character. An empty bar drops it to a run until the key is let go. */
    sprintCost?: number;
    /** What a dodge costs. An empty bar refuses it. */
    dodgeCost?: number;
    /** What an attack costs. An empty bar refuses it. */
    attackCost?: number;
    /** What a jump costs. An empty bar refuses it. */
    jumpCost?: number;
    /** Top speed swimming; 0 never swims (it walks along the bottom). In water to the chest it swims along the stick, Space rising and Ctrl or C diving. */
    swimSpeed?: number;
    /** How far above the character's centre its chest is: under the water there, it swims. */
    swimChest?: number;
    enabled: boolean;
}

/**
 * Drives a CharacterController3D from player input, and reports what the
 * character actually did to its Animator.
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
    // World lengths and speeds: written at 100 units a metre, scaled to the project (ecs/worldUnits.ts).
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

/** A basis to read the stick against: two ground-plane axes. */
export interface MoveBasis {
    forward: Vec3;
    right: Vec3;
}

/** The world basis, for a controller reading its stick without a camera. */
export const WORLD_BASIS: MoveBasis = {
    forward: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
};

/**
 * Where the player is asking to go, as a unit vector on the ground plane.
 * Zero-length when the stick is centred, which is a stop rather than a
 * direction. `input.y` is forward on the stick, `input.x` is right.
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

/** The heading, in degrees about world up, that a ground direction points at. */
export function facingYaw(direction: Vec3): number {
    return Math.atan2(-direction.x, -direction.z) * RAD2DEG;
}

export { shortestAngleDelta } from '../math/scalar';

/**
 * The velocity a root-motion request comes to over the seconds it covers. A RATE,
 * because the animator states one per rendered frame while the character steps on
 * its own clock: adding the displacement moves twice on a frame with two steps.
 */
export function rootMotionVelocity(
    delta: { x: number; z: number }, seconds: number,
): { x: number; z: number } {
    if (seconds <= 0) return { x: 0, z: 0 };
    return { x: delta.x / seconds, z: delta.z / seconds };
}

/**
 * Turn `from` toward `to` at a rate. The shortest way round, so a character
 * crossing the -180/180 seam does not spin the long way to get there.
 */
export function turnToward(from: number, to: number, degreesPerSecond: number, dt: number): number {
    const delta = shortestAngleDelta(from, to);
    if (degreesPerSecond <= 0) return to;
    const step = degreesPerSecond * dt;
    if (Math.abs(delta) <= step) return to;
    return from + Math.sign(delta) * step;
}

/** A yaw in degrees as the rotation quaternion about world up. */
export function yawQuaternion(yawDeg: number): { w: number; x: number; y: number; z: number } {
    const half = yawDeg * DEG2RAD * 0.5;
    return { w: Math.cos(half), x: 0, y: Math.sin(half), z: 0 };
}

/** The yaw a rotation about world up carries, in degrees. */
export function yawOfQuaternion(q: { w: number; y: number }): number {
    return 2 * Math.atan2(q.y, q.w) * RAD2DEG;
}
