// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The claim: what the player asks for and what the character did are different
 * things, and only the second one reaches the animator or the transform.
 */
import { describe, it, expect } from 'vitest';
import {
    ThirdPersonController, ThirdPersonCamera, requestMotion, observeMotion, updateCameras,
    TPC_SPEED, TPC_GROUNDED, TPC_DODGE, cameraGroundBasis, desiredDirection, approachVelocity,
    facingYaw, turnToward, rootMotionVelocity, DODGE_KEY,
    type ThirdPersonControllerData, type ThirdPersonCameraData,
} from '../src/gameplay';
import { CharacterController3D, type CharacterController3DData } from '../src/physics3d/Physics3DComponents';
import {
    Animator, AnimatorControllerAPI, AnimatorRootMotion,
    type AnimatorData, type AnimatorRootMotionData,
} from '../src/animation';
import { Transform, type TransformData } from '../src/ecs/component';
import { q } from '../src/math/quat';
import { setGravityField } from '../src/physics3d/gravityField';
import { controllerMoveInput, isControllerInputBlocked, isControllerMouseButtonDown, setControllerInputBlocked } from '../src/gameplay';
import { InputState, inputEventCallbacks } from '../src/input/input';
import { createPrimaryPointer } from '../src/platform/primaryPointer';

const PLAYER = 1;
const CAMERA = 2;

function makeWorld() {
    const store = new Map<unknown, Map<number, unknown>>();
    const mapOf = (c: unknown) => {
        let m = store.get(c);
        if (!m) { m = new Map(); store.set(c, m); }
        return m;
    };
    return {
        insert(e: number, c: unknown, d: unknown) { mapOf(c).set(e, d); },
        get(e: number, c: unknown) { return mapOf(c).get(e); },
        has(e: number, c: unknown) { return mapOf(c).has(e); },
        set(e: number, c: unknown, d: unknown) { mapOf(c).set(e, d); },
        update(e: number, c: unknown, edit: (d: any) => void) {
            const d = mapOf(c).get(e);
            if (d === undefined) throw new Error('update: entity does not carry it');
            edit(d); mapOf(c).set(e, d);
        },
        getEntitiesWithComponents(comps: unknown[]) {
            const [first, ...rest] = comps;
            return [...mapOf(first).keys()].filter(e => rest.every(c => mapOf(c).has(e)));
        },
    } as any;
}

/** A keyboard held down on the named keys, and a pointer that never moves. */
function stubInput(keys: string[] = [], pointer = { x: 0, y: 0 }, dragging = false) {
    const held = new Set(keys);
    return {
        isKeyDown: (k: string) => held.has(k),
        isKeyPressed: (k: string) => held.has(k),
        getMousePosition: () => pointer,
        isMouseButtonDown: () => dragging,
    } as any;
}

