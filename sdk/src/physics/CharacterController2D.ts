// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    CharacterController2D.ts
 * @brief   Kinematic 2D character controller component, plus a pure move-and-slide resolver.
 *
 * The system moves a capsule with Box2D's plane solver (`b2World_CollideMover` + `b2SolvePlanes`): a plain
 * shape cast reports a resting contact as a zero-normal hit and wedges. `moveAndSlide` is a standalone
 * JS resolver the system does not use. Velocities and positions are world pixels, as in `Transform`.
 */
import type { Entity, Vec2 } from '../types';
import { defineComponent } from '../ecs/component';

// =============================================================================
// Component
// =============================================================================

/** @beta */
export interface CharacterController2DData {
    /** Pixels/second; set from gameplay each step. */
    velocity: Vec2;
    /** Opposes gravity; classifies floor and ceiling. */
    up: Vec2;
    /** Radians from `up`; steeper is a wall. */
    floorMaxAngle: number;
    /** Corners need more than one. */
    maxSlides: number;
    /** Pixels kept from surfaces so the body does not stick or jitter. */
    skinWidth: number;
    /** Pixels of downward probe that keep it on slopes and stairs; 0 is off. */
    snapLength: number;
    /** False: a ceiling hit stops the remaining move. */
    slideOnCeiling: boolean;
    maskBits: number;
    /** Pixels; 0 is only what the rounded foot rides over. */
    stepHeight: number;
    /** Gravity neither slides it down nor changes its speed on a walkable slope. */
    stopOnSlope: boolean;
    /** The requested speed is along the slope, not across the ground. */
    constantSlopeSpeed: boolean;
    /** A slope past `floorMaxAngle` acts as a wall it slides down. Off, it walks straight up. */
    blockSteepSlopes: boolean;
    followPlatform: boolean;
    /** {@link CharacterDynamicBodies} */
    dynamicBodies: number;
    /** Newtons, for the Push mode. */
    pushForce: number;
    /** Passes through one-way platforms while on. */
    dropThrough: boolean;

    // Outputs, written each move.
    isOnFloor: boolean;
    isOnWall: boolean;
    isOnCeiling: boolean;
    /** Zero when airborne. */
    floorNormal: Vec2;
    /** Displacement / dt after collisions, pixels/second. */
    realVelocity: Vec2;
    /** 0 when airborne. */
    floorEntity: Entity;
    /** Pixels/second. */
    floorVelocity: Vec2;
}

/** How a character meets dynamic bodies. @experimental */
export const CharacterDynamicBodies = {
    Block: 0,
    /** Blocked, and pushes them with up to `pushForce`. */
    Push: 1,
    Ignore: 2,
} as const;

/**
 * A kinematic mover for a player or an NPC: it sweeps rather than being pushed,
 * so it never tunnels and never inherits a rigid body's momentum.
 *
 * @beta
 */
export const CharacterController2D = defineComponent<CharacterController2DData>('CharacterController2D', {
    velocity: { x: 0, y: 0 },
    up: { x: 0, y: 1 },
    floorMaxAngle: 0.785398,
    maxSlides: 4,
    skinWidth: 1,
    snapLength: 0,
    slideOnCeiling: true,
    maskBits: 0xFFFF,
    stepHeight: 0,
    stopOnSlope: true,
    constantSlopeSpeed: false,
    blockSteepSlopes: true,
    followPlatform: true,
    dynamicBodies: CharacterDynamicBodies.Block,
    pushForce: 40,
    dropThrough: false,
    isOnFloor: false,
    isOnWall: false,
    isOnCeiling: false,
    floorNormal: { x: 0, y: 0 },
    realVelocity: { x: 0, y: 0 },
    floorEntity: 0 as Entity,
    floorVelocity: { x: 0, y: 0 },
}, {
    entityFields: ['floorEntity'],
    fields: {
        stepHeight: { min: 0, step: 1, unit: 'px', tooltip: 'The highest ledge it walks up without jumping; 0 = only what its rounded foot rides over' },
        stopOnSlope: { tooltip: 'Stand still on a walkable slope, and walk it without gravity slowing or speeding it' },
        constantSlopeSpeed: { advanced: true, tooltip: 'Keep the speed asked for along a slope, rather than the speed across the ground' },
        blockSteepSlopes: { tooltip: 'A slope past the walkable angle is a wall to walk into. Off, it walks straight up' },
        followPlatform: { tooltip: 'Move with what it stands on' },
        dynamicBodies: { enum: [
            { label: 'Block', value: CharacterDynamicBodies.Block },
            { label: 'Push', value: CharacterDynamicBodies.Push },
            { label: 'Ignore', value: CharacterDynamicBodies.Ignore },
        ], tooltip: 'How it meets dynamic bodies' },
        pushForce: { min: 0, unit: 'N', shownWhen: { field: 'dynamicBodies', values: [CharacterDynamicBodies.Push] }, tooltip: 'The most force it pushes with' },
        dropThrough: { advanced: true, tooltip: 'Pass through one-way platforms while on' },
        floorEntity: { advanced: true },
        floorVelocity: { advanced: true },
        floorMaxAngle: { min: 0, max: 1.5708, step: 0.01, unit: 'rad', tooltip: 'Max walkable slope from up (radians)' },
        maxSlides: { min: 1, max: 8, step: 1, advanced: true },
        skinWidth: { min: 0, step: 0.25, unit: 'px', advanced: true },
        snapLength: { min: 0, step: 0.5, unit: 'px', tooltip: 'Floor-snap probe length; 0 disables stair/slope stick' },
        slideOnCeiling: { advanced: true },
        up: { advanced: true },
        maskBits: { bitmask: { bits: 16, source: 'collisionLayers' }, advanced: true },
        isOnFloor: { advanced: true },
        isOnWall: { advanced: true },
        isOnCeiling: { advanced: true },
        floorNormal: { advanced: true },
        realVelocity: { advanced: true },
    },
});

