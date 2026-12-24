// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    GameplayPlugin.ts
 * @brief   Wires the third-person character and its camera into the frame.
 *
 * The controller requests before the physics step and observes after it, so the animator gets the motion the world
 * allowed. The camera runs once a frame after everything has moved, because it follows and is never followed.
 */

import type { App, Plugin } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { Res, Time, type TimeData } from '../ecs/resource';
import { playModeOnly } from '../ecs/env';
import { Input, inputCancellationVersion, pointerDragEnds, type InputState } from '../input/input';
import { controllerDragOrigin, controllerJumpHeld, controllerMoveInput, isControllerInputBlocked, isPanelDrag } from './controllerInput';
import { Transform, type TransformData } from '../ecs/component';
import { CharacterController3D, type CharacterController3DData } from '../physics3d/Physics3DComponents';
import { Physics3D, Physics3DRuntime } from '../physics3d/Physics3DPlugin';
import type { Physics3DQueries } from '../physics3d/Physics3DQueries';
import { Animator, AnimatorController, type AnimatorControllerAPI } from '../animation/Animator';
import {
    AnimatorRootMotion, type AnimatorRootMotionData,
} from '../animation/animatorRootMotion';
import { AnimatorEvent, type AnimatorEventPayload } from '../animation/animatorEvent';
import { EventReader, EventWriter, type EventWriterInstance } from '../ecs/event';
import { Damage, Health, applyDamage, tickHealth, type DamagePayload, type HealthData } from './Health';
import { MeleeAttack, MeleeAttacks, resolveMeleeHits, sweepMeleeWindows, type MeleeAttackData, type MeleeWindowSource } from './MeleeAttack';
import { huntTargets, staggerHunter, hunterStrikeWindow } from './Hunter';
import { Stamina, canSpendStamina, spendStamina, regenerateStamina } from './Stamina';
import { COMBAT_ATTACK_ACTIVE, COMBAT_INVULNERABLE, TPC_STAGGER, LOCK_KEY } from './vocabulary';
import { PlatformerController2D, type PlatformerController2DData } from '../physics/PlatformerController2D';
import { q } from '../math/quat';
import { moveModeOf, restingMemory, standingOn, stepMovement, type MoveEnvironment, type MoveMemory, type MoveTuning } from './movement';
import { waterAt, type WaterAtPoint } from '../runtime/waterAt';
import { worldUnitScale } from '../ecs/worldUnits';
import { look as lookFirstPerson, move as moveFirstPerson, installViewModels, TouchLook } from './firstPersonSystems';
import type { World } from '../ecs/world';
import type { Entity, Quat, Vec3 } from '../types';
import { gravityAt } from '../physics3d/gravityField';
import { Playthrough } from '../runtime/playthrough';
import {
    ThirdPersonController, type ThirdPersonControllerData,
    desiredDirection, approachVelocity, facingYaw, turnToward, rootMotionVelocity, shortestAngleDelta,
    yawQuaternion, yawOfQuaternion, WORLD_BASIS, DODGE_KEY, ATTACK_KEY,
    TPC_SPEED, TPC_GROUNDED, TPC_DODGE, TPC_ATTACK, TPC_JUMP, TPC_SPRINT, type MoveBasis,
} from './ThirdPersonController';
import { modelFront } from './modelFront';
import { syncBuildIndex } from './buildIndex';
import { syncPieceZones } from './pieceZones';
import { PathTraffic, PathTrafficAPI } from './pathTraffic';
import { engineApi } from '../ecs/bridge/engineApi';
import {
    ThirdPersonCamera, type ThirdPersonCameraData,
    orbitOffset, cameraGroundBasis, dampFactor, clampPitch, thirdPersonFraming, blendFraming, type ThirdPersonFraming,
} from './ThirdPersonCamera';
import { Camera } from '../ecs/component';
import type { CameraData } from '../ecs/component.generated';
import { CameraDirector, shakeCamera } from '../camera/CameraDirector';

/**
 * Null unless the component is present and `active`. A zero delta does not mean inactive: a dodge has still moments.
 */
function rootMotionRequest(world: World, entity: Entity): AnimatorRootMotionData | null {
    if (!world.has(entity, AnimatorRootMotion)) return null;
    const data = world.get(entity, AnimatorRootMotion) as AnimatorRootMotionData;
    return data.active ? data : null;
}

/** Seconds the dodge key is held before it becomes a sprint. */
const SPRINT_HOLD = 0.22;

/** Per-controller state kept between fixed steps. */
interface ControllerFeel {
    cancellation?: number;
    jumpWasDown: boolean;
    dodgeWasDown: boolean;
    dodgeHeld: number;
    /** Stamina ran out mid-sprint: run until the key is released. */
    exhausted: boolean;
    sprinting: boolean;
    move: MoveMemory;
}

const feels = new WeakMap<World, Map<Entity, ControllerFeel>>();

/**
 * Sprint state used by the third-person camera and HUD. Active means the
 * controller requested sprint speed, even if a wall stopped the character.
 * Exhaustion lasts until the sprint input is released. Swimming and disabled
 * controllers report unavailable.
 * @experimental
 */
export function thirdPersonSprintState(world: World, entity: Entity): 'idle' | 'active' | 'exhausted' | 'unavailable' {
    const controller = world.has(entity, ThirdPersonController) ? world.get(entity, ThirdPersonController) : null;
    return sprintState(controller, feels.get(world)?.get(entity));
}

function sprintState(controller: ThirdPersonControllerData | null, feel: ControllerFeel | undefined) {
    if (!controller?.enabled || (controller.sprintSpeed ?? 0) <= 0 || feel?.move.mode === 'swim') return 'unavailable';
    return feel?.sprinting ? 'active' : feel?.exhausted ? 'exhausted' : 'idle';
}

function feelOf(world: World, entity: Entity): ControllerFeel {
    let byEntity = feels.get(world);
    if (!byEntity) { byEntity = new Map(); feels.set(world, byEntity); }
    let feel = byEntity.get(entity);
    if (!feel) {
        feel = { jumpWasDown: false, dodgeWasDown: false, dodgeHeld: 0, exhausted: false, sprinting: false, move: restingMemory() };
        byEntity.set(entity, feel);
    }
    return feel;
}