const transform = (): TransformData => ({
    position: { x: 0, y: 0, z: 0 },
    rotation: { w: 1, x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
} as TransformData);

const character = (over: Partial<CharacterController3DData> = {}): CharacterController3DData => ({
    velocity: { x: 0, y: 0, z: 0 },
    radius: 0.3, halfHeight: 0.5, maxSlope: 0.87, layer: 0,
    stepHeight: 0.4, snapDown: 0.5, mass: 70, pushForce: 5000, enabled: true,
    isOnFloor: true, floorNormal: { x: 0, y: 1, z: 0 },
    realVelocity: { x: 0, y: 0, z: 0 },
    ...over,
} as CharacterController3DData);

const controller = (over: Partial<ThirdPersonControllerData> = {}): ThirdPersonControllerData => ({
    moveSpeed: 4, acceleration: 1000, deceleration: 1000, rotationSpeed: 720,
    jumpSpeed: 0, airControl: 0.3, cameraRelative: true, camera: 0 as never,
    idleThreshold: 0.1, enabled: true, ...over,
});

const camera = (over: Partial<ThirdPersonCameraData> = {}): ThirdPersonCameraData => ({
    target: PLAYER as never, distance: 6, yaw: 0, pitch: 0,
    minPitch: -30, maxPitch: 70, sensitivity: 0.2,
    followDamping: 0,
    targetOffset: { x: 0, y: 0, z: 0 },
    obstruction: true, obstructionRadius: 0.2, obstructionLayers: 0, enabled: true,
    ...over,
});

/** A player standing on the floor, with a camera at `yaw` looking at it. */
function scene(yaw = 0, over: Partial<ThirdPersonControllerData> = {}) {
    const world = makeWorld();
    world.insert(PLAYER, Transform, transform());
    world.insert(PLAYER, CharacterController3D, character());
    world.insert(PLAYER, ThirdPersonController, controller(over));
    world.insert(PLAYER, Animator, { controller: 'x', currentState: '', enabled: true } as AnimatorData);
    world.insert(CAMERA, Transform, transform());
    world.insert(CAMERA, ThirdPersonCamera, camera({ yaw }));
    return world;
}

const askedVelocity = (world: any) =>
    (world.get(PLAYER, CharacterController3D) as CharacterController3DData).velocity;

it('keeps orbit deltas local to the world even when camera ids match', () => {
    const game = scene(), preview = scene();
    const input = new InputState(), other = new InputState();
    input.noteMouseDown(0);
    updateCameras(game, input, null, 1 / 60);
    other.mouseX = 700;
    updateCameras(preview, other, null, 1 / 60);
    input.mouseX = 5;
    updateCameras(game, input, null, 1 / 60);
    expect(game.get(CAMERA, ThirdPersonCamera).yaw).toBeCloseTo(-1);
});

it('applies the unsampled tail and a second complete flick once per default camera', () => {
    const world = scene(), input = new InputState();
    const pointer = createPrimaryPointer(inputEventCallbacks(input));
    pointer.start(1, 600, 200);
    pointer.move(1, 610, 200);
    updateCameras(world, input, null, 1 / 60);
    input.clearFrameState();
    pointer.end(1, 615, 200);
    pointer.start(1, 200, 200);
    pointer.end(1, 220, 200);
    updateCameras(world, input, null, 1 / 60);
    updateCameras(world, input, null, 1 / 60);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBeCloseTo(-7);
});

it('leaves touch releases to the custom look control when using a virtual stick', () => {
    const world = scene(0, { virtualMove: 'move' }), input = new InputState();
    const pointer = createPrimaryPointer(inputEventCallbacks(input));
    pointer.start(1, 100, 200);
    pointer.end(1, 140, 200);
    updateCameras(world, input, null, 1 / 60);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBe(0);
});

it('starts orbit at touch down and preserves the first same-frame motion', () => {
    const world = scene(), input = new InputState();
    const pointer = createPrimaryPointer(inputEventCallbacks(input));
    updateCameras(world, input, null, 1 / 60);
    pointer.start(3, 600, 200);
    pointer.move(3, 605, 200);
    updateCameras(world, input, null, 1 / 60);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBeCloseTo(-1);
    expect(world.get(CAMERA, ThirdPersonCamera).pitch).toBe(0);
});

it('does not inherit a drag started on a panel, even when the next touch reuses its id', () => {
    const world = scene(), input = new InputState(), bag = {};
    const pointer = createPrimaryPointer(inputEventCallbacks(input));
    setControllerInputBlocked(input, bag, true);
    pointer.start(3, 600, 200);
    updateCameras(world, input, null, 1 / 60);
    input.clearFrameState();
    setControllerInputBlocked(input, bag, false);
    pointer.move(3, 640, 200);
    updateCameras(world, input, null, 1 / 60);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBe(0);
    pointer.cancel(3);
    pointer.start(3, 400, 200);
    pointer.move(3, 405, 200);
    updateCameras(world, input, null, 1 / 60);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBeCloseTo(-1);
});

it.each([0, 2] as const)('shares panel capture with custom held actions on button %i without a camera', button => {
    const input = new InputState(), panel = {};
    input.noteMouseDown(button);
    setControllerInputBlocked(input, panel, true);
    expect(input.isMouseButtonDown(button)).toBe(true);
    expect(isControllerMouseButtonDown(input, button)).toBe(false);
    input.clearFrameState();
    setControllerInputBlocked(input, panel, false);
    expect(isControllerMouseButtonDown(input, button)).toBe(false);
    input.noteMouseUp(button);
    input.noteMouseDown(button);
    expect(isControllerMouseButtonDown(input, button)).toBe(true);
    input.clearFrameState();
    setControllerInputBlocked(input, panel, true);
    expect(isControllerMouseButtonDown(input, button)).toBe(false);
    setControllerInputBlocked(input, panel, false);
    expect(isControllerMouseButtonDown(input, button)).toBe(true);
    input.noteMouseUp(button);
    expect(isControllerMouseButtonDown(input, button)).toBe(false);
});

it('keeps both panel buttons captured and accepts a new right drag without replaying it', () => {
    const world = scene(), input = new InputState(), map = {};
    const events = inputEventCallbacks(input);
    setControllerInputBlocked(input, map, true);
    events.onPointerDown(0, 100, 200);
    events.onPointerDown(2, 100, 200);
    updateCameras(world, input, null, 1 / 60);
    input.clearFrameState();
    setControllerInputBlocked(input, map, false);
    events.onPointerUp(0);
    events.onPointerMove(150, 200);
    expect(isControllerMouseButtonDown(input, 2)).toBe(false);
    updateCameras(world, input, null, 1 / 60);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBe(0);
    events.onPointerUp(2);
    events.onPointerDown(2, 400, 200);
    expect(isControllerMouseButtonDown(input, 2)).toBe(true);
    events.onPointerMove(405, 200);
    updateCameras(world, input, null, 1 / 60);
    updateCameras(world, input, null, 1 / 60);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBeCloseTo(-1);
});

it('shares modal focus between movement and orbit without clearing raw UI input', () => {
    const world = scene(0, { virtualMove: 'move', jumpSpeed: 5 });
    const input = new InputState(), bag = {}, map = {};
    input.noteKeyDown('KeyW');
    input.noteKeyDown('Space');
    input.noteMouseDown(0);
    input.setVirtualSource({}, 'move', 1, 0);
    updateCameras(world, input, null, 1 / 60);
    input.clearFrameState();
    setControllerInputBlocked(input, bag, true);
    setControllerInputBlocked(input, map, true);
    setControllerInputBlocked(input, bag, false);
    expect(isControllerInputBlocked(new InputState())).toBe(false);
    input.mouseX = 100;
    updateCameras(world, input, null, 1 / 60);
    requestMotion(world, input, 1 / 60);
    expect(askedVelocity(world)).toEqual({ x: 0, y: 0, z: 0 });
    expect(input.isKeyDown('KeyW')).toBe(true);
    expect(input.getVirtual('move').x).toBe(1);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBe(0);
    input.clearFrameState();
    setControllerInputBlocked(input, map, false);
    input.mouseX = 105;
    updateCameras(world, input, null, 1 / 60);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBeCloseTo(-1);
    requestMotion(world, input, 1 / 60);
    expect(askedVelocity(world).z).toBeLessThan(0);
    expect(askedVelocity(world).y).toBe(0);
    input.noteKeyUp('Space');
    input.noteKeyDown('Space');
    requestMotion(world, input, 1 / 60);
    expect(askedVelocity(world).y).toBe(5);
});

it('keeps the camera heading while stationary or strafing from a virtual stick', () => {
    const world = scene(90, { faceCameraForward: true, virtualMove: 'move' });
    const input = { ...stubInput(), getVirtual: () => ({ x: 0.5, y: 0 }) };
    updateCameras(world, input, null, 1 / 60);
    const facing = () => q.rotate(world.get(PLAYER, Transform).rotation, { x: 0, y: 0, z: -1 });
    expect(facing().x).toBeCloseTo(-1);
    requestMotion(world, input, 1 / 60);
    expect(askedVelocity(world).z).toBeCloseTo(-2);
    world.insert(PLAYER, CharacterController3D, { ...world.get(PLAYER, CharacterController3D), realVelocity: { x: 0, y: 0, z: -2 } });
    observeMotion(world, null, 1 / 60);
    expect(facing().x).toBeCloseTo(-1);
    world.insert(CAMERA, ThirdPersonCamera, { ...world.get(CAMERA, ThirdPersonCamera), yaw: 0 });
    updateCameras(world, input, null, 1 / 60);
    expect(facing().z).toBeCloseTo(-1);
});

it('uses the same fallback camera for movement and facing when another camera follows the player', () => {
    for (const selected of [0, 99, 3]) {
        const world = scene(90, { faceCameraForward: true, camera: selected as never });
        world.insert(3, Transform, transform());
        world.insert(3, ThirdPersonCamera, camera({ yaw: -90 }));
        const input = stubInput(['KeyW']);
        requestMotion(world, input, 1 / 60);
        updateCameras(world, input, null, 1 / 60);
        const forward = q.rotate(world.get(PLAYER, Transform).rotation, { x: 0, y: 0, z: -1 });
        expect(forward.x).toBeCloseTo(selected === 3 ? 1 : -1);
        expect(askedVelocity(world).x).toBeCloseTo(forward.x * 4);
    }
});

it('does not auto-recenter toward a strafe when facing the camera heading', () => {
    const world = scene(0, { faceCameraForward: true });
    world.insert(CAMERA, ThirdPersonCamera, { ...world.get(CAMERA, ThirdPersonCamera), recenterDelay: 0.1 });
    world.insert(PLAYER, CharacterController3D, { ...world.get(PLAYER, CharacterController3D), realVelocity: { x: 4, y: 0, z: 0 } });
    updateCameras(world, stubInput(), null, 0.5);
    expect(world.get(CAMERA, ThirdPersonCamera).yaw).toBe(0);
});

describe('the stick is read in the camera ground plane', () => {
    it('shares movement intent with gameplay including partial deflection, opposing inputs and focus', () => {
        const input = new InputState(), panel = {}, stick = {};
        const controls = { virtualMove: 'move' };
        input.setVirtualSource(stick, 'move', 0.3, 0.4);
        expect(controllerMoveInput(input, controls)).toEqual({ x: 0.3, y: 0.4 });
        input.setVirtualSource(stick, 'move', 0, -1);
        input.noteKeyDown('KeyW');
        expect(controllerMoveInput(input, controls)).toEqual({ x: 0, y: 0 });
        input.noteKeyDown('ArrowRight');
        expect(controllerMoveInput(input)).toEqual({ x: 0, y: 1 });
        const diagonal = controllerMoveInput(input, { arrowKeys: true });
        expect(diagonal.x).toBeCloseTo(Math.SQRT1_2);
        expect(diagonal.y).toBeCloseTo(Math.SQRT1_2);
        input.noteKeyDown('KeyD');
        setControllerInputBlocked(input, panel, true);
        expect(controllerMoveInput(input, controls)).toEqual({ x: 0, y: 0 });
        setControllerInputBlocked(input, panel, false);
        expect(controllerMoveInput(input, controls)).toEqual({ x: 1, y: 0 });
    });

    it('walks along -Z with the camera behind the player', () => {
        const world = scene(0);
        requestMotion(world, stubInput(['KeyW']), 1 / 60);

        const v = askedVelocity(world);
        expect(v.z).toBeCloseTo(-4, 5);
        expect(Math.abs(v.x)).toBeLessThan(1e-6);
    });

    it('walks along -X once the camera has turned a quarter', () => {
        const world = scene(90);
        requestMotion(world, stubInput(['KeyW']), 1 / 60);

        const v = askedVelocity(world);
        expect(v.x).toBeCloseTo(-4, 5);
        expect(Math.abs(v.z)).toBeLessThan(1e-5);
    });

    it('ignores camera pitch, so looking down does not walk into the floor', () => {
        // The basis is built from yaw alone; a steep pitch must not tilt it.
        const level = cameraGroundBasis(0);
        const direction = desiredDirection({ x: 0, y: 1 }, level);
        expect(direction.y).toBe(0);
        expect(direction.z).toBeCloseTo(-1, 6);
    });
});

describe('the animator hears what happened, not what was asked', () => {
    it('reports the speed the character reached', () => {
        const world = scene(0);
        const animator = new AnimatorControllerAPI();
        requestMotion(world, stubInput(['KeyW']), 1 / 60);
        // The physics step's answer: it moved at 3, not the 4 it asked for.
        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => {
            c.realVelocity.z = -3;
        });
        observeMotion(world, animator, 1 / 60);

        expect(animator.getFloat(PLAYER, TPC_SPEED)).toBeCloseTo(3, 5);
    });

    it('says standing still when a wall takes the motion away', () => {
        const world = scene(0);
        const animator = new AnimatorControllerAPI();
        requestMotion(world, stubInput(['KeyW']), 1 / 60);

        // The stick is full: the character ASKED to move.
        expect(Math.hypot(askedVelocity(world).x, askedVelocity(world).z)).toBeCloseTo(4, 5);
        // And the world gave it nothing, which is what a wall does.
        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => {
            c.realVelocity.x = 0; c.realVelocity.z = 0;
        });
        observeMotion(world, animator, 1 / 60);

        expect(animator.getFloat(PLAYER, TPC_SPEED)).toBe(0);
    });

    it('passes the floor contact through as it stands', () => {
        const world = scene(0);
        const animator = new AnimatorControllerAPI();
        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => {
            c.isOnFloor = false;
        });
        observeMotion(world, animator, 1 / 60);
        expect(animator.getBool(PLAYER, TPC_GROUNDED)).toBe(false);
    });
});

