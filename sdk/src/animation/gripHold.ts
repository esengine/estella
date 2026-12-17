// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    gripHold.ts
 * @brief   A character holding an object: where the palms go on it, the arms that take them there, and the fingers once there.
 *
 * The order runs one way so no hand moves what moves it: the clip's pose, then the object (on the leading hand or
 * where the game put it), then the supporting hand's anchor read off the object, that arm, then both hands' fingers.
 * Only this frame's pose and the game clock are read, so the same inputs give the same bones.
 */
import type { App } from '../app/app';
import { defineComponent, Children, Name, Parent, Transform, type ComponentDef, type TransformData } from '../ecs/component';
import { defineSystem, GetWorld, Schedule } from '../ecs/system';
import { Res, Time, type TimeData } from '../ecs/resource';
import type { World } from '../ecs/world';
import { resolveChildEntity } from '../ecs/childPath';
import { fxPreviewOrPlayMode } from '../ecs/env';
import { SystemLabel } from '../ecs/systemLabels';
import { log } from '../util/logger';
import { q, slerpQuat } from '../math/quat';
import type { Entity } from '../types';
import { askHeldHands, findHand, gripPose, gripPoseFromJson, palmFrameOf, releaseGripPoses, type GripPoseDef, type HeldHand } from './gripPose';
import { v3 } from '../math/vec3';

interface Vec3 { x: number; y: number; z: number }
interface Quat { w: number; x: number; y: number; z: number }

/** @experimental */
export interface GripProfileData {
    /** An entity under the object at the leading palm's centre: +Z along the fingers, +Y the way the palm faces. */
    mainAnchor: Entity;
    /** None holds the object in one hand. */
    supportAnchor: Entity;
    /** A captured finger pose (registerFingerPose) or a GripPose by name. */
    mainPose: string;
    supportPose: string;
    /** A GripPoseDef as JSON, written by the editor; overrides the pose by name. */
    mainFingers: string;
    supportFingers: string;
    /** The hand the anchors were placed for; held with the other hand leading, both are mirrored. */
    hand: number;
    /** The object plane that mirrors them, by the axis square to it. */
    mirror: number;
    /** Fingers close onto GripSurface shapes on or under the object, each stopping where it meets one. */
    wrap: boolean;
}

/** By the axis square to the mirror plane. @experimental */
export const GripMirror = { X: 0, Y: 1, Z: 2 } as const;

/**
 * How an object is held. Goes on the object; its anchors are entities under it.
 *
 * @experimental
 */
export const GripProfile: ComponentDef<GripProfileData> = /* @__PURE__ */ defineComponent<GripProfileData>('GripProfile', {
    mainAnchor: 0 as Entity, supportAnchor: 0 as Entity, mainPose: 'handle', supportPose: 'support', mainFingers: '', supportFingers: '', hand: 0, mirror: 0, wrap: true,
}, {
    entityFields: ['mainAnchor', 'supportAnchor'],
    fields: {
        mainFingers: { advanced: true, tooltip: 'The leading hand\'s fingers joint by joint, as JSON. Written by the grip editor; over mainPose where set.' },
        supportFingers: { advanced: true, tooltip: 'The supporting hand\'s fingers joint by joint, as JSON.' },
        hand: { enum: [{ label: 'Right', value: 0 }, { label: 'Left', value: 1 }], tooltip: 'The hand the anchors were placed for. Held with the other leading, they are mirrored.' },
        mirror: { enum: [{ label: 'YZ (X)', value: 0 }, { label: 'XZ (Y)', value: 1 }, { label: 'XY (Z)', value: 2 }], tooltip: 'The object\'s own plane that mirrors the anchors to the other hand.' },
        mainAnchor: { tooltip: 'Where the leading palm sits: an entity under this one. Its +Z is the way the fingers point, +Y the way the palm faces.' },
        supportAnchor: { tooltip: 'Where the supporting palm sits. Empty holds this in one hand.' },
        mainPose: { tooltip: 'The leading hand\'s fingers: a captured finger pose, or a grip pose (pistol, handle, support, ...).' },
        supportPose: { tooltip: 'The supporting hand\'s fingers.' },
        wrap: { tooltip: 'Close the fingers onto the GripSurface shapes on this object and under it, each stopping where it meets one. The pose says how far they may close.' },
    },
});

