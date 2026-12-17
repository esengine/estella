// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    movement.ts
 * @brief   The movement step every controller shares: intent and environment in, mode and velocity out.
 *
 * Pure, so the same inputs give the same answer wherever it runs (player, AI, replayed network input). A vertical
 * velocity of 0 means "walk" to the character controller, which then grounds or drops the body itself.
 *
 * @experimental
 */
import type { WaterAtPoint } from '../runtime/waterAt';
import { q } from '../math/quat';

export type MoveMode = 'ground' | 'air' | 'swim';

/** What a character wants this step; every controller produces one. */
export interface MoveIntent {
    /** World direction across up; length 0..1 is how hard. */
    move: { x: number; y?: number; z: number };
    /** Speed of a full push; the controller has already chosen walk, run, sprint or crouch. */
    speed: number;
    /** Three-axis swim direction, length 0..1. Absent: `move`. */
    swim?: { x: number; y: number; z: number };
    /** A swimmer's 1 up, -1 down, 0 neither. */
    rise?: number;
    jumpPressed: boolean;
    jumpHeld: boolean;
    /** False while crouched or animation-driven. Absent: may jump. */
    canJump?: boolean;
    /** Asked only once a jump would go (to charge Stamina); false refuses it. */
    affordJump?: () => boolean;
    /** A velocity that replaces the push, such as root motion. */
    drive?: { x: number; y?: number; z: number } | null;
}

export interface MoveEnvironment {
    onFloor: boolean;
    /** From the gravity field; +Y when absent. "Vertical" below means along it. */
    up?: readonly [number, number, number];
    /** Last step's requested velocity (its part along up is ignored). */
    velocity: { x: number; y?: number; z: number };
    /** Vertical speed actually moved at. */
    realVerticalSpeed: number;
    /** Along up, world units per second squared; negative is down. */
    gravity: number;
    /** The water at the chest, or null. */
    water: WaterAtPoint | null;
}

export interface MoveTuning {
    acceleration: number;
    deceleration: number;
    /** Share of the rates applied off the ground, 0..1. */
    airControl: number;
    /** 0 cannot jump. */
    jumpSpeed: number;
    coyoteTime: number;
    jumpBuffer: number;
    /** Share of world gravity; other than 1, the step carries the airborne vertical speed itself. */
    gravityScale: number;
    /** 0 never swims. */
    swimSpeed: number;
    /** Chest height above the centre; the controller samples water there. */
    swimChest: number;
}

export interface MoveMemory {
    mode: MoveMode;
    /** Seconds since last on the floor. */
    airTime: number;
    /** Seconds the last jump press has left. */
    jumpBuffered: number;
    /** Whether this airborne spell's jump has been used. */
    jumped: boolean;
}

export function restingMemory(): MoveMemory {
    return { mode: 'ground', airTime: 0, jumpBuffered: 0, jumped: false };
}

export interface MoveResult {
    /** Across up as asked; along up 0 for "walk" or a given speed. */
    velocity: { x: number; y: number; z: number };
    mode: MoveMode;
    jumped: boolean;
    memory: MoveMemory;
}

/**
 * Accelerating and stopping are separate rates: a character that coasts to a halt as slowly as it starts feels like
 * it is on ice.
 */
export function approachVelocity(
    current: { x: number; z: number }, target: { x: number; z: number },
    acceleration: number, deceleration: number, dt: number,
): { x: number; z: number } {
    const dx = target.x - current.x;
    const dz = target.z - current.z;
    const gap = Math.hypot(dx, dz);
    if (gap < 1e-6) return { x: target.x, z: target.z };
    const slowing = Math.hypot(target.x, target.z) < Math.hypot(current.x, current.z);
    const step = (slowing ? deceleration : acceleration) * dt;
    if (step >= gap) return { x: target.x, z: target.z };
    return { x: current.x + (dx / gap) * step, z: current.z + (dz / gap) * step };
}

/**
 * With no `rise`, a swimmer `under` world units below the surface floats up at least as fast as a rate that is quick
 * from deep and gentle near the top.
 */
export function swimTarget(way: { x: number; y: number; z: number }, rise: number, under: number, speed: number): { x: number; y: number; z: number } {
    let x = way.x, y = way.y + rise, z = way.z;
    const length = Math.hypot(x, y, z);
    if (length > 1) { x /= length; y /= length; z /= length; }
    const float = rise === 0 && under > 0 ? Math.min(under * 2, speed * 0.5) : -Infinity;
    return { x: x * speed, y: Math.max(y * speed, float), z: z * speed };
}

/** Swims with water at the chest (and keeps swimming while floating at the surface). */
export function moveModeOf(memory: MoveMemory, env: MoveEnvironment, tuning: MoveTuning): MoveMode {
    const water = env.water;
    if (tuning.swimSpeed > 0 && water) {
        // A floating chest rides at the surface; keep swimming until half a chest clear or standing on the bottom.
        if (water.depth < 0 || (memory.mode === 'swim' && !env.onFloor && water.depth < tuning.swimChest * 0.5)) return 'swim';
    }
    return env.onFloor ? 'ground' : 'air';
}