describe('movement goes through the character controller', () => {
    it('asks for a velocity and moves no transform itself', () => {
        const world = scene(0);
        const before = { ...(world.get(PLAYER, Transform) as TransformData).position };
        requestMotion(world, stubInput(['KeyW']), 1 / 60);
        const after = (world.get(PLAYER, Transform) as TransformData).position;

        expect(after).toEqual(before);
        expect(askedVelocity(world).z).toBeCloseTo(-4, 5);
    });

    it('leaves the vertical alone so the controller keeps carrying it', () => {
        const world = scene(0);
        requestMotion(world, stubInput(['KeyW']), 1 / 60);
        expect(askedVelocity(world).y).toBe(0);
    });

    it('starts a jump only from the floor', () => {
        const world = scene(0, { jumpSpeed: 5 });
        requestMotion(world, stubInput(['Space']), 1 / 60);
        expect(askedVelocity(world).y).toBeCloseTo(5, 5);

        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => {
            c.isOnFloor = false;
        });
        requestMotion(world, stubInput(['Space']), 1 / 60);
        expect(askedVelocity(world).y).toBe(0);
    });
});

describe('a centred stick stops the character', () => {
    it('decelerates to nothing', () => {
        const world = scene(0, { deceleration: 50 });
        requestMotion(world, stubInput(['KeyW']), 1 / 60);
        expect(Math.hypot(askedVelocity(world).x, askedVelocity(world).z)).toBeGreaterThan(0);

        for (let i = 0; i < 60; i++) requestMotion(world, stubInput([]), 1 / 60);
        expect(Math.hypot(askedVelocity(world).x, askedVelocity(world).z)).toBeCloseTo(0, 6);
    });

    it('keeps the heading it stopped at rather than snapping to world forward', () => {
        const world = scene(0);
        const animator = new AnimatorControllerAPI();
        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => {
            c.realVelocity.x = -3;
        });
        observeMotion(world, animator, 1);
        const facing = { ...(world.get(PLAYER, Transform) as TransformData).rotation };

        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => {
            c.realVelocity.x = 0;
        });
        observeMotion(world, animator, 1);
        expect((world.get(PLAYER, Transform) as TransformData).rotation).toEqual(facing);
    });
});

