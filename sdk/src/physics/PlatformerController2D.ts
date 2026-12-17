// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PlatformerController2D.ts
 * @brief   Platformer intent (run, jump, drop, dash) that drives a CharacterController2D.
 *
 * Input is latched per rendered frame and consumed on the fixed step, so a tap between two steps is not lost.
 */
import { defineComponent, type ComponentDef } from '../ecs/component';

/** The fields of the `PlatformerController2D` component. @experimental */
export interface PlatformerController2DData {
    /** World pixels per second. */
    moveSpeed: number;
    groundAcceleration: number;
    airAcceleration: number;
    /** Applied when the stick centres. */
    groundDeceleration: number;
    airDeceleration: number;
    /** World pixels per second squared. */
    gravity: number;
    /** Gravity multiplier while falling; above 1 reads as weight. */
    fallGravityScale: number;
    maxFallSpeed: number;
    /** 0 disables jumping. */
    jumpSpeed: number;
    /** Fraction of rising speed kept on releasing jump; 1 makes every jump full height. */
    jumpCut: number;
    /** Seconds after leaving the ground that a jump still counts as grounded. */
    coyoteTime: number;
    /** Seconds an early jump press is remembered for landing. */
    jumpBuffer: number;
    airJumps: number;
    /** Seconds. */
    dropTime: number;
    /** A jump keeps the velocity of the platform it left. */
    keepPlatformVelocity: boolean;
    /** A burst along the facing with no gravity; 0 disables dashing. */
    dashSpeed?: number;
    dashTime?: number;
    /** Seconds between dashes; one air dash per landing. */
    dashCooldown?: number;
    /** Taken from a Stamina on the entity, which refuses when empty. Needs the gameplay runtime. */
    dashCost?: number;
    /** Health takes no damage while dashing. Needs the gameplay runtime. */
    dashInvulnerable?: boolean;
    /** Off: a game or AI writes the input fields below. */
    readKeyboard: boolean;
    /** -1 left to 1 right. */
    moveInput: number;
    jumpHeld: boolean;
    /** The `*Pressed` inputs are consumed by the next fixed step. */
    jumpPressed: boolean;
    dropPressed: boolean;
    dashPressed?: boolean;
    /** Engine-written. */
    dashing?: boolean;
    /** Engine-written; increments as each dash starts. */
    dashCount?: number;
    enabled: boolean;
}

/**
 * Runs and jumps a CharacterController2D, with coyote time and jump buffering.
 *
 * @experimental
 */
export const PlatformerController2D: ComponentDef<PlatformerController2DData> = defineComponent<PlatformerController2DData>('PlatformerController2D', {
    moveSpeed: 260,
    groundAcceleration: 2400,
    airAcceleration: 1500,
    groundDeceleration: 3000,
    airDeceleration: 900,
    gravity: 1600,
    fallGravityScale: 1.25,
    maxFallSpeed: 1000,
    jumpSpeed: 620,
    jumpCut: 0.5,
    coyoteTime: 0.1,
    jumpBuffer: 0.12,
    airJumps: 0,
    dropTime: 0.2,
    keepPlatformVelocity: true,
    dashSpeed: 0,
    dashTime: 0.18,
    dashCooldown: 0.35,
    dashCost: 20,
    dashInvulnerable: true,
    readKeyboard: true,
    moveInput: 0,
    jumpHeld: false,
    jumpPressed: false,
    dropPressed: false,
    dashPressed: false,
    dashing: false,
    dashCount: 0,
    enabled: true,
}, {
    readonlyFields: ['dashing', 'dashCount'],
    fields: {
        moveSpeed: { min: 0, unit: 'px/s' },
        groundAcceleration: { min: 0, unit: 'px/s²', advanced: true },
        airAcceleration: { min: 0, unit: 'px/s²', advanced: true },
        groundDeceleration: { min: 0, unit: 'px/s²', advanced: true },
        airDeceleration: { min: 0, unit: 'px/s²', advanced: true },
        gravity: { min: 0, unit: 'px/s²' },
        fallGravityScale: { min: 0, step: 0.05, advanced: true, tooltip: 'Gravity multiplier while falling. Above 1 lands faster than it rose.' },
        maxFallSpeed: { min: 0, unit: 'px/s', advanced: true },
        jumpSpeed: { min: 0, unit: 'px/s', tooltip: 'Upward speed a jump starts with. 0 = cannot jump.' },
        jumpCut: { min: 0, max: 1, step: 0.05, tooltip: 'How much of a rising speed survives letting go of jump. 1 makes every jump full height.' },
        coyoteTime: { min: 0, step: 0.01, unit: 's', tooltip: 'After leaving the ground, how long a jump still counts as from the ground.' },
        jumpBuffer: { min: 0, step: 0.01, unit: 's', tooltip: 'How long a jump pressed too early is remembered, to happen on landing.' },
        airJumps: { min: 0, step: 1, tooltip: 'Extra jumps before landing again.' },
        dropTime: { min: 0, step: 0.01, unit: 's', tooltip: 'How long a drop through a one-way platform lasts.' },
        dashSpeed: { min: 0, unit: 'px/s', tooltip: 'Speed of a dash along the way it faces, with no gravity while it lasts. 0 = no dash.' },
        dashTime: { min: 0, step: 0.01, unit: 's', tooltip: 'How long a dash lasts.' },
        dashCooldown: { min: 0, step: 0.01, unit: 's', advanced: true, tooltip: 'How long after a dash before the next. One dash in the air until it lands.' },
        dashCost: { min: 0, advanced: true, tooltip: 'Stamina a dash takes. Needs a Stamina on this entity.' },
        dashInvulnerable: { advanced: true, tooltip: 'No blow lands on its Health while it dashes.' },
        readKeyboard: { tooltip: 'Move with A/D or the arrows, jump with Space, W or Up, drop with Down or S and jump, dash with Shift or K. Off, a game writes the inputs itself.' },
        moveInput: { min: -1, max: 1, step: 0.1, advanced: true },
        jumpHeld: { advanced: true },
        jumpPressed: { advanced: true },
        dropPressed: { advanced: true },
        dashPressed: { advanced: true },
        dashing: { advanced: true },
        dashCount: { advanced: true },
    },
});