// =============================================================================
// Move-and-slide (pure: injectable cast, no wasm or world)
// =============================================================================

/** `fraction` is 0..1 along the sweep. */
export interface SlideHit {
    nx: number;
    ny: number;
    fraction: number;
}

/** Pixels; null for a clear path. The caller filters self-collision and the mask. */
export type SlideCast = (ox: number, oy: number, dx: number, dy: number) => SlideHit | null;

export interface MoveAndSlideParams {
    startX: number;
    startY: number;
    motionX: number;
    motionY: number;
    velX: number;
    velY: number;
    upX: number;
    upY: number;
    floorMaxAngle: number;
    maxSlides: number;
    skinWidth: number;
    snapLength: number;
    slideOnCeiling: boolean;
    wasOnFloor: boolean;
}

export interface MoveAndSlideResult {
    x: number;
    y: number;
    velX: number;
    velY: number;
    isOnFloor: boolean;
    isOnWall: boolean;
    isOnCeiling: boolean;
    floorNormalX: number;
    floorNormalY: number;
}

const EPS = 1e-6;

/** Velocity is slid by the same projections as motion, so a grounded body's gravity does not accumulate. */
export function moveAndSlide(p: MoveAndSlideParams, cast: SlideCast): MoveAndSlideResult {
    let x = p.startX, y = p.startY;
    let mx = p.motionX, my = p.motionY;
    let vx = p.velX, vy = p.velY;
    let onFloor = false, onWall = false, onCeiling = false;
    let fnX = 0, fnY = 0;

    const ulen = Math.hypot(p.upX, p.upY) || 1;
    const ux = p.upX / ulen, uy = p.upY / ulen;
    const cosFloor = Math.cos(p.floorMaxAngle);

    for (let i = 0; i < p.maxSlides; i++) {
        const len = Math.hypot(mx, my);
        if (len < EPS) break;

        const hit = cast(x, y, mx, my);
        if (!hit) { x += mx; y += my; break; }

        const frac = hit.fraction < 0 ? 0 : hit.fraction > 1 ? 1 : hit.fraction;
        const travel = Math.max(0, frac * len - p.skinWidth);
        x += (mx / len) * travel;
        y += (my / len) * travel;

        const nl = Math.hypot(hit.nx, hit.ny) || 1;
        const nx = hit.nx / nl, ny = hit.ny / nl;
        const nDotUp = nx * ux + ny * uy;
        if (nDotUp >= cosFloor) { onFloor = true; fnX = nx; fnY = ny; }
        else if (nDotUp <= -cosFloor) onCeiling = true;
        else onWall = true;

        const leftoverX = mx * (1 - frac);
        const leftoverY = my * (1 - frac);
        const dotM = leftoverX * nx + leftoverY * ny;
        mx = leftoverX - nx * dotM;
        my = leftoverY - ny * dotM;

        const dotV = vx * nx + vy * ny;
        vx -= nx * dotV;
        vy -= ny * dotV;

        if (onCeiling && !p.slideOnCeiling) break;
    }

    // Floor snap keeps a grounded body on descending ground; skipped while moving up so jumps leave.
    if (p.snapLength > 0 && p.wasOnFloor && !onFloor) {
        const velUp = vx * ux + vy * uy;
        if (velUp <= EPS) {
            const sx = -ux * p.snapLength, sy = -uy * p.snapLength;
            const hit = cast(x, y, sx, sy);
            if (hit) {
                const nl = Math.hypot(hit.nx, hit.ny) || 1;
                const nx = hit.nx / nl, ny = hit.ny / nl;
                if (nx * ux + ny * uy >= cosFloor) {
                    const slen = Math.hypot(sx, sy);
                    const frac = hit.fraction < 0 ? 0 : hit.fraction > 1 ? 1 : hit.fraction;
                    const travel = Math.max(0, frac * slen - p.skinWidth);
                    x += (sx / slen) * travel;
                    y += (sy / slen) * travel;
                    onFloor = true; fnX = nx; fnY = ny;
                }
            }
        }
    }

    return {
        x, y, velX: vx, velY: vy,
        isOnFloor: onFloor, isOnWall: onWall, isOnCeiling: onCeiling,
        floorNormalX: fnX, floorNormalY: fnY,
    };
}