describe('the camera keeps out of walls', () => {
    const noWall = { sphereCast: () => null } as any;
    /** A wall halfway along whatever the camera sweeps. */
    const wallAtHalf = { sphereCast: () => ({ entity: 9, fraction: 0.5, x: 0, y: 0, z: 0,
                                              normalX: 0, normalY: 0, normalZ: 1 }) } as any;

    const cameraDistance = (world: any): number => {
        const p = (world.get(CAMERA, Transform) as TransformData).position;
        const t = (world.get(PLAYER, Transform) as TransformData).position;
        return Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z);
    };

    it('sits at its full distance with nothing in the way', () => {
        const world = scene(0);
        updateCameras(world, stubInput(), noWall, 1 / 60);
        expect(cameraDistance(world)).toBeCloseTo(6, 4);
    });

    it('pulls in when something stands between', () => {
        const world = scene(0);
        updateCameras(world, stubInput(), wallAtHalf, 1 / 60);
        expect(cameraDistance(world)).toBeCloseTo(3, 4);
    });

    it('goes back out once the way is clear', () => {
        const world = scene(0);
        updateCameras(world, stubInput(), wallAtHalf, 1 / 60);
        expect(cameraDistance(world)).toBeCloseTo(3, 4);
        updateCameras(world, stubInput(), noWall, 1 / 60);
        expect(cameraDistance(world)).toBeCloseTo(6, 4);
    });

    it('moves the camera and never the character', () => {
        const world = scene(0);
        const before = { ...(world.get(PLAYER, Transform) as TransformData).position };
        updateCameras(world, stubInput(), wallAtHalf, 1 / 60);
        expect((world.get(PLAYER, Transform) as TransformData).position).toEqual(before);
    });
});

