// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    movement.ts
 * @brief   How a character moves, apart from who moves it: an intent, the place it is in, and the mode it moves by.
 *
 * @details One mechanism under every controller. A controller (first person, third person, an AI, a replayed network input) says only
 *          what the character WANTS: the {@link MoveIntent}. Where it is says what it CAN: the {@link MoveEnvironment} (on the floor or not,
 *          gravity, the water at its chest). {@link stepMovement} decides the mode it moves by (on the ground, in the air, swimming) and the
 *          velocity it asks the character controller for, from those two, the {@link MoveTuning} and what it remembers between steps
 *          (the {@link MoveMemory}): the same answer for the same inputs, wherever it is worked out.
 *
 *          The forgiveness of a jump is here once: a jump pressed a little before landing still goes (the buffer), and one pressed a
 *          little after walking off an edge still counts as from the ground (coyote time), once.
 *
 *          The vertical it answers is the character controller's: 0 means "walk" (the solver keeps it on the ground or lets it fall by the
 *          world's gravity), anything else is taken as given.
 *
 * @experimental
 */
import type { WaterAtPoint } from '../physics3d/waterAt';

/** How a character is moving: on the ground, in the air, or swimming. */
export type MoveMode = 'ground' | 'air' | 'swim';

/** What a character wants this step: the one thing every controller produces. */
export interface MoveIntent {
    /** Where it asks to go along the ground, in world x and z, its length how hard (0 to 1). */
    move: { x: number; z: number };
    /** The speed a full push asks for now: the controller has chosen walk, run, sprint or crouch. */
    speed: number;
    /** Where it asks to go when swimming, in all three axes, its length how hard (0 to 1). Absent: along the ground, as `move`. */
    swim?: { x: number; y: number; z: number };
    /** Up (1) or down (-1) for a swimmer, 0 for neither. */
    rise?: number;
    /** Jump pressed this step, and held now. */
    jumpPressed: boolean;
    jumpHeld: boolean;
    /** Whether it may jump now (not crouched, no animation driving it). Absent: it may. */
    canJump?: boolean;
    /** Asked once a jump would go, for what it costs (a Stamina): false refuses the jump. */
    affordJump?: () => boolean;
    /** The ground velocity something else drives it at (an animation's root motion): it takes the place of the push. */
    drive?: { x: number; z: number } | null;
}

/** Where the character is, as far as moving goes. */
export interface MoveEnvironment {
    onFloor: boolean;
    /** The velocity it was asked for last step, along the ground, and the vertical speed it really moved at. */
    velocity: { x: number; z: number };
    realVerticalSpeed: number;
    /** The world's gravity along y, world units a second squared (negative is down). */
    gravity: number;
    /** The water at its chest, or null where there is none. */
    water: WaterAtPoint | null;
}

/** How a character moves: its rates and its forgiveness. */
export interface MoveTuning {
    acceleration: number;
    deceleration: number;
    /** How much of the rates applies off the ground, 0 to 1. */
    airControl: number;
    /** The upward speed a jump starts with; 0 cannot jump. */
    jumpSpeed: number;
    coyoteTime: number;
    jumpBuffer: number;
    /** Its own gravity as a share of the world's: other than 1, it carries its vertical speed in the air itself. */
    gravityScale: number;
    /** Top swimming speed; 0 never swims. */
    swimSpeed: number;
    /** How far above its centre its chest is (the water is read there by the controller). */
    swimChest: number;
}

/** What it remembers between steps. */
export interface MoveMemory {
    mode: MoveMode;
    /** Seconds since it last stood on the floor. */
    airTime: number;
    /** Seconds the last jump press has left to go in. */
    jumpBuffered: number;
    /** Whether the jump this time off the ground began with has been used. */
    jumped: boolean;
}

/** A character that has not moved yet. */
export function restingMemory(): MoveMemory {
    return { mode: 'ground', airTime: 0, jumpBuffered: 0, jumped: false };
}

/** What a step of movement comes to: the velocity asked of the character controller, the mode, and whether a jump went. */
export interface MoveResult {
    velocity: { x: number; y: number; z: number };
    mode: MoveMode;
    jumped: boolean;
    memory: MoveMemory;
}