/** Inside an animation's invulnerable window, or dashing as a 2D platformer with `dashInvulnerable`. */
function untouchable(world: World, windows: MeleeWindowSource | null, entity: Entity): boolean {
    if (windows?.openWindow(entity, COMBAT_INVULNERABLE)) return true;
    if (!world.has(entity, PlatformerController2D)) return false;
    const platformer = world.get(entity, PlatformerController2D) as PlatformerController2DData;
    return !!platformer.dashing && platformer.dashInvulnerable !== false;
}

/**
 * Dash count each 2D platformer has paid for. A press on an empty bar is cancelled before the step, and each dash
 * that started is paid for after it, once.
 */
const paidDashes = new WeakMap<World, Map<Entity, number>>();

function paidOf(world: World): Map<Entity, number> {
    let paid = paidDashes.get(world);
    if (!paid) { paid = new Map(); paidDashes.set(world, paid); }
    return paid;
}

function refuseUnaffordableDashes(world: World): void {
    const paid = paidOf(world);
    for (const entity of world.getEntitiesWithComponents([PlatformerController2D, Stamina])) {
        const platformer = world.get(entity, PlatformerController2D) as PlatformerController2DData;
        // Seeded before the step, so the first dash is paid for too.
        if (!paid.has(entity)) paid.set(entity, platformer.dashCount ?? 0);
        if (!platformer.dashPressed) continue;
        if (!canSpendStamina(world.get(entity, Stamina))) {
            world.update(entity, PlatformerController2D, (p: PlatformerController2DData) => { p.dashPressed = false; });
        }
    }
}

function payForDashes(world: World): void {
    const paid = paidOf(world);
    for (const entity of world.getEntitiesWithComponents([PlatformerController2D, Stamina])) {
        const platformer = world.get(entity, PlatformerController2D) as PlatformerController2DData;
        const count = platformer.dashCount ?? 0;
        const before = paid.get(entity) ?? count;
        paid.set(entity, count);
        if (count > before) spendStamina(world, entity, (platformer.dashCost ?? 0) * (count - before));
    }
}

/** For root-motion walkers: the stick's ground direction and amount, and the animator speed eased toward it. */
const wishes = new Map<Entity, { x: number; z: number; amount: number; speed: number; back: boolean }>();

/**
 * The rotation standing +Y along the local up (from the gravity field) and its inverse; identity on a flat world.
 * On a planet the stick, heading, camera orbit and lock are worked out in this frame.
 */
interface StandFrame { flat: boolean; turn: Quat; back: Quat; up: readonly [number, number, number]; strength: number }
const FLAT_FRAME: StandFrame = { flat: true, turn: { w: 1, x: 0, y: 0, z: 0 }, back: { w: 1, x: 0, y: 0, z: 0 }, up: [0, 1, 0], strength: 0 };
function standFrameOf(world: World, entity: Entity): StandFrame {
    if (!world.has(entity, Transform)) return FLAT_FRAME;
    const at = (world.get(entity, Transform) as TransformData).worldPosition;
    const field = at ? gravityAt(world, at.x, at.y, at.z) : null;
    if (!field) return FLAT_FRAME;
    const turn = standingOn(field.up);
    return { flat: false, turn, back: q.conjugate(turn), up: field.up, strength: field.strength };
}
const outOf = (f: StandFrame, v: { x: number; y: number; z: number }): Vec3 => (f.flat ? { x: v.x, y: v.y, z: v.z } : q.rotate(f.turn, v));
const into = (f: StandFrame, v: { x: number; y: number; z: number }): Vec3 => (f.flat ? { x: v.x, y: v.y, z: v.z } : q.rotate(f.back, v));
/** Degrees about the frame's up. */
const headingIn = (f: StandFrame, rotation: Quat): number => yawOfQuaternion(f.flat ? rotation : q.mul(f.back, rotation));
const facingIn = (f: StandFrame, yaw: number): Quat => (f.flat ? yawQuaternion(yaw) : q.mul(f.turn, yawQuaternion(yaw)));
/** Three-axis world velocity; the movement step keeps only the part across up. */
function rootMotionWorld(driven: AnimatorRootMotionData): Vec3 {
    if (driven.deltaTime <= 0) return { x: 0, y: 0, z: 0 };
    const d = driven.deltaPosition as { x: number; y?: number; z: number };
    return { x: d.x / driven.deltaTime, y: (d.y ?? 0) / driven.deltaTime, z: d.z / driven.deltaTime };
}

/** Third-person characters always use the world's gravity. */
function thirdPersonTuning(data: ThirdPersonControllerData): MoveTuning {
    return {
        acceleration: data.acceleration, deceleration: data.deceleration, airControl: data.airControl, jumpSpeed: data.jumpSpeed,
        coyoteTime: data.coyoteTime ?? 0, jumpBuffer: data.jumpBuffer ?? 0, gravityScale: 1,
        swimSpeed: data.swimSpeed ?? 0, swimChest: data.swimChest ?? 30 * worldUnitScale(),
    };
}

/** Movement, facing and lock-on share the named camera or the first fallback. */
function controllerCamera(world: World, data: ThirdPersonControllerData): Entity | undefined {
    return data.camera && world.has(data.camera, ThirdPersonCamera)
        ? data.camera
        : world.getEntitiesWithComponents([ThirdPersonCamera])[0];
}

function basisFor(world: World, data: ThirdPersonControllerData): MoveBasis {
    if (!data.cameraRelative) return WORLD_BASIS;
    const named = controllerCamera(world, data);
    if (named === undefined) return WORLD_BASIS;
    return cameraGroundBasis((world.get(named, ThirdPersonCamera) as ThirdPersonCameraData).yaw);
}

/**
 * Turns the stick, in the camera's ground plane, into a velocity request. The vertical is left to the character
 * controller unless a jump starts one.
 */