describe('the pure decisions', () => {
    it('accelerates and decelerates at their own rates', () => {
        const up = approachVelocity({ x: 0, z: 0 }, { x: 10, z: 0 }, 10, 1000, 0.1);
        expect(up.x).toBeCloseTo(1, 6);
        const down = approachVelocity({ x: 10, z: 0 }, { x: 0, z: 0 }, 10, 100, 0.1);
        expect(down.x).toBeCloseTo(0, 6);
    });

    it('faces along -Z at zero yaw', () => {
        expect(facingYaw({ x: 0, y: 0, z: -1 })).toBeCloseTo(0, 6);
        expect(facingYaw({ x: -1, y: 0, z: 0 })).toBeCloseTo(90, 6);
    });

    it('turns the short way across the seam', () => {
        expect(turnToward(170, -170, 3600, 1 / 60)).toBeCloseTo(-170, 6);
        expect(turnToward(170, -170, 60, 0.1)).toBeCloseTo(176, 6);
    });
});

// =============================================================================
// An animation that drives the character
// =============================================================================

/** Give the player a root-motion request of `delta` over `seconds`. */
function asksToMove(
    world: any, delta: { x: number; y: number; z: number },
    seconds: number, turnDeg = 0, active = true,
): void {
    world.insert(PLAYER, AnimatorRootMotion, {
        enabled: true,
        active,
        deltaPosition: { ...delta },
        deltaRotation: q.axis('y', (turnDeg * Math.PI) / 180),
        deltaTime: seconds,
    } as AnimatorRootMotionData);
}

