// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    firstPersonSystems.ts
 * @brief   Per-frame first-person systems: look, move, crouch, and the view model camera.
 */
import type { App } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { playModeOnly } from '../ecs/env';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import { Camera, Children, Transform, type ChildrenData, type TransformData } from '../ecs/component';
import { ClearFlags, ProjectionType } from '../wasm/wasm.generated';
import type { InputState, TouchPoint } from '../input/input';
import { touchEndPress, touchReleases } from '../input/touchEdges';
import { controllerJumpHeld, controllerMoveInput, isControllerInputBlocked, isControllerMouseButtonDown } from './controllerInput';
import { CharacterController3D, type CharacterController3DData } from '../physics3d/Physics3DComponents';
import type { Physics3DQueries } from '../physics3d/Physics3DQueries';
import { Device } from '../device';
import { moveModeOf, standingOn, stepMovement, swimTarget, type MoveEnvironment, type MoveIntent, type MoveMemory, type MoveTuning } from './movement';
import { waterAt } from '../runtime/waterAt';
import { gravityAt } from '../physics3d/gravityField';
import { q } from '../math/quat';
import {
    FirstPersonController, FirstPersonViewModel, lookAfter, pitchRotation, walkDirection, yawRotation, crouchAfter,
    type FirstPersonControllerData, type FirstPersonViewModelData,
} from './FirstPersonController';

const WALK_KEYS = { arrowKeys: true };

const wantsCrouch = (input: InputState): boolean => input.isKeyDown('ControlLeft') || input.isKeyDown('KeyC');
/** A swimmer's rise: Space up, the crouch keys down. */
const upDown = (input: InputState): number => (input.isKeyDown('Space') ? 1 : 0) - (wantsCrouch(input) ? 1 : 0);

export { standingOn };

/** The stick turned to where the swimmer looks (`yaw`, `pitch` in degrees), in three axes. */
export function swimWay(stick: { x: number; y: number }, yaw: number, pitch: number): { x: number; y: number; z: number } {
    const forward = walkDirection({ x: 0, y: 1 }, yaw), right = walkDirection({ x: 1, y: 0 }, yaw);
    const p = pitch * Math.PI / 180, flat = Math.cos(p);
    return { x: forward.x * stick.y * flat + right.x * stick.x, y: stick.y * Math.sin(p), z: forward.z * stick.y * flat + right.z * stick.x };
}

/** `rise` is 1, 0 or -1; `under` is world units below the surface, which it floats up toward when idle. */
export function swimVelocity(stick: { x: number; y: number }, yaw: number, pitch: number, rise: number, under: number, speed: number): { x: number; y: number; z: number } {
    return swimTarget(swimWay(stick, yaw, pitch), rise, under, speed);
}

const Y_UP = [0, 1, 0] as const;

function tuningOf(data: FirstPersonControllerData): MoveTuning {
    return {
        acceleration: data.acceleration, deceleration: data.deceleration, airControl: data.airControl, jumpSpeed: data.jumpSpeed,
        coyoteTime: data.coyoteTime ?? 0, jumpBuffer: data.jumpBuffer ?? 0, gravityScale: data.gravityScale ?? 1,
        swimSpeed: data.swimSpeed, swimChest: data.swimChest,
    };
}

function cameraOf(world: World, entity: Entity, data: FirstPersonControllerData): Entity | null {
    if (data.camera > 0 && world.valid(data.camera) && world.has(data.camera, Camera)) return data.camera;
    if (!world.has(entity, Children)) return null;
    for (const c of (world.get(entity, Children) as ChildrenData).entities) if (world.valid(c) && world.has(c, Camera)) return c;
    return null;
}

/** Tracks fingers that began far enough across the screen to look, and where each was last seen. */
export class TouchLook {
    // The same id may have both an old release and a new press this frame.
    private readonly last_ = new WeakMap<TouchPoint, { x: number; y: number } | null>();