/** @experimental */
export const GripHand = { Right: 0, Left: 1 } as const;
/** The leading hand as the clip moves it, or the game (aiming) with the leading arm brought to it. @experimental */
export const GripPlacement = { Hand: 0, Object: 1 } as const;

/** @experimental */
export interface GripHolderData {
    /** An entity with a GripProfile, or none. */
    held: Entity;
    mainHand: number;
    placement: number;
    /** 0..1 over the clip; `supportWeight` scales the supporting hand under it. */
    weight: number;
    supportWeight: number;
    /** Roughly how long taking hold, letting go or switching takes. */
    blendSeconds: number;
    /** Paths from this entity; empty finds them by name. */
    rightHand: string;
    leftHand: string;
}

/**
 * Holds an object in its GripProfile's grip. Goes on the rig's root.
 *
 * @experimental
 */
export const GripHolder: ComponentDef<GripHolderData> = /* @__PURE__ */ defineComponent<GripHolderData>('GripHolder', {
    held: 0 as Entity, mainHand: GripHand.Right, placement: GripPlacement.Hand, weight: 1, supportWeight: 1, blendSeconds: 0.2, rightHand: '', leftHand: '',
}, {
    entityFields: ['held'],
    fields: {
        held: { tooltip: 'What is held: an entity with a GripProfile.' },
        mainHand: { enum: [{ label: 'Right', value: GripHand.Right }, { label: 'Left', value: GripHand.Left }], tooltip: 'The hand that leads.' },
        placement: { enum: [{ label: 'Hand', value: GripPlacement.Hand }, { label: 'Object', value: GripPlacement.Object }], tooltip: 'Hand: the object rides the leading hand as the clip moves it. Object: the game places it (aiming) and the leading arm is brought to it.' },
        weight: { min: 0, max: 1, step: 0.01, tooltip: 'How much of the hold applies over the clip.' },
        supportWeight: { min: 0, max: 1, step: 0.01, tooltip: 'How much of the supporting hand\'s hold applies, under the weight.' },
        blendSeconds: { min: 0, step: 0.01, unit: 's', tooltip: 'About how long taking hold, letting go, or changing what is held takes.' },
        rightHand: { advanced: true, tooltip: 'The right hand joint, by path from this entity. Empty finds it by name.' },
        leftHand: { advanced: true, tooltip: 'The left hand joint, by path from this entity. Empty finds it by name.' },
    },
});

/** One rig's finger joints' local turns, by joint name. @experimental */
export interface FingerPoseDef {
    joints: Record<string, Quat>;
}

const fingerPoses = new Map<string, FingerPoseDef>();

/** Adds or replaces a finger pose a GripProfile can name. @experimental */
export function registerFingerPose(name: string, pose: FingerPoseDef): void {
    fingerPoses.set(name, { joints: Object.fromEntries(Object.entries(pose.joints).map(([k, v]) => [k, q.normalize({ ...v })])) });
}

/** @experimental */
export function fingerPose(name: string): FingerPoseDef | undefined {
    return fingerPoses.get(name);
}

/** Every named joint's current turn below `hand`, as plain JSON. @experimental */
export function captureFingerPose(world: World, hand: Entity): FingerPoseDef {
    const joints: Record<string, Quat> = {};
    const walk = (at: Entity): void => {
        for (const child of (world.tryGet(at, Children) as { entities?: Entity[] } | null)?.entities ?? []) {
            const name = (world.tryGet(child, Name) as { value?: string } | null)?.value;
            if (name && world.has(child, Transform)) {
                const r = (world.get(child, Transform) as TransformData).rotation;
                joints[name] = { w: r.w, x: r.x, y: r.y, z: r.z };
            }
            walk(child);
        }
    };
    walk(hand);
    return { joints };
}

/** Uniform scale. */
interface Pose3 { p: Vec3; r: Quat; s: number }