describe('a root-motion request becomes a rate', () => {
    it('is the displacement over the seconds it covers', () => {
        expect(rootMotionVelocity({ x: 2, z: -6 }, 0.5)).toEqual({ x: 4, z: -12 });
    });

    it('is nothing at all when it covers no time', () => {
        expect(rootMotionVelocity({ x: 2, z: -6 }, 0)).toEqual({ x: 0, z: 0 });
    });
});

describe('while an animation is driving', () => {
    it('the character controller is asked for the animation, not the stick', () => {
        const world = scene(0);
        asksToMove(world, { x: 0, y: 0, z: -0.2 }, 1 / 60);
        // A full stick the other way: if it reached the controller at all, the
        // sign of x would show it.
        requestMotion(world, stubInput(['KeyD']), 1 / 60);

        const v = askedVelocity(world);
        expect(v.z).toBeCloseTo(-12, 5);
        expect(v.x).toBeCloseTo(0, 6);
    });

    it('and the stick is back in charge the moment it stops', () => {
        const world = scene(0);
        asksToMove(world, { x: 0, y: 0, z: -0.2 }, 1 / 60, 0, false);
        requestMotion(world, stubInput(['KeyD']), 1 / 60);
        expect(askedVelocity(world).x).toBeCloseTo(4, 5);
    });

    it('a jump is refused, so nothing else is setting the vertical', () => {
        const world = scene(0, { jumpSpeed: 5 });
        asksToMove(world, { x: 0, y: 0, z: -0.2 }, 1 / 60);
        requestMotion(world, stubInput(['Space']), 1 / 60);
        expect(askedVelocity(world).y).toBe(0);
    });

    it('the request still moves no transform of its own', () => {
        const world = scene(0);
        asksToMove(world, { x: 0, y: 0, z: -0.2 }, 1 / 60);
        const before = { ...(world.get(PLAYER, Transform) as TransformData).position };
        requestMotion(world, stubInput([]), 1 / 60);
        expect((world.get(PLAYER, Transform) as TransformData).position).toEqual(before);
    });

    it('what the animator hears is still what the world allowed', () => {
        const world = scene(0);
        const animator = new AnimatorControllerAPI();
        asksToMove(world, { x: 0, y: 0, z: -0.2 }, 1 / 60);
        requestMotion(world, stubInput([]), 1 / 60);

        // The request is large and the wall gave nothing back.
        expect(askedVelocity(world).z).toBeCloseTo(-12, 5);
        observeMotion(world, animator, 1 / 60);
        expect(animator.getFloat(PLAYER, TPC_SPEED)).toBe(0);
    });

    it('the heading is the animation’s turn, spent over the steps of its frame', () => {
        const world = scene(0);
        const animator = new AnimatorControllerAPI();
        // One rendered frame's worth of turn, consumed by two fixed steps.
        asksToMove(world, { x: 0, y: 0, z: -0.2 }, 1 / 30, 90);
        observeMotion(world, animator, 1 / 60);
        observeMotion(world, animator, 1 / 60);

        const rotation = (world.get(PLAYER, Transform) as TransformData).rotation;
        expect(q.toEuler(rotation)[1]).toBeCloseTo(90, 4);
    });

    it('and the character does not also turn to face where it went', () => {
        const world = scene(0);
        const animator = new AnimatorControllerAPI();
        // Moving hard along -X, which turn-to-face would answer with a quarter turn.
        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => {
            c.realVelocity.x = -4;
        });
        asksToMove(world, { x: -0.2, y: 0, z: 0 }, 1 / 60, 0);
        observeMotion(world, animator, 1 / 60);

        const rotation = (world.get(PLAYER, Transform) as TransformData).rotation;
        expect(q.toEuler(rotation)[1]).toBeCloseTo(0, 6);
    });
});