export function requestMotion(
    world: World, input: InputState, dt: number,
    animator: AnimatorControllerAPI | null = null,
): void {
    const blocked = isControllerInputBlocked(input);
    for (const entity of world.getEntitiesWithComponents([ThirdPersonController, CharacterController3D])) {
        const data = world.get(entity, ThirdPersonController) as ThirdPersonControllerData;
        if (!data.enabled) continue;
        const feel = feelOf(world, entity);
        const cancellation = inputCancellationVersion(input);
        if (blocked || feel.cancellation !== cancellation) {
            feel.cancellation = cancellation;
            feel.jumpWasDown = feel.dodgeWasDown = feel.exhausted = false;
            feel.dodgeHeld = feel.move.jumpBuffered = 0;
        }
        const stick = controllerMoveInput(input, data);

        // With a sprint the dodge key sprints when held and dodges when tapped and released. Read the key's level,
        // which every fixed step sees, rather than its edges.
        const sprintSpeed = data.sprintSpeed ?? 0;
        const dodgeDown = !blocked && input.isKeyDown(DODGE_KEY);
        const virtualSprint = !blocked && data.virtualSprint ? input.getVirtual(data.virtualSprint).x > 0 : false;
        let dodgeAsked: boolean;
        if (sprintSpeed > 0) {
            dodgeAsked = !dodgeDown && feel.dodgeWasDown && feel.dodgeHeld < SPRINT_HOLD;
            if (dodgeDown) feel.dodgeHeld += dt;
            else { feel.dodgeHeld = 0; if (!virtualSprint) feel.exhausted = false; }
        } else {
            dodgeAsked = !blocked && input.isKeyPressed(DODGE_KEY);
        }
        feel.dodgeWasDown = dodgeDown;

        if (animator && world.has(entity, Animator)) {
            // A trigger, not a clip: the graph decides. Empty Stamina refuses before the graph hears of it.
            if (dodgeAsked && spendStamina(world, entity, data.dodgeCost ?? 0)) animator.setTrigger(entity, TPC_DODGE);
            if (!blocked && input.isKeyPressed(ATTACK_KEY) && spendStamina(world, entity, data.attackCost ?? 0)) {
                animator.setTrigger(entity, TPC_ATTACK);
            }
        }

        const character = world.get(entity, CharacterController3D) as CharacterController3DData;
        // In water to the chest it swims, whatever its animation says.
        const tuning = thirdPersonTuning(data);
        const frame = standFrameOf(world, entity);
        const up = frame.up;
        let water: WaterAtPoint | null = null;
        if (tuning.swimSpeed > 0 && world.has(entity, Transform)) {
            const at = (world.get(entity, Transform) as TransformData).worldPosition;
            water = waterAt(world, at.x + up[0] * tuning.swimChest, at.y + up[1] * tuning.swimChest, at.z + up[2] * tuning.swimChest);
        }
        const real = character.realVelocity;
        const env: MoveEnvironment = {
            onFloor: character.isOnFloor, up, velocity: { x: character.velocity.x, y: character.velocity.y, z: character.velocity.z },
            realVerticalSpeed: real.x * up[0] + real.y * up[1] + real.z * up[2],
            gravity: frame.flat ? 0 : -frame.strength, water,
        };
        // Last step's requested velocity, in the stand frame.
        const current = into(frame, character.velocity);
        const swimming = moveModeOf(feel.move, env, tuning) === 'swim';
        // Charge for a sprint only when it applies (not swimming), and tell the animator.
        const amount = Math.min(1, Math.hypot(stick.x, stick.y));
        let sprinting = !swimming && sprintSpeed > 0 && amount > 0 && !feel.exhausted
            && (virtualSprint || (dodgeDown && feel.dodgeHeld >= SPRINT_HOLD));
        if (sprinting && !spendStamina(world, entity, (data.sprintCost ?? 0) * dt)) {
            feel.exhausted = true;
            sprinting = false;
        }
        if ((sprintSpeed > 0 || feel.sprinting) && animator && world.has(entity, Animator)) {
            animator.setBool(entity, TPC_SPRINT, sprinting);
        }
        feel.sprinting = sprinting;
        const topSpeed = sprinting ? sprintSpeed : data.moveSpeed;
        // The stick or an animation in charge drives movement; the choice is made here, since the animator only
        // states requests, never positions.
        const driven = rootMotionRequest(world, entity);
        const direction = desiredDirection(stick, basisFor(world, data));
        // For a root-motion walker the stick is a wish, used later to tell the animator and turn the character.
        const byAnimation = data.rootMotion === true && world.has(entity, AnimatorRootMotion);
        if (byAnimation) {
            // The requested speed eases at the controller's rates so gaits change gradually. Turns up to a right
            // angle keep full speed (else every stick touch stumbles); beyond that it slows to none straight back.
            let along = 1;
            let back = false;
            if (amount > 0 && world.has(entity, Transform)) {
                const facing = headingIn(frame, (world.get(entity, Transform) as TransformData).rotation) + modelFront(world, entity);
                const error = shortestAngleDelta(facing, facingYaw(direction)) * Math.PI / 180;
                back = Math.cos(error) < 0;
                along = back ? 1 + Math.cos(error) : 1;
            }
            const wanted = amount * topSpeed * along;
            const was = wishes.get(entity)?.speed ?? 0;
            const rate = (wanted < was ? data.deceleration : data.acceleration) * dt;
            const speed = Math.abs(wanted - was) <= rate ? wanted : was + Math.sign(wanted - was) * rate;
            wishes.set(entity, { x: direction.x, z: direction.z, amount, speed, back });
        } else {
            wishes.delete(entity);
        }
        // A ground velocity that replaces the stick's push, if any.
        let drive: { x: number; y?: number; z: number } | null = null;
        if (swimming) {
            // In water the stick pushes; no gait walks a swimmer.
        } else if (driven && byAnimation && character.isOnFloor && wishes.get(entity)!.back) {
            // Turning back: the gait sets the speed and the stick the way. Following its facing it would drift a
            // stride or two sideways while coming round, so ease the velocity toward the stick instead.
            const pace = into(frame, rootMotionWorld(driven));
            const rate = Math.hypot(pace.x, pace.z);
            const wish = wishes.get(entity)!;
            const way = wish.amount > 0 ? { x: wish.x, z: wish.z } : rate > 1e-6 ? { x: pace.x / rate, z: pace.z / rate } : { x: 0, z: 0 };
            const turned = approachVelocity(
                { x: current.x, z: current.z }, { x: way.x * rate, z: way.z * rate },
                data.acceleration, data.deceleration, dt,
            );
            drive = outOf(frame, { x: turned.x, y: 0, z: turned.z });
        } else if (driven) {
            drive = frame.flat ? rootMotionVelocity(driven.deltaPosition, driven.deltaTime) : rootMotionWorld(driven);
        } else if (byAnimation && character.isOnFloor) {
            // Standing or between gaits: the stick may not push a character whose feet are not walking.
            const slowed = approachVelocity(
                { x: current.x, z: current.z }, { x: 0, z: 0 },
                data.acceleration, data.deceleration, dt,
            );
            drive = outOf(frame, { x: slowed.x, y: 0, z: slowed.z });
        }

        // Set the vertical only for a jump (0 is "walk"), never while an animation drives.
        const jumpDown = controllerJumpHeld(input, blocked);
        const jumpPressed = !blocked && (input.isKeyPressed('Space') || (jumpDown && !feel.jumpWasDown));
        feel.jumpWasDown = jumpDown;
        const way = outOf(frame, direction);
        const result = stepMovement(feel.move, {
            move: way, speed: swimming ? tuning.swimSpeed : topSpeed * amount,
            swim: { x: way.x * amount, y: way.y * amount, z: way.z * amount },
            rise: blocked ? 0 : (jumpDown ? 1 : 0) - (input.isKeyDown('ControlLeft') || input.isKeyDown('KeyC') ? 1 : 0),
            jumpPressed, jumpHeld: jumpDown, canJump: !driven, drive,
            affordJump: () => spendStamina(world, entity, data.jumpCost ?? 0),
        }, env, tuning, dt);
        feel.move = result.memory;
        const jumping = result.jumped;

        world.update(entity, CharacterController3D, (c: CharacterController3DData) => {
            c.velocity.x = result.velocity.x;
            c.velocity.z = result.velocity.z;
            c.velocity.y = result.velocity.y;
        });

        // The applied jump, as a trigger: this runs on the fixed clock and the animator on the frame's, so a level
        // could be missed between samples.
        if (jumping && animator && world.has(entity, Animator)) {
            animator.setTrigger(entity, TPC_JUMP);
        }
    }
}