const { add, sub, scale, len, dot } = v3;
/** Unit vector; one shorter than 1e-12 is zero. */
const norm = (a: Vec3): Vec3 => { const l = v3.len(a); return l < 1e-12 ? v3.create() : v3.scale(a, 1 / l); };
const then = (a: Pose3, b: Pose3): Pose3 => ({ p: add(a.p, q.rotate(a.r, scale(b.p, a.s))), r: q.normalize(q.mul(a.r, b.r)), s: a.s * b.s });
const inverse = (a: Pose3): Pose3 => { const r = q.conjugate(a.r), s = 1 / a.s; return { p: scale(q.rotate(r, a.p), -s), r, s }; };

export { slerpQuat };

function worldOf(world: World, e: Entity): Pose3 {
    const t = world.get(e, Transform) as TransformData;
    return { p: { ...t.worldPosition }, r: q.normalize(t.worldRotation), s: t.worldScale.x };
}

function localOf(world: World, e: Entity): Pose3 {
    const t = world.get(e, Transform) as TransformData;
    return { p: { ...t.position }, r: q.normalize(t.rotation), s: t.scale.x };
}

function parentOf(world: World, e: Entity): Entity | null {
    const p = world.tryGet(e, Parent) as { entity?: Entity } | null;
    return p && typeof p.entity === 'number' && world.valid(p.entity) ? p.entity : null;
}

/** Locals composed up to the object, so it follows wherever this frame puts the object. */
function anchorOn(world: World, object: Entity, anchor: Entity): Pose3 | null {
    let at: Entity | null = anchor;
    let pose: Pose3 = { p: { x: 0, y: 0, z: 0 }, r: { w: 1, x: 0, y: 0, z: 0 }, s: 1 };
    for (let guard = 0; at !== null && guard < 32; guard++) {
        if (at === object) return pose;
        pose = then(localOf(world, at), pose);
        at = parentOf(world, at);
    }
    return null;
}

function mirrored(a: Pose3, axis: number): Pose3 {
    const p = { ...a.p }, r = { ...a.r };
    if (axis === 1) {
        p.y = -p.y;
        r.x = -r.x;
        r.z = -r.z;
    } else if (axis === 2) {
        p.z = -p.z;
        r.x = -r.x;
        r.y = -r.y;
    } else {
        p.x = -p.x;
        r.y = -r.y;
        r.z = -r.z;
    }
    return { p, r, s: a.s };
}

interface Arm {
    hand: Entity;
    forearm: Entity;
    upper: Entity;
    /** From the hand joint. */
    palm: Pose3;
    /** By name, for a captured pose. */
    fingers: Map<string, Entity>;
}

function armOf(world: World, root: Entity, side: 'right' | 'left', path: string): Arm | null {
    const hand = path ? resolveChildEntity(world, root, path) : findHand(world, root, side);
    if (hand === null) return null;
    const forearm = parentOf(world, hand), upper = forearm === null ? null : parentOf(world, forearm);
    const frame = palmFrameOf(world, hand, side);
    if (forearm === null || upper === null || !frame) return null;
    const fingers = new Map<string, Entity>();
    const walk = (at: Entity): void => {
        for (const child of (world.tryGet(at, Children) as { entities?: Entity[] } | null)?.entities ?? []) {
            const name = (world.tryGet(child, Name) as { value?: string } | null)?.value;
            if (name) fingers.set(name, child);
            walk(child);
        }
    };
    walk(hand);
    return { hand, forearm, upper, palm: { p: frame.center, r: frame.turn, s: 1 }, fingers };
}

interface HolderState {
    arms: { right: Arm | null; left: Arm | null };
    paths: string;
    held: Entity;
    /** Eased toward the weight. */
    amount: number;
    speed: number;
    /** On a change of what is held: each joint's previous turn, eased away from. */
    from: Map<Entity, Quat>;
    change: number;
    changeSpeed: number;
    /** What this last wrote, to tell a clip's writes from its own. */
    written: Map<Entity, Quat>;
    /** The clip's turn, which the hold blends over. */
    base: Map<Entity, Quat>;
    /** Where each carried object was before and where this last put it, to restore when a preview ends. */
    carried: Map<Entity, { rest: { p: Vec3; r: Quat }; put: { p: Vec3; r: Quat } }>;
    /** Faded out by `amount` once nothing is held. */
    asked: { right?: HeldHand & { share: number }; left?: HeldHand & { share: number } };
    /** How far each palm stops short of its anchor; 0 within reach. */
    short: { main: number; support: number };
    mirrored: boolean;
}