describe('asking for a dodge', () => {
    /** Idle until something sets the trigger; the controller names no state. */
    const graph = {
        parameters: [{ name: TPC_DODGE, type: 'trigger' as const }],
        initialState: 'Idle',
        states: [
            {
                name: 'Idle',
                transitions: [{ to: 'Dodge', conditions: [{ param: TPC_DODGE, op: 'trigger' as const }] }],
            },
            { name: 'Dodge', transitions: [] },
        ],
    };

    function press(keys: string[]): string {
        const world = scene(0);
        const animator = new AnimatorControllerAPI();
        animator.registerController('x', graph);
        requestMotion(world, stubInput(keys), 1 / 60, animator);
        animator.update(world, 1 / 60);
        return (world.get(PLAYER, Animator) as AnimatorData).currentState;
    }

    it('lets the graph decide there is one', () => {
        expect(press([DODGE_KEY])).toBe('Dodge');
    });

    it('and stays put when nobody asked', () => {
        expect(press([])).toBe('Idle');
    });
});

describe('a character that walks by its animation', () => {
    const walker = (yaw = 0) => {
        const world = scene(yaw, { rootMotion: true });
        asksToMove(world, { x: 0, y: 0, z: 0 }, 0, 0, false);
        return world;
    };

    it('is not pushed by the stick while no gait is asking to move', () => {
        const world = walker();
        requestMotion(world, stubInput(['KeyW']), 1 / 60);
        expect(askedVelocity(world).z).toBeCloseTo(0, 6);
    });

    it('tells the animator the speed asked for, since the gait is what makes the speed', () => {
        const world = walker();
        const animator = new AnimatorControllerAPI();
        requestMotion(world, stubInput(['KeyW']), 1 / 60);
        observeMotion(world, animator, 1 / 60);
        expect(animator.getFloat(PLAYER, TPC_SPEED)).toBeCloseTo(4, 5);

        requestMotion(world, stubInput([]), 1 / 60);
        observeMotion(world, animator, 1 / 60);
        expect(animator.getFloat(PLAYER, TPC_SPEED)).toBe(0);
    });

    it('turns to face the stick, which is how the stick steers a clip that travels straight ahead', () => {
        const world = walker();
        requestMotion(world, stubInput(['KeyD']), 1 / 60);
        observeMotion(world, null, 1);
        const facing = q.rotate((world.get(PLAYER, Transform) as TransformData).rotation, { x: 0, y: 0, z: -1 });
        expect(facing.x).toBeCloseTo(1, 4);
        expect(facing.z).toBeCloseTo(0, 4);
    });

    it('covers ground by what the gait asks once one does', () => {
        const world = walker();
        asksToMove(world, { x: 0, y: 0, z: -0.05 }, 1 / 60);
        requestMotion(world, stubInput(['KeyW']), 1 / 60);
        expect(askedVelocity(world).z).toBeCloseTo(-3, 5);
    });

    it('without an AnimatorRootMotion to read, the stick still moves it', () => {
        const world = scene(0, { rootMotion: true });
        requestMotion(world, stubInput(['KeyW']), 1 / 60);
        expect(askedVelocity(world).z).toBeCloseTo(-4, 5);
    });
});

describe('the speed a character that walks by its animation asks for', () => {
    it('comes up to the stick at the controller\'s acceleration, not in one frame', () => {
        const world = scene(0, { rootMotion: true, moveSpeed: 4, acceleration: 8 });
        asksToMove(world, { x: 0, y: 0, z: 0 }, 0, 0, false);
        const animator = new AnimatorControllerAPI();
        requestMotion(world, stubInput(['KeyW']), 0.125);
        observeMotion(world, animator, 0.125);
        expect(animator.getFloat(PLAYER, TPC_SPEED)).toBeCloseTo(1, 5);
        for (let i = 0; i < 8; i++) requestMotion(world, stubInput(['KeyW']), 0.125);
        observeMotion(world, animator, 0.125);
        expect(animator.getFloat(PLAYER, TPC_SPEED)).toBeCloseTo(4, 5);
    });
});