    reset(input: InputState): void {
        for (const point of input.touches.values()) this.last_.set(point, null);
        for (const point of touchReleases(input)) this.last_.set(point, null);
    }

    /** Movement of the looking fingers since the last call. */
    delta(input: InputState, from: number): { x: number; y: number } {
        let dx = 0, dy = 0;
        // A host can deliver the last movement only on lift, or fit a whole
        // flick between frames. Match it to its own press before reading live ids.
        for (const end of touchReleases(input)) {
            let was = this.last_.get(end);
            if (was === undefined) {
                const press = touchEndPress(end, input.touchesStarted.get(end.id));
                if (press && press.x >= from) was = press;
            }
            if (was) { dx += end.x - was.x; dy += end.y - was.y; }
            this.last_.set(end, null);
        }
        for (const t of input.touches.values()) {
            const start = input.touchesStarted.get(t.id);
            if (start && start.x >= from && !this.last_.has(t)) this.last_.set(t, { x: start.x, y: start.y });
            const was = this.last_.get(t);
            if (!was) continue;
            dx += t.x - was.x; dy += t.y - was.y;
            was.x = t.x; was.y = t.y;
        }
        return { x: dx, y: dy };
    }
}

/** Updates yaw and pitch, turns the body and the camera, and eases the eye height. */
export function look(world: World, input: InputState, dt: number, touch: TouchLook): void {
    const blocked = isControllerInputBlocked(input);
    if (blocked) touch.reset(input);
    for (const entity of world.getEntitiesWithComponents([FirstPersonController, Transform])) {
        const data = world.get(entity, FirstPersonController) as FirstPersonControllerData;
        if (!data.enabled) continue;

        let dx = 0, dy = 0;
        const locked = data.pointerLock && Device.state().pointerLocked;
        if (!blocked && data.pointerLock && !locked && input.isMouseButtonPressed(0)) void Device.pointerLock(true);
        const dragging = isControllerMouseButtonDown(input, 0);
        if ((!blocked && locked) || (!data.pointerLock && dragging)) {
            const m = input.getMouseDelta();
            dx += m.x * data.lookSensitivity; dy += m.y * data.lookSensitivity;
        }
        if (!blocked && data.touchLook) {
            const t = touch.delta(input, data.touchLookFrom);
            dx += t.x * data.touchSensitivity; dy += t.y * data.touchSensitivity;
        }
        const next = lookAfter(data.yaw, data.pitch, dx, dy, 1, data.pitchMin, data.pitchMax);

        const target = data.crouching ? data.crouchEyeHeight : data.eyeHeight;
        let eye = data.eye < 0 ? target : data.eye;
        const step = data.eyeSpeed * dt;
        eye = Math.abs(target - eye) <= step ? target : eye + Math.sign(target - eye) * step;

        world.update(entity, FirstPersonController, (c: FirstPersonControllerData) => { c.yaw = next.yaw; c.pitch = next.pitch; c.eye = eye; });
        const body = world.get(entity, Transform) as TransformData;
        // On a planet the body stands along the planet's up and yaws about it.
        const at = body.worldPosition;
        const turn = q.mul(standingOn(gravityAt(world, at.x, at.y, at.z)?.up ?? null), yawRotation(next.yaw));
        body.rotation.x = turn.x; body.rotation.y = turn.y; body.rotation.z = turn.z; body.rotation.w = turn.w;
        world.set(entity, Transform, body);

        const eyeEntity = cameraOf(world, entity, data);
        if (eyeEntity !== null && world.has(eyeEntity, Transform)) {
            const t = world.get(eyeEntity, Transform) as TransformData;
            const tilt = pitchRotation(next.pitch);
            t.rotation.x = tilt.x; t.rotation.y = tilt.y; t.rotation.z = tilt.z; t.rotation.w = tilt.w;
            t.position.x = 0; t.position.y = eye; t.position.z = 0;
            world.set(eyeEntity, Transform, t);
        }
    }
}