/** Runtime state between fixed steps; not authored or saved. Timers are seconds left. @internal */
export interface PlatformerState {
    coyote: number;
    buffered: number;
    dropping: number;
    airJumpsLeft: number;
    /** Rising from a jump not yet cut. */
    jumping: boolean;
    /** -1 or 1: a dash goes this way with the stick centred. */
    facing: number;
    dashLeft: number;
    dashDir: number;
    dashWait: number;
    airDash: boolean;
}

export function platformerState(airJumps = 0): PlatformerState {
    return {
        coyote: 0, buffered: 0, dropping: 0, airJumpsLeft: airJumps, jumping: false,
        facing: 1, dashLeft: 0, dashDir: 1, dashWait: 0, airDash: true,
    };
}

/** @internal */
export interface PlatformerGround {
    onFloor: boolean;
    onCeiling: boolean;
    floorVelocityX: number;
    floorVelocityY: number;
}

/** @internal */
export interface PlatformerStep {
    velocityX: number;
    velocityY: number;
    dropThrough: boolean;
    jumped: boolean;
    /** Started this step. */
    dashed: boolean;
    dashing: boolean;
}

const approach = (from: number, to: number, step: number): number =>
    from < to ? Math.min(to, from + step) : Math.max(to, from - step);

/**
 * Pure; needs no world. Velocities are along world right and up. Mutates `state`, never `config`.
 * @internal
 */
export function stepPlatformer(
    config: PlatformerController2DData, state: PlatformerState, ground: PlatformerGround,
    velocityX: number, velocityY: number, jumpPressed: boolean, dropPressed: boolean, dt: number, dashPressed = false,
): PlatformerStep {
    if (config.moveInput !== 0) state.facing = Math.sign(config.moveInput);
    const target = Math.max(-1, Math.min(1, config.moveInput)) * config.moveSpeed;
    const moving = target !== 0 && (velocityX === 0 || Math.sign(target) === Math.sign(velocityX));
    const rate = ground.onFloor
        ? (moving ? config.groundAcceleration : config.groundDeceleration)
        : (moving ? config.airAcceleration : config.airDeceleration);
    let vx = approach(velocityX, target, rate * dt);
    let vy = velocityY;

    state.coyote = Math.max(0, state.coyote - dt);
    state.buffered = Math.max(0, state.buffered - dt);
    state.dropping = Math.max(0, state.dropping - dt);
    state.dashWait = Math.max(0, state.dashWait - dt);

    if (ground.onFloor && vy <= 0) {
        state.coyote = config.coyoteTime;
        state.airJumpsLeft = config.airJumps;
        state.jumping = false;
        state.airDash = true;
    }
    if (jumpPressed) state.buffered = Math.max(config.jumpBuffer, dt);

    // A jump pressed during a dash waits in the buffer until it ends.
    const dashSpeed = config.dashSpeed ?? 0;
    let dashed = false;
    if (dashPressed && dashSpeed > 0 && state.dashLeft <= 0 && state.dashWait <= 0 && (ground.onFloor || state.airDash)) {
        if (!ground.onFloor) state.airDash = false;
        state.dashLeft = Math.max(config.dashTime ?? 0, dt);
        state.dashDir = state.facing;
        state.dashWait = (config.dashTime ?? 0) + (config.dashCooldown ?? 0);
        state.jumping = false;
        dashed = true;
    }
    if (state.dashLeft > 0) {
        // Epsilon so float residue does not add an extra step.
        state.dashLeft = state.dashLeft - dt > 1e-6 ? state.dashLeft - dt : 0;
        return { velocityX: state.dashDir * dashSpeed, velocityY: 0, dropThrough: state.dropping > 0, jumped: false, dashed, dashing: true };
    }

    // The drop press is not also a jump.
    if (dropPressed && ground.onFloor) {
        state.dropping = config.dropTime;
        state.buffered = 0;
    }

    let jumped = false;
    if (state.buffered > 0 && config.jumpSpeed > 0 && state.dropping <= 0) {
        const fromGround = state.coyote > 0;
        if (fromGround || state.airJumpsLeft > 0) {
            if (!fromGround) state.airJumpsLeft--;
            vy = config.jumpSpeed;
            if (fromGround && config.keepPlatformVelocity) {
                vx += ground.floorVelocityX;
                if (ground.floorVelocityY > 0) vy += ground.floorVelocityY;
            }
            state.coyote = 0;
            state.buffered = 0;
            state.jumping = true;
            jumped = true;
        }
    }

    if (!jumped) {
        // Only a jump's rise is cut, not upward speed from something else.
        if (state.jumping && vy > 0 && !config.jumpHeld) {
            vy *= config.jumpCut;
            state.jumping = false;
        }
        if (ground.onCeiling && vy > 0) vy = 0;
        const gravity = config.gravity * (vy < 0 ? config.fallGravityScale : 1);
        vy = Math.max(-config.maxFallSpeed, vy - gravity * dt);
    }

    return { velocityX: vx, velocityY: vy, dropThrough: state.dropping > 0, jumped, dashed: false, dashing: false };
}