/**
 * Tells the animator the speed the character reached, so walking into a wall reads as standing, and turns the
 * character to face where it actually went.
 */
export function observeMotion(world: World, animator: AnimatorControllerAPI | null, dt: number): void {
    for (const entity of world.getEntitiesWithComponents([ThirdPersonController, CharacterController3D])) {
        const data = world.get(entity, ThirdPersonController) as ThirdPersonControllerData;
        if (!data.enabled) continue;

        const character = world.get(entity, CharacterController3D) as CharacterController3DData;
        const frame = standFrameOf(world, entity);
        // Real velocity in the stand frame; across up is along the ground.
        const moved = into(frame, character.realVelocity);
        const speed = Math.hypot(moved.x, moved.z);
        const wish = wishes.get(entity);

        if (animator && world.has(entity, Animator)) {
            // A root-motion walker reports the requested speed: the gait makes the speed, so the reached speed
            // cannot pick the gait.
            const told = wish ? wish.speed : speed;
            animator.setFloat(entity, TPC_SPEED, told < data.idleThreshold ? 0 : told);
            animator.setBool(entity, TPC_GROUNDED, character.isOnFloor);
        }

        if (!world.has(entity, Transform)) continue;

        // The clip travels along the facing, so a root-motion walker steers by turning toward the stick.
        if (wish) {
            if (wish.amount <= 0) continue;
            const wanted = facingYaw({ x: wish.x, y: 0, z: wish.z });
            world.update(entity, Transform, (t: TransformData) => {
                const front = modelFront(world, entity);
                const turned = turnToward(headingIn(frame, t.rotation) + front, wanted, data.rotationSpeed, dt);
                const yaw = facingIn(frame, turned - front);
                t.rotation.w = yaw.w; t.rotation.x = yaw.x; t.rotation.y = yaw.y; t.rotation.z = yaw.z;
            });
            continue;
        }

        // A driving animation owns the yaw too; also facing the motion would fight it on a sideways dodge.
        const driven = rootMotionRequest(world, entity);
        if (driven) {
            if (driven.deltaTime <= 0) continue;
            // The animator reports per rendered frame; take this fixed step's share.
            const step = q.scaled(driven.deltaRotation, Math.min(dt / driven.deltaTime, 1));
            world.update(entity, Transform, (t: TransformData) => {
                const turned = q.normalize(q.mul(t.rotation, step));
                t.rotation.w = turned.w; t.rotation.x = turned.x;
                t.rotation.y = turned.y; t.rotation.z = turned.z;
            });
            continue;
        }

        // Locked on, it faces the foe whichever way it moves.
        const foe = lockedFoe(world, data);
        if (foe !== null) {
            const at = (world.get(foe, Transform) as TransformData).position;
            const from = (world.get(entity, Transform) as TransformData).position;
            const gap = into(frame, { x: at.x - from.x, y: at.y - from.y, z: at.z - from.z });
            if (Math.hypot(gap.x, gap.z) > 1e-6) {
                const toward = facingYaw({ x: gap.x, y: 0, z: gap.z });
                world.update(entity, Transform, (t: TransformData) => {
                    const front = modelFront(world, entity);
                    const yaw = facingIn(frame, turnToward(headingIn(frame, t.rotation) + front, toward, data.rotationSpeed, dt) - front);
                    t.rotation.w = yaw.w; t.rotation.x = yaw.x; t.rotation.y = yaw.y; t.rotation.z = yaw.z;
                });
            }
            continue;
        }

        // Face the actual motion, and hold the last heading when stopped.
        if (data.faceCameraForward || speed < data.idleThreshold) continue;
        const wanted = facingYaw({ x: moved.x, y: 0, z: moved.z });
        world.update(entity, Transform, (t: TransformData) => {
            const front = modelFront(world, entity);
            const turned = turnToward(headingIn(frame, t.rotation) + front, wanted, data.rotationSpeed, dt);
            const yaw = facingIn(frame, turned - front);
            t.rotation.w = yaw.w; t.rotation.x = yaw.x; t.rotation.y = yaw.y; t.rotation.z = yaw.z;
        });
    }
}