/** Runs before the physics step: sets the character's velocity and handles crouch rebuilds. */
export function move(world: World, input: InputState, queries: Physics3DQueries | null, dt: number, gravity = 0): void {
    const blocked = isControllerInputBlocked(input);
    for (const entity of world.getEntitiesWithComponents([FirstPersonController, CharacterController3D])) {
        const data = world.get(entity, FirstPersonController) as FirstPersonControllerData;
        if (!data.enabled) continue;
        const character = world.get(entity, CharacterController3D) as CharacterController3DData;
        const standHalf = data.standHalfHeight > 0 ? data.standHalfHeight : character.halfHeight;

        // The capsule was disabled last step; re-enabling it rebuilds it at the new height.
        if (data.rebuild === 1) {
            world.update(entity, CharacterController3D, (c: CharacterController3DData) => { c.enabled = true; });
            world.update(entity, FirstPersonController, (c: FirstPersonControllerData) => { c.rebuild = 0; });
            continue;
        }

        const body = world.get(entity, Transform) as TransformData;
        // On a planet, the push, the dive and the headroom are all in the frame standing on the planet's up.
        const centre = body.worldPosition;
        const field = gravityAt(world, centre.x, centre.y, centre.z);
        const up = field?.up ?? Y_UP;
        const frame = standingOn(field?.up ?? null);
        const turned = (v: { x: number; y: number; z: number }) => q.rotate(frame, v);
        const chest = { x: centre.x + up[0] * data.swimChest, y: centre.y + up[1] * data.swimChest, z: centre.z + up[2] * data.swimChest };
        const real = character.realVelocity;
        const env: MoveEnvironment = {
            onFloor: character.isOnFloor, up, velocity: { x: character.velocity.x, y: character.velocity.y, z: character.velocity.z },
            realVerticalSpeed: real.x * up[0] + real.y * up[1] + real.z * up[2],
            gravity: field ? -field.strength : gravity, water: data.swimSpeed > 0 ? waterAt(world, chest.x, chest.y, chest.z) : null,
        };
        const memory: MoveMemory = {
            mode: data.swimming ? 'swim' : character.isOnFloor ? 'ground' : 'air', airTime: data.airTime ?? 0, jumpBuffered: data.jumpHeld ?? 0, jumped: !!data.jumped,
        };
        if (blocked) memory.jumpBuffered = 0;
        const tuning = tuningOf(data);
        const swimming = moveModeOf(memory, env, tuning) === 'swim';

        // In water the crouch keys dive instead.
        if (!swimming) {
            const roomToStand = (): boolean => {
                if (!queries) return true;
                // From the crouched capsule's top, up as far as standing would reach plus a margin.
                const lift = data.crouchHalfHeight + character.radius, reach = (standHalf - data.crouchHalfHeight) + 2;
                const top = { x: centre.x + up[0] * lift, y: centre.y + up[1] * lift, z: centre.z + up[2] * lift };
                return queries.raycast(top, { x: up[0] * reach, y: up[1] * reach, z: up[2] * reach }) === null;
            };
            const crouching = blocked ? data.crouching : crouchAfter(data.crouching, wantsCrouch(input), data.crouching ? roomToStand() : true);
            if (crouching !== data.crouching) {
                // Keep the feet in place: shift the centre by the half-height change and rebuild the capsule.
                const half = crouching ? data.crouchHalfHeight : standHalf;
                const shift = half - character.halfHeight;
                world.update(entity, CharacterController3D, (c: CharacterController3DData) => { c.halfHeight = half; c.enabled = false; });
                const t = world.get(entity, Transform) as TransformData;
                t.position.x += up[0] * shift; t.position.y += up[1] * shift; t.position.z += up[2] * shift;
                world.set(entity, Transform, t);
                world.update(entity, FirstPersonController, (c: FirstPersonControllerData) => {
                    c.crouching = crouching; c.rebuild = 1; if (c.standHalfHeight <= 0) c.standHalfHeight = standHalf;
                });
                continue;
            }
        }
        if (data.standHalfHeight <= 0) world.update(entity, FirstPersonController, (c: FirstPersonControllerData) => { c.standHalfHeight = standHalf; });

        const stick = controllerMoveInput(input, WALK_KEYS);
        const sprint = !blocked && input.isKeyDown('ShiftLeft') ? data.sprintMultiplier : 1;
        const walk = walkDirection(stick, data.yaw);
        const intent: MoveIntent = {
            move: turned({ x: walk.x, y: 0, z: walk.z }),
            speed: swimming ? data.swimSpeed * sprint : data.moveSpeed * (data.crouching ? data.crouchMultiplier : sprint),
            swim: turned(swimWay(stick, data.yaw, data.pitch)), rise: blocked ? 0 : upDown(input),
            jumpPressed: !blocked && input.isKeyPressed('Space'), jumpHeld: controllerJumpHeld(input, blocked), canJump: !data.crouching,
        };
        const result = stepMovement(memory, intent, env, tuning, dt);
        world.update(entity, CharacterController3D, (c: CharacterController3DData) => {
            c.velocity.x = result.velocity.x; c.velocity.y = result.velocity.y; c.velocity.z = result.velocity.z;
        });
        world.update(entity, FirstPersonController, (c: FirstPersonControllerData) => {
            c.airTime = result.memory.airTime; c.jumpHeld = result.memory.jumpBuffered; c.jumped = result.memory.jumped;
            c.swimming = result.mode === 'swim';
        });
    }
}