/** Critically damped: starts from still and settles without overshoot. */
function ease(value: number, speed: number, wanted: number, blend: number, dt: number): [number, number] {
    if (blend <= 0) return [wanted, 0];
    const omega = 6 / blend;
    const gap = value - wanted;
    const carry = (speed + omega * gap) * dt;
    const fade = Math.exp(-omega * dt);
    const nextSpeed = (speed - omega * carry) * fade;
    const next = wanted + (gap + carry) * fade;
    return Math.abs(next - wanted) < 1e-4 && Math.abs(nextSpeed) < 1e-3 ? [wanted, 0] : [next, nextSpeed];
}

/**
 * Bend the arm so the hand joint lands on `goal`, keeping the elbow's side, and turn the hand to `handTurn`. World
 * turns in, local turns out; past its reach the arm points straight at the goal.
 */
function bendArm(world: World, arm: Arm, goal: Vec3, handTurn: Quat): Map<Entity, Quat> & { short?: number } {
    const upper = worldOf(world, arm.upper), fore = worldOf(world, arm.forearm), hand = worldOf(world, arm.hand);
    const shoulder = parentOf(world, arm.upper);
    const shoulderTurn = shoulder === null ? { w: 1, x: 0, y: 0, z: 0 } : worldOf(world, shoulder).r;
    const a = len(sub(fore.p, upper.p)), b = len(sub(hand.p, fore.p));
    const reach = sub(goal, upper.p);
    const out: Map<Entity, Quat> & { short?: number } = new Map<Entity, Quat>();
    if (a < 1e-9 || b < 1e-9 || len(reach) < 1e-9) return out;
    out.short = Math.max(0, len(reach) - (a + b));
    const c = Math.min(Math.max(len(reach), Math.abs(a - b) + 1e-6), a + b - 1e-6);
    const along = norm(reach);
    // The elbow's current side; a straight arm takes any.
    let side = sub(sub(fore.p, upper.p), scale(along, dot(sub(fore.p, upper.p), along)));
    if (len(side) < 1e-9) side = { x: -along.y, y: along.x, z: 0 };
    if (len(side) < 1e-9) side = { x: 0, y: -along.z, z: along.y };
    side = norm(side);
    const cos = Math.min(1, Math.max(-1, (a * a + c * c - b * b) / (2 * a * c)));
    const elbow = add(upper.p, add(scale(along, a * cos), scale(side, a * Math.sqrt(Math.max(0, 1 - cos * cos)))));
    const tip = add(upper.p, scale(along, c));
    const upperTurn = q.normalize(q.mul(q.rotationTo(sub(fore.p, upper.p), sub(elbow, upper.p)), upper.r));
    const carried = q.normalize(q.mul(upperTurn, q.conjugate(upper.r)));
    const foreTurn = q.normalize(q.mul(q.rotationTo(q.rotate(carried, sub(hand.p, fore.p)), sub(tip, elbow)), q.mul(carried, fore.r)));
    out.set(arm.upper, q.normalize(q.mul(q.conjugate(shoulderTurn), upperTurn)));
    out.set(arm.forearm, q.normalize(q.mul(q.conjugate(upperTurn), foreTurn)));
    out.set(arm.hand, q.normalize(q.mul(q.conjugate(foreTurn), handTurn)));
    return out;
}

/** The hand joint's world place and turn that put its palm on `anchor`. */
function handFor(arm: Arm, anchor: Pose3, handScale: number): { at: Vec3; turn: Quat } {
    const turn = q.normalize(q.mul(anchor.r, q.conjugate(arm.palm.r)));
    return { at: sub(anchor.p, q.rotate(turn, scale(arm.palm.p, handScale))), turn };
}