/** A sphere probe, so the eye stops short of a wall rather than touching it. */
function clearDistance(
    queries: Physics3DQueries | null, data: ThirdPersonCameraData,
    pivot: { x: number; y: number; z: number }, offset: { x: number; y: number; z: number },
): number {
    if (!data.obstruction || !queries || data.distance <= 0) return data.distance;
    const hit = queries.sphereCast(
        pivot, data.obstructionRadius,
        { x: offset.x * data.distance, y: offset.y * data.distance, z: offset.z * data.distance },
        data.obstructionLayers,
    );
    if (!hit) return data.distance;
    return Math.max(0, Math.min(data.distance, hit.fraction * data.distance));
}

/** Per-camera state kept between frames. */
interface CameraFeel {
    pointer?: { x: number; y: number };
    primaryDrag?: object;
    secondaryDrag?: object;
    lastRelease?: object;
    distance: number | null;
    /** Sprint field-of-view degrees this camera has added. */
    fovKick: number;
    /** Seconds since the pointer last turned the view. */
    idle: number;
    /** The eased framing so far; null before the first frame. */
    framing: ThirdPersonFraming | null;
    /** View field-of-view degrees this camera has added. */
    viewFov: number;
}

const cameraFeels = new WeakMap<World, Map<Entity, CameraFeel>>();

function cameraFeelOf(world: World, entity: Entity): CameraFeel {
    let byEntity = cameraFeels.get(world);
    if (!byEntity) { byEntity = new Map(); cameraFeels.set(world, byEntity); }
    let feel = byEntity.get(entity);
    if (!feel) { feel = { distance: null, fovKick: 0, idle: 0, framing: null, viewFov: 0 }; byEntity.set(entity, feel); }
    return feel;
}

/** Valid, has a Transform, and not down. */
function lockable(world: World, entity: Entity): boolean {
    if (!entity || !world.valid(entity) || !world.has(entity, Transform)) return false;
    return !world.has(entity, Health) || (world.get(entity, Health) as HealthData).current > 0;
}

/** A living foe within `range` and in front of the view, scored by distance with straight ahead preferred. */
export function pickLockTarget(
    world: World, target: Entity, yawDeg: number, range: number,
): Entity | null {
    const from = (world.get(target, Transform) as TransformData).position;
    const ahead = cameraGroundBasis(yawDeg).forward;
    // Measured along the ground: on a planet, across the target's up.
    const frame = standFrameOf(world, target);
    let best: Entity | null = null;
    let bestScore = Infinity;
    for (const candidate of world.getEntitiesWithComponents([Health, Transform])) {
        if (candidate === target || !lockable(world, candidate)) continue;
        const at = (world.get(candidate, Transform) as TransformData).position;
        const gap = into(frame, { x: at.x - from.x, y: at.y - from.y, z: at.z - from.z });
        const dx = gap.x, dz = gap.z;
        const distance = Math.hypot(dx, dz);
        if (distance > range || distance < 1e-6) continue;
        const facing = (dx * ahead.x + dz * ahead.z) / distance;
        if (facing < 0.3) continue;
        const score = distance * (2 - facing);
        if (score < bestScore) { bestScore = score; best = candidate; }
    }
    return best;
}

/** Degrees; the camera's forward is its -offset. */
function yawLookingAt(from: { x: number; z: number }, to: { x: number; z: number }): number | null {
    const dx = to.x - from.x, dz = to.z - from.z;
    if (Math.hypot(dx, dz) < 1e-6) return null;
    return Math.atan2(-dx, -dz) * 180 / Math.PI;
}