/**
 * Move a horizontal velocity toward what was asked for. Accelerating and stopping are separate rates because a character that coasts to a halt as
 * slowly as it gets going feels like it is on ice.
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
 * A swimmer's velocity: along `way` (its length how hard, at most 1) and up or down for `rise`, at `speed`; and with no rise asked, under the surface
 * by `under` world units, at least floating up toward it, quickly from deep and gently the last stretch.
 */
export function swimTarget(way: { x: number; y: number; z: number }, rise: number, under: number, speed: number): { x: number; y: number; z: number } {
    let x = way.x, y = way.y + rise, z = way.z;
    const length = Math.hypot(x, y, z);
    if (length > 1) { x /= length; y /= length; z /= length; }
    const float = rise === 0 && under > 0 ? Math.min(under * 2, speed * 0.5) : -Infinity;
    return { x: x * speed, y: Math.max(y * speed, float), z: z * speed };
}

/** Which mode it moves by: swimming in water to the chest (and kept while it floats at the surface), else on the ground or in the air. */
export function moveModeOf(memory: MoveMemory, env: MoveEnvironment, tuning: MoveTuning): MoveMode {
    const water = env.water;
    if (tuning.swimSpeed > 0 && water) {
        // Floated up, the chest rides at the surface: it keeps swimming until it is half a chest clear of the water or stands on the bottom.
        if (water.depth < 0 || (memory.mode === 'swim' && !env.onFloor && water.depth < tuning.swimChest * 0.5)) return 'swim';
    }
    return env.onFloor ? 'ground' : 'air';
}

/** One step of movement: the mode, the velocity to ask for, and what to remember. */
export function stepMovement(memory: MoveMemory, intent: MoveIntent, env: MoveEnvironment, tuning: MoveTuning, dt: number): MoveResult {
    const mode = moveModeOf(memory, env, tuning);
    if (mode === 'swim') {
        // No gravity, no jump: where it pushes, up and down on the keys, floating up when let be.
        const way = intent.swim ?? { x: intent.move.x, y: 0, z: intent.move.z };
        const target = swimTarget(way, intent.rise ?? 0, -(env.water?.depth ?? 0), intent.speed);
        const rate = tuning.acceleration * dt;
        const toward = (from: number, to: number): number => from + Math.max(-rate, Math.min(rate, to - from));
        const vy = toward(env.realVerticalSpeed, target.y);
        return {
            // A vertical speed of exactly 0 is "walk" to the solver, which would let the swimmer fall.
            velocity: { x: toward(env.velocity.x, target.x), y: vy !== 0 ? vy : 1e-4, z: toward(env.velocity.z, target.z) },
            mode, jumped: false, memory: { mode, airTime: 0, jumpBuffered: 0, jumped: false },
        };
    }

    const authority = env.onFloor ? 1 : Math.max(0, Math.min(1, tuning.airControl));
    const planar = intent.drive ?? approachVelocity(env.velocity, { x: intent.move.x * intent.speed, z: intent.move.z * intent.speed },
        tuning.acceleration * authority, tuning.deceleration * authority, dt);

    // A jump forgives both ways: pressed just before landing (the buffer), or just after walking off an edge (coyote time), once.
    const airTime = env.onFloor ? 0 : memory.airTime + dt;
    const buffered = intent.jumpPressed ? Math.max(tuning.jumpBuffer, dt) : Math.max(0, memory.jumpBuffered - dt);
    const grounded = env.onFloor || (!memory.jumped && airTime <= tuning.coyoteTime);
    const wants = buffered > 0 || (intent.jumpHeld && env.onFloor);
    const jumping = tuning.jumpSpeed > 0 && grounded && intent.canJump !== false && wants && (intent.affordJump?.() ?? true);

    // Its own gravity: in the air at a scale other than 1, the vertical speed is carried here from what it really moved at (the solver takes a
    // non-zero one as given). At 1 the solver carries the fall.
    let vy = jumping ? tuning.jumpSpeed : 0;
    if (!jumping && !env.onFloor && tuning.gravityScale !== 1 && env.gravity !== 0) {
        vy = env.realVerticalSpeed + env.gravity * tuning.gravityScale * dt;
        if (vy === 0) vy = env.gravity * tuning.gravityScale * dt;
    }
    return {
        velocity: { x: planar.x, y: vy, z: planar.z }, mode, jumped: jumping,
        memory: { mode, airTime, jumpBuffered: jumping ? 0 : buffered, jumped: jumping ? true : env.onFloor ? false : memory.jumped },
    };
}