/** Keeps a child view model camera under each camera carrying `FirstPersonViewModel`. Returns the uninstaller. */
export function installViewModels(app: App): () => void {
    const world = app.world;
    const cameras = new Map<Entity, Entity>();
    const off = world.onDespawn((entity: Entity) => {
        const own = cameras.get(entity);
        cameras.delete(entity);
        if (own !== undefined && world.valid(own)) world.despawn(own);
    });
    app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
        for (const entity of world.getEntitiesWithComponents([FirstPersonViewModel, Camera])) {
            const model = world.get(entity, FirstPersonViewModel) as FirstPersonViewModelData;
            const mask = (1 << (model.layer & 31)) >>> 0;
            const parent = world.get(entity, Camera) as { priority: number; cullingMask: number };
            let child = cameras.get(entity);
            if (child === undefined || !world.valid(child)) {
                child = world.spawn('ViewModel');
                world.insert(child, Transform, {});
                world.setParent(child, entity);
                world.insert(child, Camera, {});
                cameras.set(entity, child);
            }
            const without = (parent.cullingMask & ~mask) >>> 0;
            if (parent.cullingMask !== without) world.update(entity, Camera, (c: { cullingMask: number }) => { c.cullingMask = without; });
            const own = world.get(child, Camera) as { projectionType: number; fov: number; nearPlane: number; farPlane: number; priority: number; cullingMask: number; clearFlags: number; isActive: boolean };
            if (own.projectionType !== ProjectionType.Perspective || own.fov !== model.fov || own.nearPlane !== model.nearPlane || own.farPlane !== model.farPlane || own.cullingMask !== mask
                || own.priority !== parent.priority + 1 || own.clearFlags !== ClearFlags.Depth || !own.isActive) {
                world.update(child, Camera, (c: typeof own) => {
                    c.projectionType = ProjectionType.Perspective; c.fov = model.fov; c.nearPlane = model.nearPlane; c.farPlane = model.farPlane; c.cullingMask = mask;
                    c.priority = parent.priority + 1; c.clearFlags = ClearFlags.Depth; c.isActive = true;
                });
            }
        }
    }, { name: 'FirstPersonViewModelSystem' }), { runIf: playModeOnly });
    return off;
}