export function updateCameras(
    world: World, input: InputState, queries: Physics3DQueries | null, dt: number,
): void {
    for (const entity of world.getEntitiesWithComponents([ThirdPersonCamera, Transform])) {
        const data = world.get(entity, ThirdPersonCamera) as ThirdPersonCameraData;
        if (!data.enabled || !data.target || !world.has(data.target, Transform)) continue;
        const feel = cameraFeelOf(world, entity);
        const targetTransform = world.get(data.target, Transform) as TransformData;
        const here = targetTransform.position;
        // Orbit, shoulder and lock are worked out in the target's stand frame.
        const frame = standFrameOf(world, data.target);
        const along = (at: { x: number; y: number; z: number }): Vec3 => into(frame, { x: at.x - here.x, y: at.y - here.y, z: at.z - here.z });

        // A lock lasts while the foe is lockable and within 1.5x range; the lock key toggles it.
        let lockTarget = (data.lockTarget ?? 0) as Entity;
        const range = data.lockRange ?? 0;
        if (lockTarget && (!lockable(world, lockTarget) || (range > 0 && ((gap) => Math.hypot(gap.x, gap.z))(
            along((world.get(lockTarget, Transform) as TransformData).position)) > range * 1.5))) {
            lockTarget = 0 as Entity;
        }
        const blocked = isControllerInputBlocked(input);
        if (!blocked && range > 0 && input.isKeyPressed(LOCK_KEY)) {
            lockTarget = lockTarget ? 0 as Entity : (pickLockTarget(world, data.target, data.yaw, range) ?? 0 as Entity);
        }

        const pointer = input.getMousePosition();
        const primary = controllerDragOrigin(input, 0);
        const secondary = controllerDragOrigin(input, 2);
        const previous = primary && primary !== feel.primaryDrag ? primary
            : secondary && secondary !== feel.secondaryDrag ? secondary : feel.pointer;
        // Only a held button turns the camera, not a free pointer.
        const controller = world.has(data.target, ThirdPersonController) ? world.get(data.target, ThirdPersonController) : null;
        const drivesFacing = controller?.enabled && controller.faceCameraForward && controllerCamera(world, controller) === entity;
        const dragging = !blocked && ((primary !== null && input.isMouseButtonDown(0))
            || (secondary !== null && input.isMouseButtonDown(2)))
            && !(controller?.virtualMove && input.getTouchCount());
        let { yaw, pitch } = data;
        let dx = previous && dragging ? pointer.x - previous.x : 0;
        let dy = previous && dragging ? pointer.y - previous.y : 0;
        const ends = pointerDragEnds(input);
        if (ends) {
            // A touch host synthesizes a mouse release. A virtual stick game already owns the raw touch, including
            // the final sample.
            const custom = controller?.virtualMove && input.touchesEnded.size > 0;
            for (let i = ends.length - 1; i >= 0; i--) {
                const end = ends[i];
                if (end === feel.lastRelease) break;
                if (blocked || custom || isPanelDrag(end.origin)) continue;
                const held = end.origin === feel.primaryDrag || end.origin === feel.secondaryDrag;
                const from = held && feel.pointer ? feel.pointer : end.origin;
                dx += end.x - from.x;
                dy += end.y - from.y;
            }
            feel.lastRelease = ends[ends.length - 1];
        }
        feel.primaryDrag = primary ?? undefined;
        feel.secondaryDrag = secondary ?? undefined;
        feel.pointer = { x: pointer.x, y: pointer.y };
        const turned = dx !== 0 || dy !== 0;
        if (turned) {
            // While locked the foe sets the yaw; the pointer still sets the pitch.
            if (!lockTarget) yaw -= dx * data.sensitivity;
            pitch = clampPitch(pitch + dy * data.sensitivity,
                               data.minPitch, data.maxPitch);
        }
        feel.idle = turned ? 0 : feel.idle + dt;

        if (lockTarget) {
            const wanted = yawLookingAt({ x: 0, z: 0 }, along((world.get(lockTarget, Transform) as TransformData).position));
            if (wanted !== null) yaw += shortestAngleDelta(yaw, wanted) * dampFactor(data.lockTurnRate ?? 0, dt);
        } else if (!drivesFacing && (data.recenterDelay ?? 0) > 0 && feel.idle >= (data.recenterDelay ?? 0)
                   && world.has(data.target, CharacterController3D)) {
            // Left alone, the view swings round behind a moving target.
            const moved = into(frame, (world.get(data.target, CharacterController3D) as CharacterController3DData).realVelocity);
            const going = Math.hypot(moved.x, moved.z);
            const idle = controller?.idleThreshold ?? 0;
            if (going > Math.max(idle, 1e-6)) {
                yaw += shortestAngleDelta(yaw, facingYaw({ x: moved.x, y: 0, z: moved.z })) * dampFactor(1.4, dt);
            }
        }
        if (yaw !== data.yaw || pitch !== data.pitch || lockTarget !== (data.lockTarget ?? 0)) {
            world.update(entity, ThirdPersonCamera, (c: ThirdPersonCameraData) => {
                c.yaw = yaw; c.pitch = pitch;
                if (c.lockTarget !== undefined || lockTarget) c.lockTarget = lockTarget;
            });
        }

        if (!lockTarget && drivesFacing) {
            const facing = facingIn(frame, yaw - modelFront(world, data.target));
            world.update(data.target, Transform, t => { t.rotation = facing; });
        }

        // Ease toward the requested view's framing.
        const sprinting = sprintState(controller, feels.get(world)?.get(data.target)) === 'active';
        const goal = thirdPersonFraming(data, sprinting);
        const framing = feel.framing === null ? goal : blendFraming(feel.framing, goal, dampFactor(data.viewDamping ?? 0, dt));
        feel.framing = framing;
        const framed: ThirdPersonCameraData = { ...data, distance: framing.distance, shoulder: framing.shoulder, targetOffset: framing.targetOffset };

        const lift = outOf(frame, framed.targetOffset);
        let pivot = {
            x: here.x + lift.x,
            y: here.y + lift.y,
            z: here.z + lift.z,
        };
        // Over the shoulder: shift the pivot aside, no further than a wall beside it allows.
        let side = framed.shoulder ?? 0;
        if (side !== 0) {
            const right = outOf(frame, cameraGroundBasis(yaw).right);
            if (data.obstruction && queries) {
                const hit = queries.sphereCast(pivot, data.obstructionRadius,
                    { x: right.x * side, y: right.y * side, z: right.z * side }, data.obstructionLayers);
                if (hit) side *= Math.max(0, Math.min(1, hit.fraction));
            }
            pivot = { x: pivot.x + right.x * side, y: pivot.y + right.y * side, z: pivot.z + right.z * side };
        }
        // The view's pitch offset applies to the boom and sight line, not to the player's orbit.
        const viewPitch = framing.pitchOffset ? clampPitch(pitch + framing.pitchOffset, data.minPitch, data.maxPitch) : pitch;
        const offset = outOf(frame, orbitOffset(yaw, viewPitch));
        // Pull in at once so nothing comes between; ease back out so a passed pillar does not snap the view.
        const clear = clearDistance(queries, framed, pivot, offset);
        const distance = feel.distance === null || clear < feel.distance
            ? clear
            : feel.distance + (clear - feel.distance) * dampFactor(data.recoverDamping ?? 0, dt);
        feel.distance = distance;
        const wanted = {
            x: pivot.x + offset.x * distance,
            y: pivot.y + offset.y * distance,
            z: pivot.z + offset.z * distance,
        };

        const k = dampFactor(data.followDamping, dt);
        world.update(entity, Transform, (t: TransformData) => {
            t.position.x += (wanted.x - t.position.x) * k;
            t.position.y += (wanted.y - t.position.y) * k;
            t.position.z += (wanted.z - t.position.z) * k;
            // Look back down the offset: positive pitch (camera above) is a negative turn about X.
            const half = { p: -viewPitch * Math.PI / 360, y: yaw * Math.PI / 360 };
            const cp = Math.cos(half.p), sp = Math.sin(half.p);
            const cy = Math.cos(half.y), sy = Math.sin(half.y);
            const look = { w: cp * cy, x: sp * cy, y: cp * sy, z: -sp * sy };
            const r = frame.flat ? look : q.mul(frame.turn, look);
            t.rotation.w = r.w;
            t.rotation.x = r.x;
            t.rotation.y = r.y;
            t.rotation.z = r.z;
        });

        // View and sprint field-of-view changes are applied as deltas, so a field of view the game sets is kept.
        if ((framing.fov !== 0 || feel.viewFov !== 0) && world.has(entity, Camera)) {
            const delta = framing.fov - feel.viewFov;
            if (delta !== 0) world.update(entity, Camera, (c: CameraData) => { c.fov += delta; });
            feel.viewFov = framing.fov;
        }

        const sprintFov = data.sprintFov ?? 0;
        if ((sprintFov > 0 || feel.fovKick !== 0) && world.has(entity, Camera)) {
            const goal = sprinting ? sprintFov : 0;
            const kick = Math.abs(goal - feel.fovKick) < 1e-3 ? goal : feel.fovKick + (goal - feel.fovKick) * dampFactor(data.fovDamping ?? 0, dt);
            if (kick !== feel.fovKick) {
                const delta = kick - feel.fovKick;
                world.update(entity, Camera, (c: CameraData) => { c.fov += delta; });
                feel.fovKick = kick;
            }
        }
    }
}