/** Null where `poseName` is not a captured pose. */
function capturedFingers(arm: Arm, poseName: string): Map<Entity, Quat> | null {
    const pose = fingerPoses.get(poseName);
    if (!pose) return null;
    const out = new Map<Entity, Quat>();
    for (const [name, rotation] of Object.entries(pose.joints)) {
        const joint = arm.fingers.get(name);
        if (joint !== undefined) out.set(joint, rotation);
    }
    return out;
}

const rigs = new WeakMap<App, Map<Entity, HolderState>>();

/** Installed before the grip-pose system it hands fingers to. */
export function installGripHold(app: App): void {
    const known = new Map<Entity, HolderState>();
    rigs.set(app, known);
    // system-access: what a hold writes (arm joints, fingers, the held object) is found by walking the rig and the object.
    app.addSystemToSchedule(Schedule.Update, defineSystem([Res(Time), GetWorld()], (time: TimeData, world: World) => {
        for (const [rig] of known) if (!world.valid(rig) || !world.has(rig, GripHolder)) known.delete(rig);
        const holders = [...world.getEntitiesWithComponents([GripHolder])];
        if (holders.length === 0) return;
        world.ensureTransformsComposed();
        // Restore last frame's writes to the clip's pose so every solve starts from this frame's clip.
        let restored = false;
        for (const state of known.values()) {
            for (const [joint, written] of state.written) {
                if (!world.valid(joint) || !world.has(joint, Transform)) continue;
                const now = (world.get(joint, Transform) as TransformData).rotation;
                const base = state.base.get(joint);
                if (base && same(now, written)) {
                    world.update(joint, Transform, (t: TransformData) => {
                        t.rotation = { ...base };
                    });
                    restored = true;
                }
            }
        }
        if (restored) world.ensureTransformsComposed();
        for (const rig of holders) hold(app, world, known, rig, world.get(rig, GripHolder) as GripHolderData, time.delta);
    }, { name: 'GripHoldSystem' }), { runAfter: [SystemLabel.Animator], runIf: fxPreviewOrPlayMode });
}

/**
 * Restores every joint and carried object a hold moved and forgets the holders, for an editor leaving preview.
 * Anything moved by something else since is left alone. @experimental
 */
export function releaseGripHolds(app: App): void {
    const world = app.world;
    const known = rigs.get(app);
    for (const state of known?.values() ?? []) {
        for (const [joint, written] of state.written) {
            const base = state.base.get(joint);
            if (!base || !world.valid(joint) || !world.has(joint, Transform)) continue;
            if (same((world.get(joint, Transform) as TransformData).rotation, written)) world.update(joint, Transform, (t: TransformData) => { t.rotation = { ...base }; });
        }
        for (const [object, { rest, put }] of state.carried) {
            if (!world.valid(object) || !world.has(object, Transform)) continue;
            const t0 = world.get(object, Transform) as TransformData;
            if (near(t0.position, put.p) && same(t0.rotation, put.r)) world.update(object, Transform, (t: TransformData) => { t.position = { ...rest.p }; t.rotation = { ...rest.r }; });
        }
    }
    known?.clear();
    releaseGripPoses(app);
}

const near = (a: Vec3, b: Vec3): boolean => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;

const parsedFingers = new Map<string, GripPoseDef | null>();
function inlineFingers(text: string): GripPoseDef | null {
    if (!text) return null;
    let pose = parsedFingers.get(text);
    if (pose === undefined) {
        if (parsedFingers.size > 64) parsedFingers.clear();
        pose = gripPoseFromJson(text);
        if (!pose) log.warn('animation', 'a GripProfile\'s fingers are not a grip pose in JSON: the pose by name is used');
        parsedFingers.set(text, pose);
    }
    return pose;
}