type V3 = { x: number; y: number; z: number };
const Y_UP = [0, 1, 0] as const;
const v3 = (v: { x: number; y?: number; z: number }): V3 => ({ x: v.x, y: v.y ?? 0, z: v.z });
const dot = (a: V3, u: readonly number[]): number => a.x * u[0]! + a.y * u[1]! + a.z * u[2]!;
const across = (v: V3, up: readonly number[]): V3 => { const d = dot(v, up); return { x: v.x - up[0]! * d, y: v.y - up[1]! * d, z: v.z - up[2]! * d }; };
const along = (planar: V3, up: readonly number[], vertical: number): V3 => ({ x: planar.x + up[0]! * vertical, y: planar.y + up[1]! * vertical, z: planar.z + up[2]! * vertical });

/** {@link approachVelocity} in three axes. */
function approach(current: V3, target: V3, acceleration: number, deceleration: number, dt: number): V3 {
    const dx = target.x - current.x, dy = target.y - current.y, dz = target.z - current.z;
    const gap = Math.hypot(dx, dy, dz);
    if (gap < 1e-6) return { ...target };
    const slowing = Math.hypot(target.x, target.y, target.z) < Math.hypot(current.x, current.y, current.z);
    const step = (slowing ? deceleration : acceleration) * dt;
    if (step >= gap) return { ...target };
    return { x: current.x + (dx / gap) * step, y: current.y + (dy / gap) * step, z: current.z + (dz / gap) * step };
}

export function stepMovement(memory: MoveMemory, intent: MoveIntent, env: MoveEnvironment, tuning: MoveTuning, dt: number): MoveResult {
    const mode = moveModeOf(memory, env, tuning);
    const up = env.up ?? Y_UP;
    const current = across(v3(env.velocity), up);
    if (mode === 'swim') {
        // No gravity and no jump in water.
        const way = v3(intent.swim ?? intent.move);
        const rise = intent.rise ?? 0;
        const wayUp = dot(way, up), wayAcross = across(way, up);
        let vertical = wayUp + rise;
        let push = wayAcross;
        const length = Math.hypot(push.x, push.y, push.z, vertical);
        if (length > 1) { push = { x: push.x / length, y: push.y / length, z: push.z / length }; vertical /= length; }
        const under = -(env.water?.depth ?? 0);
        const float = rise === 0 && under > 0 ? Math.min(under * 2, intent.speed * 0.5) : -Infinity;
        const target = { x: push.x * intent.speed, y: push.y * intent.speed, z: push.z * intent.speed };
        const targetUp = Math.max(vertical * intent.speed, float);
        const rate = tuning.acceleration * dt;
        const toward = (from: number, to: number): number => from + Math.max(-rate, Math.min(rate, to - from));
        const planar = { x: toward(current.x, target.x), y: toward(current.y, target.y), z: toward(current.z, target.z) };
        const vy = toward(env.realVerticalSpeed, targetUp);
        return {
            // A vertical speed near 0 is "walk" to the solver, which would drop the swimmer; keep at least 0.01.
            velocity: along(planar, up, Math.abs(vy) > 1e-2 ? vy : vy < 0 ? -1e-2 : 1e-2),
            mode, jumped: false, memory: { mode, airTime: 0, jumpBuffered: 0, jumped: false },
        };
    }

    const authority = env.onFloor ? 1 : Math.max(0, Math.min(1, tuning.airControl));
    const push = across(v3(intent.move), up);
    const planar = intent.drive ? across(v3(intent.drive), up)
        : approach(current, { x: push.x * intent.speed, y: push.y * intent.speed, z: push.z * intent.speed },
            tuning.acceleration * authority, tuning.deceleration * authority, dt);

    // Forgive a press just before landing (buffer) or just after leaving an edge (coyote time), once per airborne spell.
    const airTime = env.onFloor ? 0 : memory.airTime + dt;
    const buffered = intent.jumpPressed ? Math.max(tuning.jumpBuffer, dt) : Math.max(0, memory.jumpBuffered - dt);
    const grounded = env.onFloor || (!memory.jumped && airTime <= tuning.coyoteTime);
    const wants = buffered > 0 || (intent.jumpHeld && env.onFloor);
    const jumping = tuning.jumpSpeed > 0 && grounded && intent.canJump !== false && wants && (intent.affordJump?.() ?? true);

    // At gravityScale 1 the solver carries the fall. Otherwise integrate here from the real vertical speed; the
    // solver takes a non-zero vertical as given.
    let vy = jumping ? tuning.jumpSpeed : 0;
    if (!jumping && !env.onFloor && tuning.gravityScale !== 1 && env.gravity !== 0) {
        vy = env.realVerticalSpeed + env.gravity * tuning.gravityScale * dt;
        if (vy === 0) vy = env.gravity * tuning.gravityScale * dt;
    }
    return {
        velocity: along(planar, up, vy), mode, jumped: jumping,
        memory: { mode, airTime, jumpBuffered: jumping ? 0 : buffered, jumped: jumping ? true : env.onFloor ? false : memory.jumped },
    };
}

/** The smallest rotation taking +Y to `up`; identity for null. */
export function standingOn(up: readonly [number, number, number] | null): { w: number; x: number; y: number; z: number } {
    if (!up) return { w: 1, x: 0, y: 0, z: 0 };
    const [x, y, z] = up;
    // Straight down: half a turn about x.
    if (y < -1 + 1e-9) return { w: 0, x: 1, y: 0, z: 0 };
    // Axis Y x up with w = 1 + Y.up; normalised, that is the half-angle quaternion.
    return q.normalize({ w: 1 + y, x: z, y: 0, z: -x });
}