/** The foe the controller's camera is locked onto, or null. */
function lockedFoe(world: World, data: ThirdPersonControllerData): Entity | null {
    const camera = controllerCamera(world, data);
    if (camera === undefined) return null;
    const lock = ((world.get(camera, ThirdPersonCamera) as ThirdPersonCameraData).lockTarget ?? 0) as Entity;
    return lock && lockable(world, lock) ? lock : null;
}

export class GameplayPlugin implements Plugin {
    name = 'gameplay';
    private offDespawn_: (() => void) | null = null;
    private offViewModels_: (() => void) | null = null;
    /** Per App, not per module: two Apps in one process must not share swings. */
    private readonly attacks_ = new MeleeAttacks();
    /** A hit stop: real seconds left and the time scale to restore. */
    private readonly hold_ = { left: 0, restore: 1, active: false, app: null as App | null };

    /**
     * Sets Time.scale to 0 for @p seconds of real time, then restores it. A scale the game changed meanwhile is kept.
     */
    private holdFor_(app: App, seconds: number): void {
        if (!(seconds > 0)) return;
        const time = app.getResource(Time);
        if (!this.hold_.active) {
            this.hold_.restore = time.scale;
            this.hold_.active = true;
            this.hold_.app = app;
            time.scale = 0;
        }
        this.hold_.left = Math.max(this.hold_.left, seconds);
    }

    private releaseHold_(time: TimeData, elapsed: number): void {
        if (!this.hold_.active) return;
        this.hold_.left -= elapsed;
        if (this.hold_.left > 0) return;
        this.hold_.active = false;
        this.hold_.app = null;
        if (time.scale === 0) time.scale = this.hold_.restore;
    }