function hold(app: App, world: World, known: Map<Entity, HolderState>, rig: Entity, data: GripHolderData, dt: number): void {
    const paths = `${data.rightHand}|${data.leftHand}`;
    let state = known.get(rig);
    if (!state || state.paths !== paths) {
        const right = armOf(world, rig, 'right', data.rightHand), left = armOf(world, rig, 'left', data.leftHand);
        if (!right && !left) log.warn('animation', `a GripHolder found no arm with a hand on "${(world.tryGet(rig, Name) as { value?: string } | null)?.value ?? rig}"`);
        state = {
            arms: { right, left }, paths, held: 0 as Entity, amount: 0, speed: 0, from: new Map(), change: 1, changeSpeed: 0, written: new Map(), base: new Map(),
            carried: new Map(), asked: {}, short: { main: 0, support: 0 }, mirrored: false,
        };
        known.set(rig, state);
    }
    const held = data.held && world.valid(data.held) && world.has(data.held, GripProfile) ? data.held : 0 as Entity;
    if (held !== state.held) {
        // Ease every joint from where it was so the hands do not jump to the new grip.
        state.from = new Map(state.written);
        state.change = state.from.size ? 0 : 1;
        state.changeSpeed = 0;
        state.held = held;
    }
    [state.amount, state.speed] = ease(state.amount, state.speed, held ? Math.min(1, Math.max(0, data.weight)) : 0, data.blendSeconds, dt);
    [state.change, state.changeSpeed] = ease(state.change, state.changeSpeed, 1, data.blendSeconds, dt);
    const main = data.mainHand === GripHand.Left ? state.arms.left : state.arms.right;
    const support = data.mainHand === GripHand.Left ? state.arms.right : state.arms.left;
    const wanted = new Map<Entity, Quat>();
    const fingerNames: { arm: Arm; pose: string; inline: string; weight: number }[] = [];
    state.short = { main: 0, support: 0 };

    if (held && main) {
        const profile = world.get(held, GripProfile) as GripProfileData;
        state.mirrored = data.mainHand !== profile.hand;
        const place = (anchor: Pose3 | null): Pose3 | null => (anchor && state!.mirrored ? mirrored(anchor, profile.mirror) : anchor);
        const mainAnchor = place(profile.mainAnchor ? anchorOn(world, held, profile.mainAnchor) : null);
        const supportAnchor = place(profile.supportAnchor ? anchorOn(world, held, profile.supportAnchor) : null);
        if (mainAnchor) {
            const handWorld = worldOf(world, main.hand);
            let object: Pose3;
            if (data.placement === GripPlacement.Object) {
                object = worldOf(world, held);
                const goal = handFor(main, then(object, mainAnchor), handWorld.s);
                const turns = bendArm(world, main, goal.at, goal.turn);
                for (const [joint, turn] of turns) wanted.set(joint, turn);
                state.short.main = turns.short ?? 0;
            } else {
                object = then(then(handWorld, main.palm), inverse(mainAnchor));
                const parent = parentOf(world, held);
                const local = parent === null ? object : then(inverse(worldOf(world, parent)), object);
                const before = world.get(held, Transform) as TransformData;
                const carried = state.carried.get(held);
                if (!carried || !(near(before.position, carried.put.p) && same(before.rotation, carried.put.r))) {
                    state.carried.set(held, { rest: { p: { ...before.position }, r: { ...before.rotation } }, put: { p: { ...before.position }, r: { ...before.rotation } } });
                }
                world.update(held, Transform, (t: TransformData) => {
                    t.position = { ...local.p };
                    t.rotation = { ...local.r };
                });
                const after = world.get(held, Transform) as TransformData;
                state.carried.get(held)!.put = { p: { ...after.position }, r: { ...after.rotation } };
            }
            fingerNames.push({ arm: main, pose: profile.mainPose, inline: profile.mainFingers, weight: 1 });
            const supportWeight = Math.min(1, Math.max(0, data.supportWeight));
            if (support && supportAnchor && supportWeight > 0) {
                // The object never reads this hand.
                const goal = handFor(support, then(object, supportAnchor), worldOf(world, support.hand).s);
                const turns = bendArm(world, support, goal.at, goal.turn);
                for (const [joint, turn] of turns) {
                    wanted.set(joint, turn);
                    supportWeights.set(joint, supportWeight);
                }
                state.short.support = turns.short ?? 0;
                fingerNames.push({ arm: support, pose: profile.supportPose, inline: profile.supportFingers, weight: supportWeight });
            }
        }
    }

    // Captured poses are written here; inline and named grip poses go to the grip-pose system, which eases them over the hand.
    const now: HolderState['asked'] = {};
    const wrapOn = held && (world.get(held, GripProfile) as GripProfileData).wrap !== false ? { wrap: held } : {};
    for (const { arm, pose, inline, weight } of fingerNames) {
        const side = arm === state.arms.right ? 'right' : 'left';
        const joints = inlineFingers(inline);
        const captured = joints ? null : capturedFingers(arm, pose);
        if (captured) {
            for (const [joint, turn] of captured) { wanted.set(joint, turn); supportWeights.set(joint, weight); }
        } else if (joints) {
            now[side] = { key: inline, pose: joints, weight: 0, share: weight, ...wrapOn };
        } else if (gripPose(pose)) {
            now[side] = { key: pose, pose: gripPose(pose)!, weight: 0, share: weight, ...wrapOn };
        }
    }
    // Once let go, the last grip fades out with the hold.
    if (held && main) state.asked = now;
    if (state.amount > 0 || held) {
        const hands = { blendSeconds: data.blendSeconds, rightHand: data.rightHand, leftHand: data.leftHand } as Parameters<typeof askHeldHands>[2];
        for (const side of ['right', 'left'] as const) {
            const a = state.asked[side];
            if (a) hands[side] = { key: a.key, pose: a.pose, weight: state.amount * a.share, ...(a.wrap !== undefined ? { wrap: a.wrap } : {}) };
        }
        if (hands.right || hands.left) askHeldHands(app, rig, hands);
    } else {
        state.asked = {};
    }

    // Clip turn toward the hold's by `amount`, then from the old grip by `change`.
    const touched = new Set<Entity>([...wanted.keys(), ...state.written.keys()]);
    for (const joint of touched) {
        if (!world.valid(joint) || !world.has(joint, Transform)) continue;
        // Restored at the top of the frame, so this is the clip's turn: the new base.
        const clip = (world.get(joint, Transform) as TransformData).rotation;
        state.base.set(joint, { w: clip.w, x: clip.x, y: clip.y, z: clip.z });
        const target = wanted.get(joint);
        const share = state.amount * (supportWeights.get(joint) ?? 1);
        let out = target ? slerpQuat(clip, target, share) : clip;
        const from = state.from.get(joint);
        if (from && state.change < 1) out = slerpQuat(from, out, state.change);
        const value = q.normalize(out);
        world.update(joint, Transform, (t: TransformData) => { t.rotation = { ...value }; });
        const stored = (world.get(joint, Transform) as TransformData).rotation;
        if (target || state.change < 1) state.written.set(joint, { w: stored.w, x: stored.x, y: stored.y, z: stored.z });
        else state.written.delete(joint);
    }
    supportWeights.clear();
    if (state.change >= 1) state.from.clear();
}

/** Per joint share of the hold (the supporting hand's weight); reused across holders. */
const supportWeights = new Map<Entity, number>();

const same = (a: Quat, b: Quat): boolean => Math.abs(a.w - b.w) < 1e-6 && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;

/** @experimental */
export function gripHolderStatus(app: App, rig: Entity): {
    right: boolean; left: boolean; amount: number; held: Entity;
    /** World units; 0 where the arm reaches. */
    short: { main: number; support: number };
    /** Held by the other hand than the anchors were placed for. */
    mirrored: boolean;
    /** Wrist to middle knuckle in the hand's units, for sizing an anchor marker; 0 with no hand. */
    palm: number;
} | null {
    const state = rigs.get(app)?.get(rig);
    const arm = state?.arms.right ?? state?.arms.left;
    return state ? { right: !!state.arms.right, left: !!state.arms.left, amount: state.amount, held: state.held, short: { ...state.short }, mirrored: state.mirrored, palm: arm ? 2 * len(arm.palm.p) : 0 } : null;
}