describe('a character that walks by its animation, asked to go another way', () => {
    const asked = (stick: string[], seconds: number) => {
        const world = scene(0, { rootMotion: true, moveSpeed: 4, acceleration: 1000, deceleration: 1000 });
        asksToMove(world, { x: 0, y: 0, z: 0 }, 0, 0, false);
        const animator = new AnimatorControllerAPI();
        requestMotion(world, stubInput(stick), seconds);
        observeMotion(world, null, 0);
        requestMotion(world, stubInput(stick), seconds);
        return (observeMotion(world, animator, 0), animator.getFloat(PLAYER, TPC_SPEED));
    };

    it('asks for its full speed along the way it faces', () => {
        expect(asked(['KeyW'], 1)).toBeCloseTo(4, 5);
    });

    it('runs straight through a turn across it, and asks for nothing straight back', () => {
        expect(asked(['KeyD'], 1)).toBeCloseTo(4, 4);
        expect(asked(['KeyS'], 1)).toBe(0);
    });
});

describe('a character running by its animation, turned round', () => {
    it('turned back, goes the way the stick says at the pace the gait sets, not along its facing', () => {
        const world = scene(0, { rootMotion: true, moveSpeed: 4, acceleration: 1e6, deceleration: 1e6 });
        // Facing -Z and the gait carrying it 3 a second that way; the stick says +Z, straight back.
        asksToMove(world, { x: 0, y: 0, z: -0.05 }, 1 / 60);
        requestMotion(world, stubInput(['KeyS']), 1 / 60);
        const v = askedVelocity(world);
        expect(v.z).toBeCloseTo(3, 4);
        expect(v.x).toBeCloseTo(0, 4);
    });

    it('turned less than a right angle, runs on along its facing at the pace of the gait', () => {
        const world = scene(0, { rootMotion: true, moveSpeed: 4, acceleration: 1e6, deceleration: 1e6 });
        asksToMove(world, { x: 0, y: 0, z: -0.05 }, 1 / 60);
        requestMotion(world, stubInput(['KeyW', 'KeyD']), 1 / 60);
        const v = askedVelocity(world);
        expect(v.z).toBeCloseTo(-3, 4);
        expect(v.x).toBeCloseTo(0, 4);
    });

    it('comes round at the controller\'s rates: it slows along the line it was on first', () => {
        const world = scene(0, { rootMotion: true, moveSpeed: 4, acceleration: 6, deceleration: 6 });
        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => { c.velocity.z = -3; });
        asksToMove(world, { x: 0, y: 0, z: -0.05 }, 1 / 60);
        requestMotion(world, stubInput(['KeyS']), 0.25);
        const v = askedVelocity(world);
        expect(v.x).toBeCloseTo(0, 5);
        expect(v.z).toBeCloseTo(-1.5, 4);
    });
});

describe('a third-person camera as it comes', () => {
    it('holds rigidly on its character: nothing trails a character moved on the fixed step', () => {
        expect(ThirdPersonCamera._default.followDamping).toBe(0);
    });
});

describe('on a planet', () => {
    it('walks across the up where it stands, faces the way it went standing along that up, and its camera orbits in that frame', () => {
        const world = scene(0);
        // Beside the planet, where up is +X.
        world.update(PLAYER, Transform, (t: TransformData) => { t.worldPosition = { x: 0, y: 0, z: 0 }; });
        setGravityField(world, () => ({ up: [1, 0, 0], strength: 981 }));
        // Right on the stick is the camera's right, stood along +X: -Y in the world.
        requestMotion(world, stubInput(['KeyD']), 1 / 60);
        const v = askedVelocity(world);
        expect(v.y).toBeCloseTo(-4, 5);
        expect(Math.abs(v.x)).toBeLessThan(1e-6);
        // It went that way: it turns to face it, standing along +X.
        world.update(PLAYER, CharacterController3D, (c: CharacterController3DData) => { c.realVelocity = { x: 0, y: -3, z: 0 }; });
        observeMotion(world, null, 10);
        const turn = (world.get(PLAYER, Transform) as TransformData).rotation;
        const up = q.rotate(turn as never, { x: 0, y: 1, z: 0 }), ahead = q.rotate(turn as never, { x: 0, y: 0, z: -1 });
        expect(up.x).toBeCloseTo(1, 6);
        expect(ahead.y).toBeCloseTo(-1, 6);
        // The camera stands the same way, behind the player at its distance.
        updateCameras(world, stubInput(), null, 1 / 60);
        const eye = world.get(CAMERA, Transform) as TransformData;
        expect(q.rotate(eye.rotation as never, { x: 0, y: 1, z: 0 }).x).toBeCloseTo(1, 6);
        expect(Math.hypot(eye.position.x, eye.position.y, eye.position.z)).toBeCloseTo(6, 5);
        expect(eye.position.x).toBeCloseTo(0, 6);
    });
});