    build(app: App): void {
        const world = app.world;
        // Always present, so a driver can tell "publishes nothing" from "the seam is broken".
        app.insertResource(Playthrough, { facts: {} });
        const attacks = this.attacks_;
        this.offDespawn_ = world.onDespawn((entity: Entity) => {
            attacks.forget(entity);
            feels.get(world)?.delete(entity);
            cameraFeels.get(world)?.delete(entity);
            paidDashes.get(world)?.delete(entity);
        });

        // Before anything reads the clock: count a hit stop down in real time.
        app.addSystemToSchedule(Schedule.First, defineSystem(
            [Res(Time)],
            (time: TimeData) => { this.releaseHold_(app.getResource(Time), time.unscaledDelta); },
            { name: 'HitStopSystem' },
        ), { runIf: playModeOnly });

        // `?? {}`: a host with no engine core still gets the resource, and every call on it answers "none".
        const traffic = new PathTrafficAPI(world, engineApi(app) ?? {});
        app.insertResource(PathTraffic, traffic);
        app.addSystemToSchedule(Schedule.First, defineSystem(
            [Res(Time)],
            (time: TimeData) => { if (traffic.followsTime && traffic.running_) traffic.setClock(time.elapsed); },
            { name: 'PathTrafficClockSystem' },
        ), { runIf: playModeOnly });

        app.addSystemToSchedule(Schedule.Update, defineSystem(
            [Res(Time)],
            (time: TimeData) => {
                regenerateStamina(world, time.delta);
                tickHealth(world, time.delta);
            },
            { name: 'CombatClockSystem' },
        ), { runIf: playModeOnly });

        app.addSystemToSchedule(Schedule.Last, defineSystem(
            [],
            () => { syncBuildIndex(world); syncPieceZones(world); },
            { name: 'BuildIndexSystem' },
        ));

        // Dash stamina: refuse on an empty bar before the step, pay after it.
        app.addSystemToSchedule(Schedule.FixedPreUpdate, defineSystem(
            [],
            () => { refuseUnaffordableDashes(world); },
            { name: 'DashStaminaGateSystem' },
        ), { runIf: playModeOnly });
        app.addSystemToSchedule(Schedule.FixedPostUpdate, defineSystem(
            [],
            () => { payForDashes(world); },
            { name: 'DashStaminaPaySystem' },
        ), { runIf: playModeOnly });

        // Before this frame's animator: the events are last frame's and the joints still hold the pose that posted
        // them.
        app.addSystemToSchedule(Schedule.PreUpdate, defineSystem(
            [EventReader(AnimatorEvent), EventWriter(Damage)],
            (
                events: Iterable<AnimatorEventPayload>,
                damage: EventWriterInstance<DamagePayload>,
            ) => {
                const queries = app.hasResource(Physics3D) ? app.getResource(Physics3D) : null;
                resolveMeleeHits(world, attacks, queries, events, damage);
                // A self-timed hunter has no clip window, so its strike phase stands in.
                const animated = app.hasResource(AnimatorController) ? app.getResource(AnimatorController) : null;
                const windows: MeleeWindowSource = {
                    openWindow: (entity, name) => animated?.openWindow(entity, name)
                        ?? (name === COMBAT_ATTACK_ACTIVE ? hunterStrikeWindow(world, entity) : null),
                };
                sweepMeleeWindows(world, attacks, queries, windows, damage);
            },
            { name: 'MeleeAttackSystem' },
        ), { runIf: playModeOnly });

        // Damage reaches Health only here, as requests rather than calls from whatever swung.
        app.addSystemToSchedule(Schedule.PreUpdate, defineSystem(
            [EventReader(Damage)],
            (blows: Iterable<DamagePayload>) => {
                const animator = app.hasResource(AnimatorController) ? app.getResource(AnimatorController) : null;
                const outcome = applyDamage(world, blows, (entity) => untouchable(world, animator, entity));
                for (const entity of outcome.staggered) {
                    staggerHunter(world, entity);
                    if (animator && world.has(entity, Animator)) animator.setTrigger(entity, TPC_STAGGER);
                }
                // Only landed blows trigger hit stop.
                let stop = 0;
                for (const blow of outcome.landed) {
                    if (!world.valid(blow.source) || !world.has(blow.source, MeleeAttack)) continue;
                    stop = Math.max(stop, (world.get(blow.source, MeleeAttack) as MeleeAttackData).hitStop ?? 0);
                }
                if (stop > 0) this.holdFor_(app, stop);
                // Shake a camera on the victim fully, on the attacker by half.
                let shake = 0;
                for (const camera of world.getEntitiesWithComponents([ThirdPersonCamera])) {
                    const view = world.get(camera, ThirdPersonCamera) as ThirdPersonCameraData;
                    if (!view.enabled || !(view.hitShake && view.hitShake > 0)) continue;
                    for (const blow of outcome.landed) {
                        if (blow.target === view.target) shake = Math.max(shake, view.hitShake);
                        else if (blow.source === view.target) shake = Math.max(shake, view.hitShake * 0.5);
                    }
                }
                if (shake > 0 && app.hasResource(CameraDirector)) shakeCamera(app, { amplitude: shake, rotation: 0.6, frequency: 24, duration: 0.3 });
            },
            { name: 'DamageSystem' },
        ), { runIf: playModeOnly });

        // Between perception and navigation (Update), so a destination is planned the frame it is chosen.
        app.addSystemToSchedule(Schedule.PreUpdate, defineSystem(
            [Res(Time)],
            (time: TimeData) => {
                const animator = app.hasResource(AnimatorController)
                    ? app.getResource(AnimatorController) : null;
                huntTargets(world, animator, TPC_ATTACK, time.delta, animator);
            },
            { name: 'HunterSystem' },
        ), { runAfter: ['PerceptionSystem'], runIf: playModeOnly });

        app.addSystemToSchedule(Schedule.FixedPreUpdate, defineSystem(
            [Res(Time), Res(Input)],
            (time: TimeData, input: InputState) => {
                const animator = app.hasResource(AnimatorController)
                    ? app.getResource(AnimatorController) : null;
                requestMotion(world, input, time.fixedDelta, animator);
            },
            { name: 'ThirdPersonControllerSystem' },
        ), { runIf: playModeOnly });

        // Look per frame (the pointer moves between steps); move on the fixed clock.
        const touchLook = new TouchLook();
        app.addSystemToSchedule(Schedule.Update, defineSystem(
            [Res(Time), Res(Input)],
            (time: TimeData, input: InputState) => { lookFirstPerson(world, input, time.delta, touchLook); },
            { name: 'FirstPersonLookSystem' },
        ), { runIf: playModeOnly });
        app.addSystemToSchedule(Schedule.FixedPreUpdate, defineSystem(
            [Res(Time), Res(Input)],
            (time: TimeData, input: InputState) => {
                const queries = app.hasResource(Physics3D) ? app.getResource(Physics3D) : null;
                // World gravity in world units per second squared, for players with their own gravityScale.
                const config = app.hasResource(Physics3DRuntime) ? app.getResource(Physics3DRuntime).config : null;
                moveFirstPerson(world, input, queries, time.fixedDelta, config ? config.gravity.y * config.pixelsPerUnit : 0);
            },
            { name: 'FirstPersonControllerSystem' },
        ), { runIf: playModeOnly });
        this.offViewModels_ = installViewModels(app);

        app.addSystemToSchedule(Schedule.FixedPostUpdate, defineSystem(
            [Res(Time)],
            (time: TimeData) => {
                const animator = app.hasResource(AnimatorController)
                    ? app.getResource(AnimatorController) : null;
                observeMotion(world, animator, time.fixedDelta);
            },
            { name: 'ThirdPersonObserveSystem' },
        ), { runIf: playModeOnly });

        app.addSystemToSchedule(Schedule.PostUpdate, defineSystem(
            [Res(Time), Res(Input)],
            (time: TimeData, input: InputState) => {
                const queries = app.hasResource(Physics3D) ? app.getResource(Physics3D) : null;
                updateCameras(world, input, queries, time.delta);
            },
            { name: 'ThirdPersonCameraSystem' },
        ), { runIf: playModeOnly });
    }

    cleanup(): void {
        // A hit stop left active would freeze the game after this plugin is gone.
        if (this.hold_.active && this.hold_.app?.hasResource(Time)) {
            const time = this.hold_.app.getResource(Time);
            if (time.scale === 0) time.scale = this.hold_.restore;
        }
        this.hold_.active = false;
        this.hold_.app = null;
        this.offDespawn_?.();
        this.offDespawn_ = null;
        this.offViewModels_?.();
        this.offViewModels_ = null;
        this.attacks_.clear();
    }
}

export const gameplayPlugin = new GameplayPlugin();
