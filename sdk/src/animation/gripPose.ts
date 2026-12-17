// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    gripPose.ts
 * @brief   How a hand is held: a pistol grip, a hammer's handle, a cup, said once and fitting any hand.
 *
 * Bone rotations belong to one skeleton, so a pose says only how far each finger bends and fans and how far the thumb
 * comes across; the axes are worked out once from each rig's own hand. A holder can ask the fingers to close onto an
 * object's grip surfaces, the pose saying how far they may go.
 */
import type { App } from '../app/app';
import { defineComponent, getComponent, Children, Name, Parent, Transform, type ComponentDef, type TransformData } from '../ecs/component';
import { defineSystem, GetWorld, Schedule } from '../ecs/system';
import { Res, Time, type TimeData } from '../ecs/resource';
import type { World } from '../ecs/world';
import { resolveChildEntity } from '../ecs/childPath';
import { fxPreviewOrPlayMode } from '../ecs/env';
import { SystemLabel } from '../ecs/systemLabels';
import { log } from '../util/logger';
import { q } from '../math/quat';
import type { Entity } from '../types';
import { leanQuat } from './quatMix';
import { boneDistance, closeFinger, surfacesUnder, type PlacedSurface } from './gripContact';
import { v3 } from '../math/vec3';

/** How one finger is held. @experimental */
export interface GripFinger {
    /** 0 as the rig rests to 1 closed. */
    curl: number;
    /** The first joint's bend where it differs (a finger laid along a frame, or hooked). Defaults to `curl`. */
    base?: number;
    /** -1 to 1. */
    spread?: number;
    /** Each joint's bend, knuckle first, in degrees from rest. Overrides `curl` and `base`. */
    bend?: [number, number, number];
    /** Degrees out from the middle of the hand: index and middle toward the thumb, ring and little away. Overrides `spread`. */
    fan?: number;
}

/** The thumb is held as a reach toward the other fingers. @experimental */
export interface GripThumb {
    /** 0 at rest to 1 at its target. */
    opposition: number;
    /** The middle of the middle finger (fist, handle) or the index tip (pinch). Defaults to `fingers`. */
    to?: 'fingers' | 'index';
    /** How far short it stops, in index-finger lengths. Defaults to 0. */
    gap?: number;
}

/** Names no bone, so it fits any rig. @experimental */
export interface GripPoseDef {
    thumb: GripThumb;
    index: GripFinger;
    middle: GripFinger;
    ring: GripFinger;
    pinky: GripFinger;
    /** The index finger fully pressed, as the trigger amount goes to 1. Absent, `trigger` does nothing. */
    trigger?: GripFinger;
}

const f = (curl: number, base?: number, spread?: number): GripFinger => ({ curl, ...(base !== undefined ? { base } : {}), ...(spread !== undefined ? { spread } : {}) });
const thumb = (opposition: number, gap = 0, to: 'fingers' | 'index' = 'fingers'): GripThumb => ({ opposition, gap, to });

const poses = new Map<string, GripPoseDef>(Object.entries({
    open: { thumb: thumb(0), index: f(0), middle: f(0), ring: f(0), pinky: f(0) },
    relaxed: { thumb: thumb(0.25, 0.6), index: f(0.18, 0.15), middle: f(0.25, 0.2), ring: f(0.3, 0.25), pinky: f(0.35, 0.3) },
    fist: { thumb: thumb(1), index: f(1), middle: f(1), ring: f(1), pinky: f(1) },
    pistol: {
        thumb: thumb(1, 0.4), index: f(0.1, 0.32), middle: f(0.78, 0.72), ring: f(0.82, 0.76), pinky: f(0.85, 0.8),
        trigger: f(0.55, 0.42),
    },
    support: { thumb: thumb(0.9, 0.5), index: f(0.4, 0.35), middle: f(0.45, 0.4), ring: f(0.48, 0.42), pinky: f(0.5, 0.45) },
    handle: { thumb: thumb(1, 0.1), index: f(0.78, 0.7), middle: f(0.82, 0.75), ring: f(0.85, 0.78), pinky: f(0.88, 0.8) },
    pinch: { thumb: thumb(1, 0, 'index'), index: f(0.55, 0.5), middle: f(0.25, 0.2), ring: f(0.25, 0.2), pinky: f(0.25, 0.2) },
    cup: { thumb: thumb(0.9, 0.8), index: f(0.45, 0.25, 0.3), middle: f(0.45, 0.25, 0.3), ring: f(0.45, 0.25, 0.3), pinky: f(0.45, 0.25, 0.3) },
} satisfies Record<string, GripPoseDef>));

/** Adds or replaces a pose by name. @experimental */
export function registerGripPose(name: string, pose: GripPoseDef): void {
    poses.set(name, pose);
}

/** @experimental */
export function gripPoseNames(): string[] {
    return [...poses.keys()];
}

/** @experimental */
export function gripPose(name: string): GripPoseDef | undefined {
    return poses.get(name);
}

/** @experimental */
export interface GripPoseData {
    /** Empty leaves that hand to whatever else moves it. */
    rightPose: string;
    leftPose: string;
    /** Applied over what a clip does with the fingers. */
    rightWeight: number;
    leftWeight: number;
    /** 0 resting to 1 pressing. */
    rightTrigger: number;
    leftTrigger: number;
    /** Roughly how long a change of pose takes. */
    blendSeconds: number;
    /** Path from this entity; empty looks for it by name. */
    rightHand: string;
    leftHand: string;
}

/**
 * Holds a rig's hands in a named pose. Goes on the rig's root.
 *
 * @experimental
 */
export const GripPose: ComponentDef<GripPoseData> = /* @__PURE__ */ defineComponent<GripPoseData>('GripPose', {
    rightPose: '', leftPose: '', rightWeight: 1, leftWeight: 1, rightTrigger: 0, leftTrigger: 0, blendSeconds: 0.15, rightHand: '', leftHand: '',
}, {
    fields: {
        rightPose: { category: 'Right Hand', tooltip: 'open, relaxed, fist, pistol, support, handle, pinch, cup, or one the game registers. Empty leaves the hand alone.' },
        rightWeight: { min: 0, max: 1, step: 0.01, category: 'Right Hand', tooltip: 'How much of the pose applies, over what a clip is doing with the fingers.' },
        rightTrigger: { min: 0, max: 1, step: 0.01, category: 'Right Hand', tooltip: 'How far the index finger has gone from resting to pressing, in a pose that has both.' },
        rightHand: { category: 'Right Hand', advanced: true, tooltip: 'The hand joint, by path from this entity. Empty looks for it by name.' },
        leftPose: { category: 'Left Hand', tooltip: 'open, relaxed, fist, pistol, support, handle, pinch, cup, or one the game registers. Empty leaves the hand alone.' },
        leftWeight: { min: 0, max: 1, step: 0.01, category: 'Left Hand', tooltip: 'How much of the pose applies, over what a clip is doing with the fingers.' },
        leftTrigger: { min: 0, max: 1, step: 0.01, category: 'Left Hand', tooltip: 'How far the index finger has gone from resting to pressing, in a pose that has both.' },
        leftHand: { category: 'Left Hand', advanced: true, tooltip: 'The hand joint, by path from this entity. Empty looks for it by name.' },
        blendSeconds: { min: 0, step: 0.01, unit: 's', tooltip: 'About how long a change of pose takes.' },
    },
});

interface Quat { w: number; x: number; y: number; z: number }
interface Vec3 { x: number; y: number; z: number }

/** Also the order a hand's numbers are kept in. */
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
type FingerName = (typeof FINGERS)[number];

const NAME_OF: Record<FingerName, RegExp> = {
    thumb: /thumb/i, index: /index|pointer/i, middle: /middle/i, ring: /(?<![a-z])ring|[a-z]ring(?=[\d_.:-]|$)/i, pinky: /pinky|pinkie|little/i,
};
/** Palm bones: never bent, and a finger's first joint may hang from one. */
const INSIDE_PALM = /metacarpal|palm/i;

/** Each joint's closed bend, knuckle first, in radians. */
const CLOSED = [Math.PI / 2, (100 * Math.PI) / 180, (70 * Math.PI) / 180];
const SPREAD = (15 * Math.PI) / 180;
const FAN: Record<FingerName, number> = { thumb: 0, index: 1, middle: 0.15, ring: -0.6, pinky: -1 };

const { add, sub, dot, scale, cross } = v3;
/** Unit vector; one shorter than 1e-9 is zero. */
const norm = (a: Vec3): Vec3 => { const l = v3.len(a); return l < 1e-9 ? v3.create() : v3.scale(a, 1 / l); };
const axisAngle = (axis: Vec3, radians: number): Quat => {
    const s = Math.sin(radians / 2);
    return { w: Math.cos(radians / 2), x: axis.x * s, y: axis.y * s, z: axis.z * s };
};

const nameOf = (world: World, e: Entity): string => (world.tryGet(e, Name) as { value?: string } | null)?.value ?? '';
const childrenOf = (world: World, e: Entity): Entity[] => (world.tryGet(e, Children) as { entities?: Entity[] } | null)?.entities ?? [];

/** Axes are in the joint's own frame. */
interface Joint {
    entity: Entity;
    rest: Quat;
    /** Offset from its parent at rest. */
    at: Vec3;
    curlAxis: Vec3;
    /** On a finger's first joint. */
    spreadAxis?: Vec3;
    /** What this wrote last, to tell it from what a clip has written since. */
    written: Quat;
}

type Finger = {
    name: FingerName; joints: Joint[]; fan: number;
    /** The first joint's parent (the hand or a palm bone) in the hand's frame. */
    root: { p: Vec3; r: Quat };
    /** From the last bent joint. */
    tip: Vec3;
};

/**
 * Flat so two poses can be eased between: each finger's three bends and lean
 * (radians), then the thumb's reach, its index-tip share and its gap.
 */
const PER_FINGER = 4;
const NUMBERS = FINGERS.length * PER_FINGER + 3;
const REACH = NUMBERS - 3, TO_INDEX = NUMBERS - 2, GAP = NUMBERS - 1;

/** Sign of a positive `fan` along each finger's spread axis: out from the middle of the hand. */
const FAN_SIDE: Record<FingerName, number> = { thumb: 0, index: 1, middle: 1, ring: -1, pinky: -1 };
const RAD = Math.PI / 180;
const clampTo = (v: number, lo: number, hi: number): number => (v > lo ? (v < hi ? v : hi) : lo);

/** Three bends and the lean, in radians. */
function anglesOf(name: FingerName, finger: GripFinger | undefined): [number, number, number, number] {
    const curl = clamp01OrZero(finger?.curl ?? 0), base = clamp01OrZero(finger?.base ?? finger?.curl ?? 0);
    const bend = (i: number, fallback: number): number => {
        const deg = finger?.bend?.[i];
        return typeof deg === 'number' && Number.isFinite(deg) ? clampTo(deg, -45, 130) * RAD : fallback;
    };
    const fan = finger?.fan;
    return [
        bend(0, base * CLOSED[0]!), bend(1, curl * CLOSED[1]!), bend(2, curl * CLOSED[2]!),
        typeof fan === 'number' && Number.isFinite(fan) ? FAN_SIDE[name] * clampTo(fan, -30, 30) * RAD : clampTo(finger?.spread ?? 0, -1, 1) * FAN[name] * SPREAD,
    ];
}

function numbersOf(pose: GripPoseDef | null, out: Float64Array): void {
    let i = 0;
    for (const name of FINGERS) {
        const angles = name === 'thumb' ? [0, 0, 0, 0] : anglesOf(name, pose?.[name]);
        for (const a of angles) out[i++] = a;
    }
    out[REACH] = clamp01OrZero(pose?.thumb?.opposition ?? 0);
    out[TO_INDEX] = pose?.thumb?.to === 'index' ? 1 : 0;
    out[GAP] = Math.max(0, pose?.thumb?.gap ?? 0);
}

const clamp01OrZero = (v: number): number => (v > 0 ? (v < 1 ? v : 1) : 0);

/**
 * The same pose with every finger given joint by joint in degrees, for an editor
 * to change one joint at a time.
 *
 * @experimental
 */
export function gripPoseByJoint(pose: GripPoseDef): GripPoseDef {
    const deg = (r: number): number => Math.round((r / RAD) * 10) / 10;
    const byJoint = (name: FingerName, finger: GripFinger | undefined): GripFinger => {
        const [a0, a1, a2, lean] = anglesOf(name, finger);
        const side = FAN_SIDE[name];
        return { curl: finger?.curl ?? 0, bend: [deg(a0), deg(a1), deg(a2)], fan: side ? deg(lean / side) : 0 };
    };
    const out: GripPoseDef = {
        thumb: { opposition: clamp01OrZero(pose.thumb?.opposition ?? 0), to: pose.thumb?.to === 'index' ? 'index' : 'fingers', gap: Math.max(0, pose.thumb?.gap ?? 0) },
        index: byJoint('index', pose.index), middle: byJoint('middle', pose.middle), ring: byJoint('ring', pose.ring), pinky: byJoint('pinky', pose.pinky),
    };
    if (pose.trigger) out.trigger = byJoint('index', pose.trigger);
    return out;
}

/** Parts left out are open; null for text that is not a pose. @experimental */
export function gripPoseFromJson(text: string): GripPoseDef | null {
    if (!text) return null;
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return null; }
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const finger = (v: unknown): GripFinger => {
        const f = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
        const out: GripFinger = { curl: num(f.curl) ?? 0 };
        if (num(f.base) !== undefined) out.base = num(f.base);
        if (num(f.spread) !== undefined) out.spread = num(f.spread);
        if (Array.isArray(f.bend) && f.bend.length === 3 && f.bend.every((x) => num(x) !== undefined)) out.bend = [f.bend[0], f.bend[1], f.bend[2]] as [number, number, number];
        if (num(f.fan) !== undefined) out.fan = num(f.fan);
        return out;
    };
    const t = (o.thumb && typeof o.thumb === 'object' ? o.thumb : {}) as Record<string, unknown>;
    const pose: GripPoseDef = {
        thumb: { opposition: num(t.opposition) ?? 0, to: t.to === 'index' ? 'index' : 'fingers', gap: num(t.gap) ?? 0 },
        index: finger(o.index), middle: finger(o.middle), ring: finger(o.ring), pinky: finger(o.pinky),
    };
    if (o.trigger) pose.trigger = finger(o.trigger);
    return pose;
}

interface HandState {
    hand: Entity;
    fingers: Finger[];
    missing: FingerName[];
    /** `current` and `weight` ease toward `wanted`. */
    current: Float64Array;
    wanted: Float64Array;
    /** The pose's own numbers; `wanted` stops short of them where fingers meet a surface. */
    posed: Float64Array;
    /** Set while closing onto surfaces: who touches, the surfaces, and the hand's world frame. */
    touching: FingerName[];
    thumbTouching: boolean;
    surfaces: PlacedSurface[] | null;
    world: { p: Vec3; r: Quat; s: number };
    weight: number;
    /** Per number, then the weight. */
    speed: Float64Array;
    /** `current` and `weight` have arrived and everything written still stands. */
    settled: boolean;
    pose: string;
    trigger: number;
    /** Null without a thumb chain long enough to bend. */
    thumb: ThumbReach | null;
    /** In the hand's frame. */
    palm: Vec3;
    across: Vec3;
    /** The index finger's length: the gap unit, and a scale for finger thickness. */
    reachUnit: number;
    index: Entity[];
    middle: Entity[];
}

/** The thumb chain at rest, in the hand's frame. */
interface ThumbReach {
    root: Vec3;
    lengths: [number, number, number];
    restDirs: [Vec3, Vec3, Vec3];
    /** Each joint's turn from the hand. */
    restTurns: [Quat, Quat, Quat];
    /** The joint the thumb's root hangs from. */
    parentTurn: Quat;
    restTip: Vec3;
}

/** Bones named for the finger, knuckle first, searched through palm bones. */
function fingerChain(world: World, hand: Entity, name: FingerName): Entity[] {
    const pattern = NAME_OF[name];
    const search = (at: Entity, depth: number): Entity | null => {
        if (depth > 3) return null;
        for (const child of childrenOf(world, at)) {
            if (pattern.test(nameOf(world, child)) && !INSIDE_PALM.test(nameOf(world, child))) return child;
        }
        for (const child of childrenOf(world, at)) {
            const named = nameOf(world, child);
            // Through the palm's own bones, and not into something held.
            if (INSIDE_PALM.test(named)) { const found = search(child, depth + 1); if (found !== null) return found; }
        }
        return null;
    };
    const first = search(hand, 0);
    if (first === null) return [];
    const chain = [first];
    for (let at = first, guard = 0; guard < 6; guard++) {
        const next = childrenOf(world, at).find((c) => pattern.test(nameOf(world, c))) ?? null;
        if (next === null) break;
        chain.push(next);
        at = next;
    }
    return chain;
}

function fromHand(world: World, chain: Entity[]): { at: Vec3[]; turn: Quat[] } {
    let position: Vec3 = { x: 0, y: 0, z: 0 };
    let rotation: Quat = { w: 1, x: 0, y: 0, z: 0 };
    const at: Vec3[] = [], turn: Quat[] = [];
    for (const joint of chain) {
        const local = world.get(joint, Transform) as TransformData;
        position = add(position, q.rotate(rotation, local.position));
        rotation = q.normalize(q.mul(rotation, local.rotation));
        at.push(position);
        turn.push(rotation);
    }
    return { at, turn };
}

/** Palm normal and the across-to-thumb direction in the hand's frame; null with too few fingers. */
function palmOf(world: World, side: 'right' | 'left', chains: Partial<Record<FingerName, Entity[]>>): { palm: Vec3; across: Vec3; forward: Vec3 } | null {
    const knuckle = (name: FingerName): Vec3 | null => {
        const chain = chains[name];
        return chain && chain.length ? fromHand(world, chain).at[0]! : null;
    };
    const outer = knuckle('index') ?? knuckle('middle');
    const inner = knuckle('pinky') ?? knuckle('ring') ?? knuckle('middle');
    const middle = knuckle('middle') ?? outer;
    if (!outer || !inner || !middle) return null;
    const across = norm(sub(outer, inner));
    if (Math.hypot(across.x, across.y, across.z) < 0.5) return null;
    // The way the fingers themselves point, and square to the knuckles: a wrist is rarely straight behind its middle finger.
    const long = chains.middle && chains.middle.length > 1 ? chains.middle : chains.index && chains.index.length > 1 ? chains.index : null;
    const placed = long ? fromHand(world, long).at : null;
    const along = placed ? sub(placed[1]!, placed[0]!) : middle;
    const forward = norm(sub(along, scale(across, dot(along, across))));
    // The cross product's sign differs by hand: a right hand, fingers ahead and thumb left, faces down.
    const palm = norm(scale(cross(forward, across), side === 'right' ? -1 : 1));
    return Math.hypot(palm.x, palm.y, palm.z) < 0.5 ? null : { palm, across, forward };
}

/** Worked out once from the rig as it stands now. */
function buildHand(world: World, hand: Entity, side: 'right' | 'left'): HandState | null {
    const chains: Partial<Record<FingerName, Entity[]>> = {};
    for (const name of FINGERS) chains[name] = fingerChain(world, hand, name);
    const shape = palmOf(world, side, chains);
    if (!shape) return null;
    const { palm, across } = shape;
    const fingers: Finger[] = [];
    const missing: FingerName[] = [];
    for (const name of FINGERS) {
        const chain = chains[name]!;
        if (chain.length === 0) { missing.push(name); continue; }
        const { at, turn } = fromHand(world, chain);
        const pointing = norm(chain.length > 1 ? sub(at[1]!, at[0]!) : at[0]!);
        const bend = norm(cross(pointing, palm));
        // A fourth bone is the tip's end, which nothing bends.
        const moved = chain.slice(0, 3);
        const joints: Joint[] = moved.map((entity, i) => {
            const toJoint = q.conjugate(turn[i]!);
            const rest = q.normalize((world.get(entity, Transform) as TransformData).rotation);
            const at0 = (world.get(entity, Transform) as TransformData).position;
            const joint: Joint = { entity, rest: { ...rest }, at: { x: at0.x, y: at0.y, z: at0.z }, curlAxis: norm(q.rotate(toJoint, bend)), written: { ...rest } };
            if (i === 0) {
                joint.spreadAxis = norm(q.rotate(toJoint, palm));
                // Toward the index finger for a positive spread.
                if (dot(cross(palm, pointing), across) < 0) joint.spreadAxis = scale(joint.spreadAxis, -1);
            }
            return joint;
        });
        fingers.push({ name, joints, fan: FAN[name], root: rootOf(world, hand, chain[0]!), tip: tipOf(world, chain) });
    }
    const index = chains.index ?? [], middle = chains.middle ?? [];
    const lengthOf = (chain: Entity[]): number => {
        const at = chain.length ? fromHand(world, chain).at : [];
        let n = 0;
        for (let i = 1; i < at.length; i++) n += Math.hypot(at[i]!.x - at[i - 1]!.x, at[i]!.y - at[i - 1]!.y, at[i]!.z - at[i - 1]!.z);
        return n;
    };
    const reachUnit = lengthOf(index) || lengthOf(middle) || 0;
    return {
        hand, fingers, missing, current: new Float64Array(NUMBERS), wanted: new Float64Array(NUMBERS), posed: new Float64Array(NUMBERS), touching: [], thumbTouching: false, surfaces: null,
        world: { p: { x: 0, y: 0, z: 0 }, r: { w: 1, x: 0, y: 0, z: 0 }, s: 1 }, weight: 0, speed: new Float64Array(NUMBERS + 1), settled: false, pose: '', trigger: 0,
        thumb: thumbReach(world, chains.thumb ?? []), palm, across, reachUnit, index, middle,
    };
}

function rootOf(world: World, hand: Entity, first: Entity): { p: Vec3; r: Quat } {
    const up: Entity[] = [];
    for (let at = (world.tryGet(first, Parent) as { entity?: Entity } | null)?.entity, guard = 0; at !== undefined && at !== hand && guard < 8; guard++) {
        up.unshift(at);
        at = (world.tryGet(at, Parent) as { entity?: Entity } | null)?.entity;
    }
    let p: Vec3 = { x: 0, y: 0, z: 0 }, r: Quat = { w: 1, x: 0, y: 0, z: 0 };
    for (const e of up) {
        const local = world.get(e, Transform) as TransformData;
        p = add(p, q.rotate(r, local.position));
        r = q.normalize(q.mul(r, local.rotation));
    }
    return { p, r };
}

/** The next bone where there is one, else 0.8 of the previous bone's length. */
function tipOf(world: World, chain: Entity[]): Vec3 {
    if (chain.length > 3) return { ...(world.get(chain[3]!, Transform) as TransformData).position };
    const last = chain[chain.length - 1]!;
    const local = world.get(last, Transform) as TransformData;
    return scale(q.rotate(q.conjugate(q.normalize(local.rotation)), local.position), 0.8);
}

/** Null with fewer than three bones, since two cannot both reach and curl. */
function thumbReach(world: World, chain: Entity[]): ThumbReach | null {
    if (chain.length < 3) return null;
    const { at, turn } = fromHand(world, chain);
    const segment = (i: number): Vec3 => sub(at[i + 1]!, at[i]!);
    const third = chain.length > 3 ? segment(2) : scale(segment(1), 0.85);
    const lengths: [number, number, number] = [Math.hypot(...xyz(segment(0))), Math.hypot(...xyz(segment(1))), Math.hypot(...xyz(third))];
    if (lengths.some((l) => !(l > 1e-6))) return null;
    const local0 = (world.get(chain[0]!, Transform) as TransformData).rotation;
    return {
        root: at[0]!, lengths, restDirs: [norm(segment(0)), norm(segment(1)), norm(third)], restTurns: [turn[0]!, turn[1]!, turn[2]!],
        parentTurn: q.normalize(q.mul(turn[0]!, q.conjugate(local0))), restTip: add(at[2]!, third),
    };
}

const xyz = (v: Vec3): [number, number, number] => [v.x, v.y, v.z];

/** The tip when the second and third joints each turn by `bend`, along and square to the first bone. */
function chainTip(lengths: readonly number[], bend: number): [number, number] {
    const [a, b, c] = lengths as [number, number, number];
    return [a + b * Math.cos(bend) + c * Math.cos(2 * bend), b * Math.sin(bend) + c * Math.sin(2 * bend)];
}

/**
 * Each joint's turn from the hand so the tip lands on `goal`, curling toward `inward`; the bend is found by
 * bisection. `points` receives the root, joints and tip in the hand's frame.
 */
function reachThumb(reach: ThumbReach, goal: Vec3, inward: Vec3, points?: Vec3[]): [Quat, Quat, Quat] {
    const toGoal = sub(goal, reach.root);
    const total = reach.lengths[0] + reach.lengths[1] + reach.lengths[2];
    const want = Math.min(Math.max(Math.hypot(...xyz(toGoal)), total * 0.35), total - 1e-6);
    let lo = 0, hi = 1.7;
    for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        const [x, y] = chainTip(reach.lengths, mid);
        if (Math.hypot(x, y) > want) lo = mid; else hi = mid;
    }
    const bend = (lo + hi) / 2;
    const [tx, ty] = chainTip(reach.lengths, bend);
    const lean = Math.atan2(ty, tx);
    const u = norm(toGoal);
    const off = sub(inward, scale(u, dot(inward, u)));
    const v = Math.hypot(...xyz(off)) > 1e-6 ? norm(off) : norm(cross(u, { x: 0, y: 0, z: 1 }));
    const along = (angle: number): Vec3 => add(scale(u, Math.cos(angle)), scale(v, Math.sin(angle)));
    const dirs = [along(-lean), along(bend - lean), along(2 * bend - lean)];
    if (points) {
        let at = reach.root;
        points.push(at);
        for (let i = 0; i < 3; i++) { at = add(at, scale(dirs[i]!, reach.lengths[i]!)); points.push(at); }
    }
    // The shortest turn from where the parent left each bone, so no twist is added.
    const turns: Quat[] = [];
    let parentNow = reach.parentTurn, parentRest = reach.parentTurn;
    for (let i = 0; i < 3; i++) {
        const carried = q.normalize(q.mul(q.mul(parentNow, q.conjugate(parentRest)), reach.restTurns[i]!));
        const facing = q.rotate(q.mul(parentNow, q.conjugate(parentRest)), reach.restDirs[i]!);
        const turned = q.normalize(q.mul(q.rotationTo(facing, dirs[i]!), carried));
        turns.push(turned);
        parentRest = reach.restTurns[i]!;
        parentNow = turned;
    }
    return turns as [Quat, Quat, Quat];
}

const NAMED_HAND = /hand|wrist/i;
const NOT_A_HAND = /thumb|index|middle|ring|pinky|pinkie|little|finger|metacarpal|palm/i;
const IS_RIGHT = /right|(^|[^a-z])r($|[^a-z])/i;
const IS_LEFT = /left|(^|[^a-z])l($|[^a-z])/i;

/**
 * The palm in the hand's frame: centre halfway to the middle knuckle, +Z along the fingers, +Y the way the palm
 * faces. @internal
 */
export function palmFrameOf(world: World, hand: Entity, side: 'right' | 'left'): { center: Vec3; turn: Quat } | null {
    const chains: Partial<Record<FingerName, Entity[]>> = {};
    for (const name of FINGERS) chains[name] = fingerChain(world, hand, name);
    const shape = palmOf(world, side, chains);
    const knuckle = (chains.middle?.length ? chains.middle : chains.index?.length ? chains.index : chains.ring) ?? null;
    if (!shape || !knuckle?.length) return null;
    const z = shape.forward, y = norm(sub(shape.palm, scale(z, dot(shape.palm, z))));
    const x = cross(y, z);
    return { center: scale(fromHand(world, [knuckle[0]!]).at[0]!, 0.5), turn: basisTurn(x, y, z) };
}

function basisTurn(x: Vec3, y: Vec3, z: Vec3): Quat {
    const trace = x.x + y.y + z.z;
    let w: number, qx: number, qy: number, qz: number;
    if (trace > 0) {
        const s = Math.sqrt(trace + 1) * 2;
        w = s / 4; qx = (y.z - z.y) / s; qy = (z.x - x.z) / s; qz = (x.y - y.x) / s;
    } else if (x.x > y.y && x.x > z.z) {
        const s = Math.sqrt(1 + x.x - y.y - z.z) * 2;
        w = (y.z - z.y) / s; qx = s / 4; qy = (y.x + x.y) / s; qz = (z.x + x.z) / s;
    } else if (y.y > z.z) {
        const s = Math.sqrt(1 + y.y - x.x - z.z) * 2;
        w = (z.x - x.z) / s; qx = (y.x + x.y) / s; qy = s / 4; qz = (z.y + y.z) / s;
    } else {
        const s = Math.sqrt(1 + z.z - x.x - y.y) * 2;
        w = (x.y - y.x) / s; qx = (z.x + x.z) / s; qy = (z.y + y.z) / s; qz = s / 4;
    }
    return q.normalize({ w, x: qx, y: qy, z: qz });
}

/** Breadth first. @internal */
export function findHand(world: World, root: Entity, side: 'right' | 'left'): Entity | null {
    const wanted = side === 'right' ? IS_RIGHT : IS_LEFT;
    const queue: Entity[] = [root];
    for (let i = 0; i < queue.length && i < 512; i++) {
        const at = queue[i]!;
        const name = nameOf(world, at);
        if (at !== root && NAMED_HAND.test(name) && !NOT_A_HAND.test(name) && wanted.test(name) && fingerChain(world, at, 'middle').length + fingerChain(world, at, 'index').length > 0) return at;
        queue.push(...childrenOf(world, at));
    }
    return null;
}

interface RigState { right: HandState | null; left: HandState | null; rightHand: string; leftHand: string; tried: { right: boolean; left: boolean }; byComponent: boolean; blend: number }

const SAME = 1e-6;
const same = (a: Quat, b: Quat): boolean => Math.abs(a.w - b.w) < SAME && Math.abs(a.x - b.x) < SAME && Math.abs(a.y - b.y) < SAME && Math.abs(a.z - b.z) < SAME;

/**
 * Critically damped, so it starts from still and settles without overshoot; a fixed share of the gap per frame
 * would be fastest on the first and make a finger jump.
 */
function ease(value: number, wanted: number, state: HandState, slot: number, blend: number, dt: number): number {
    if (blend <= 0) { state.speed[slot] = 0; return wanted; }
    const omega = 6 / blend;
    const gap = value - wanted;
    const carry = (state.speed[slot]! + omega * gap) * dt;
    const fade = Math.exp(-omega * dt);
    const speed = (state.speed[slot]! - omega * carry) * fade;
    const next = wanted + (gap + carry) * fade;
    if (Math.abs(next - wanted) < 1e-3 && Math.abs(speed) < 1e-2) { state.speed[slot] = 0; return wanted; }
    state.speed[slot] = speed;
    return next;
}

/** World positions of the joints and tip for these bends and lean. */
function fingerInWorld(state: HandState, finger: Finger, bends: readonly number[], lean: number): Vec3[] {
    let p = finger.root.p, r = finger.root.r;
    const out: Vec3[] = [];
    const w = state.world;
    const toWorld = (v: Vec3): Vec3 => add(w.p, q.rotate(w.r, scale(v, w.s)));
    for (let i = 0; i < finger.joints.length; i++) {
        const joint = finger.joints[i]!;
        p = add(p, q.rotate(r, joint.at));
        let turn = axisAngle(joint.curlAxis, bends[i] ?? 0);
        if (joint.spreadAxis && lean !== 0) turn = q.mul(axisAngle(joint.spreadAxis, lean), turn);
        r = q.normalize(q.mul(r, q.mul(joint.rest, turn)));
        out.push(toWorld(p));
    }
    out.push(toWorld(add(p, q.rotate(r, finger.tip))));
    return out;
}

/** Bone-to-skin radius, as a share of the index finger's length. */
const THICKNESS = 0.08;

/**
 * Close each finger from open toward the pose until it meets a surface, writing `wanted`; answers whether that
 * changed. The thumb is handled in `thumbTurns`.
 */
function closeOnto(world: World, state: HandState, surfaces: PlacedSurface[]): boolean {
    const t = world.get(state.hand, Transform) as TransformData;
    state.world = { p: { ...t.worldPosition }, r: q.normalize(t.worldRotation), s: Math.abs(t.worldScale.x) || 1 };
    state.surfaces = surfaces;
    const skin = state.reachUnit * THICKNESS * state.world.s;
    let changed = false;
    const touching: FingerName[] = [];
    for (const finger of state.fingers) {
        if (finger.name === 'thumb') continue;
        const at = FINGERS.indexOf(finger.name) * PER_FINGER;
        const n = finger.joints.length;
        const limit = Array.from({ length: n }, (_, i) => state.posed[at + i]!);
        const lean = state.posed[at + 3]!;
        const start = limit.map((b) => Math.min(0, b));
        // A bone already within its thickness of a surface as the finger opens (a handle pressed into the palm) may go on, but no deeper than it started.
        const open = fingerInWorld(state, finger, start, lean);
        const reach = Array.from({ length: n }, (_, k) => Math.min(skin, boneDistance(surfaces, open[k]!, open[k + 1]!) - 1e-6));
        const { bends, touched } = closeFinger(start, limit, (b, from) => {
            const points = fingerInWorld(state, finger, b, lean);
            for (let k = from; k < n; k++) if (boneDistance(surfaces, points[k]!, points[k + 1]!) <= reach[k]!) return k;
            return -1;
        });
        if (touched) touching.push(finger.name);
        for (let i = 0; i < n; i++) {
            if (Math.abs(state.wanted[at + i]! - bends[i]!) > 1e-5) { state.wanted[at + i] = bends[i]!; changed = true; }
        }
    }
    state.touching = touching;
    return changed;
}

/** False once something else, such as a clip, has turned a joint since this wrote it. */
function standsAsWritten(world: World, state: HandState): boolean {
    for (const finger of state.fingers) {
        for (const joint of finger.joints) {
            if (!world.valid(joint.entity) || !same((world.get(joint.entity, Transform) as TransformData).rotation, joint.written)) return false;
        }
    }
    return true;
}

/** One frame of one hand. `poseName` tells poses apart; `def` is the pose. */
function holdHand(world: World, state: HandState, poseName: string, def: GripPoseDef | null, weight: number, trigger: number, blend: number, dt: number, moved: boolean, surfaces: PlacedSurface[] | null): void {
    const pose = poseName ? def : null;
    if (poseName !== state.pose) {
        if (poseName && !pose) log.warn('animation', `there is no grip pose called "${poseName}": the hand is left alone`);
        state.pose = poseName;
        // A released hand keeps its numbers and fades by weight.
        if (pose) { numbersOf(pose, state.posed); state.wanted.set(state.posed); }
        state.settled = false;
    }
    if (pose && surfaces && surfaces.length) {
        if (closeOnto(world, state, surfaces)) state.settled = false;
    } else if (state.surfaces) {
        state.surfaces = null;
        state.touching = [];
        if (pose) state.wanted.set(state.posed);
        state.settled = false;
    }
    const wantedWeight = pose ? clamp01OrZero(weight) : 0;
    const press = pose?.trigger ? clamp01OrZero(trigger) : 0;
    if (press !== state.trigger) { state.trigger = press; state.settled = false; }
    if (wantedWeight !== state.weight) state.settled = false;
    if (state.settled && !moved && standsAsWritten(world, state)) return;

    let arrived = true;
    for (let i = 0; i < NUMBERS; i++) {
        const next = ease(state.current[i]!, state.wanted[i]!, state, i, blend, dt);
        state.current[i] = next;
        if (next !== state.wanted[i]) arrived = false;
    }
    state.weight = ease(state.weight, wantedWeight, state, NUMBERS, blend, dt);
    if (state.weight !== wantedWeight) arrived = false;

    // The thumb last: what it reaches for is where the other fingers have just been put.
    const ordered = [...state.fingers.filter((x) => x.name !== 'thumb'), ...state.fingers.filter((x) => x.name === 'thumb')];
    for (const finger of ordered) {
        const reached = finger.name === 'thumb' && state.thumb ? thumbTurns(world, state) : null;
        const at = FINGERS.indexOf(finger.name) * PER_FINGER;
        const bends = [state.current[at]!, state.current[at + 1]!, state.current[at + 2]!];
        const lean = state.current[at + 3]!;
        if (finger.name === 'index' && press > 0 && pose?.trigger) {
            const pressed = anglesOf('index', pose.trigger);
            for (let i = 0; i < 3; i++) bends[i] = bends[i]! + (pressed[i]! - bends[i]!) * press;
        }
        for (let i = 0; i < finger.joints.length; i++) {
            const joint = finger.joints[i]!;
            let target: Quat;
            if (reached) {
                // From a turn relative to the hand to one relative to the parent joint.
                const parent = i === 0 ? state.thumb!.parentTurn : reached[i - 1]!;
                target = q.normalize(q.mul(q.conjugate(parent), reached[i]!));
            } else {
                let turn = axisAngle(joint.curlAxis, bends[i]!);
                if (joint.spreadAxis && lean !== 0) turn = q.mul(axisAngle(joint.spreadAxis, lean), turn);
                target = q.normalize(q.mul(joint.rest, turn));
            }
            const local = world.get(joint.entity, Transform) as TransformData;
            // Moved since this wrote it means a clip drives it, so blend over that; otherwise over rest.
            const from = same(local.rotation, joint.written) ? joint.rest : local.rotation;
            const out = { w: from.w, x: from.x, y: from.y, z: from.z };
            if (state.weight >= 1) { out.w = target.w; out.x = target.x; out.y = target.y; out.z = target.z; }
            else leanQuat(out, target, state.weight);
            const written = q.normalize(out);
            world.update(joint.entity, Transform, (t: TransformData) => { t.rotation = { w: written.w, x: written.x, y: written.y, z: written.z }; });
            joint.written = { ...((world.get(joint.entity, Transform) as TransformData).rotation) };
        }
    }
    state.settled = arrived;
}

/**
 * Each thumb joint's turn from the hand, reaching from rest toward the middle finger (or index tip) as they now
 * stand, offset palmward by a finger's thickness and the gap. Null with no reach, leaving it at rest.
 */
function thumbTurns(world: World, state: HandState): [Quat, Quat, Quat] | null {
    const reach = state.thumb!;
    const amount = state.current[REACH]!;
    if (amount <= 0) return null;
    const middleOf = (chain: Entity[]): Vec3 | null => {
        if (chain.length < 3) return null;
        const at = fromHand(world, chain).at;
        return scale(add(at[1]!, at[2]!), 0.5);
    };
    const tipOf = (chain: Entity[]): Vec3 | null => (chain.length ? fromHand(world, chain).at[chain.length - 1]! : null);
    // The middle finger's, not the index's: an index finger on a trigger would move the thumb with it.
    const fingers = middleOf(state.middle) ?? middleOf(state.index);
    const index = tipOf(state.index) ?? fingers;
    if (!fingers || !index) return null;
    const toIndex = state.current[TO_INDEX]!;
    const on = add(scale(fingers, 1 - toIndex), scale(index, toIndex));
    const thickness = state.reachUnit * 0.16;
    const contact = add(on, scale(state.palm, thickness + state.current[GAP]! * state.reachUnit));
    const inward = norm(add(scale(state.across, -0.8), scale(state.palm, 0.6)));
    const goalAt = (a: number): Vec3 => add(scale(reach.restTip, 1 - a), scale(contact, a));
    state.thumbTouching = false;
    if (!state.surfaces) return reachThumb(reach, goalAt(amount), inward);
    // Over a surface the thumb stops where a bone meets it; a goal past the handle would straighten it through.
    const w = state.world, surfaces = state.surfaces;
    const skin = state.reachUnit * THICKNESS * w.s;
    const bonesAt = (a: number): Vec3[] => {
        const points: Vec3[] = [];
        reachThumb(reach, goalAt(a), inward, points);
        return points.map((p) => add(w.p, q.rotate(w.r, scale(p, w.s))));
    };
    const open = bonesAt(0);
    const limit = [0, 1, 2].map((k) => Math.min(skin, boneDistance(surfaces, open[k]!, open[k + 1]!) - 1e-6));
    const { bends, touched } = closeFinger([0], [amount], (a, from) => {
        if (from > 0) return -1;
        const points = bonesAt(a[0]!);
        return [0, 1, 2].some((k) => boneDistance(surfaces, points[k]!, points[k + 1]!) <= limit[k]!) ? 0 : -1;
    });
    state.thumbTouching = touched;
    return reachThumb(reach, goalAt(bends[0]!), inward);
}

function letGo(world: World, state: HandState | null): void {
    if (!state) return;
    for (const finger of state.fingers) {
        for (const joint of finger.joints) {
            if (world.valid(joint.entity) && world.has(joint.entity, Transform)) {
                world.update(joint.entity, Transform, (t: TransformData) => { t.rotation = { w: joint.rest.w, x: joint.rest.x, y: joint.rest.y, z: joint.rest.z }; });
            }
        }
    }
}

/**
 * A pose a holder asks of a rig's hand each frame, over the rig's own GripPose. `key` tells poses apart. @internal
 */
export interface HeldHand {
    key: string; pose: GripPoseDef | null; weight: number;
    /** An object whose grip surfaces, on it and under it, the fingers close onto. */
    wrap?: Entity;
}
/** @internal */
export interface HeldHands { right?: HeldHand; left?: HeldHand; blendSeconds: number; rightHand: string; leftHand: string }

const asked = new WeakMap<App, Map<Entity, HeldHands>>();

/** Read by the next run of the grip-pose system, then forgotten. @internal */
export function askHeldHands(app: App, rig: Entity, hands: HeldHands): void {
    let map = asked.get(app);
    if (!map) { map = new Map(); asked.set(app, map); }
    map.set(rig, hands);
}

/** Restores every posed hand to rest and forgets it, for an editor leaving preview. @internal */
export function releaseGripPoses(app: App): void {
    const known = rigs.get(app);
    if (known) {
        for (const state of known.values()) { letGo(app.world, state.right); letGo(app.world, state.left); }
        known.clear();
    }
    asked.get(app)?.clear();
}

/** @experimental */
export interface GripHandStatus {
    /** Null where none could be found. */
    hand: Entity | null;
    /** Joints a pose moves. */
    joints: number;
    /** Fingers without bones; a pose does without them. */
    missing: string[];
    pose: string;
    weight: number;
    touching: string[];
}

/** A joint a pose bends; a positive bend turns it about `axis`, in its own frame. @experimental */
export interface GripJoint {
    finger: string;
    /** 0 the knuckle, 1 the middle joint, 2 the last. */
    joint: number;
    entity: Entity;
    axis: { x: number; y: number; z: number };
    /** To the next joint or the fingertip, in the joint's frame. */
    bone: { x: number; y: number; z: number };
}

/** For an editor's handles; null until the grip-pose system has seen the rig. @experimental */
export function gripHandJoints(app: App, rig: Entity): { right: GripJoint[]; left: GripJoint[] } | null {
    const state = rigs.get(app)?.get(rig);
    if (!state) return null;
    const of = (h: HandState | null): GripJoint[] => (h ? h.fingers.filter((f) => f.name !== 'thumb').flatMap((f) => f.joints.map((j, i) => ({
        finger: f.name, joint: i, entity: j.entity, axis: { ...j.curlAxis }, bone: { ...(f.joints[i + 1]?.at ?? f.tip) },
    }))) : []);
    return { right: of(state.right), left: of(state.left) };
}

const rigs = new WeakMap<App, Map<Entity, RigState>>();

/** Null until the grip-pose system has seen the rig. @experimental */
export function gripPoseStatus(app: App, rig: Entity): { right: GripHandStatus; left: GripHandStatus } | null {
    const state = rigs.get(app)?.get(rig);
    if (!state) return null;
    const of = (h: HandState | null): GripHandStatus => ({
        hand: h?.hand ?? null, joints: h ? h.fingers.reduce((n, finger) => n + finger.joints.length, 0) : 0, missing: h ? [...h.missing] : [...FINGERS], pose: h?.pose ?? '', weight: h?.weight ?? 0,
        touching: h ? [...(h.thumbTouching && h.surfaces ? ['thumb'] : []), ...h.touching] : [],
    });
    return { right: of(state.right), left: of(state.left) };
}

/** Runs after the animator, since a pose blends over what a clip does with the fingers. */
export function installGripPose(app: App): void {
    const known = new Map<Entity, RigState>();
    rigs.set(app, known);
    // By name, so this does not import the animator or the timeline.
    const hasClipOn = (world: World, rig: Entity): boolean => ['Animator', 'TimelinePlayer'].some((name) => { const def = getComponent(name); return !!def && world.has(rig, def); });
    // system-access: the hand's joints are found by walking the rig, so which entities it writes is known only then, and only their Transforms.
    app.addSystemToSchedule(Schedule.Update, defineSystem([Res(Time), GetWorld()], (time: TimeData, world: World) => {
        const wanted = asked.get(app) ?? new Map<Entity, HeldHands>();
        asked.set(app, wanted);
        const comps = new Set(world.getEntitiesWithComponents([GripPose]));
        for (const [rig, state] of known) {
            if (!world.valid(rig)) { known.delete(rig); continue; }
            if (comps.has(rig) || wanted.has(rig)) continue;
            // A removed component lets go at once; hands a holder stopped asking for fade out below.
            if (state.byComponent) { letGo(world, state.right); letGo(world, state.left); known.delete(rig); }
        }
        const rigsNow = new Set<Entity>([...comps, ...wanted.keys(), ...known.keys()]);
        // Closing onto a surface measures where the hand and the object are this frame, after the hold has moved both.
        const placed = new Map<Entity, PlacedSurface[]>();
        let composed = false;
        const surfacesOf = (object: Entity | undefined): PlacedSurface[] | null => {
            if (object === undefined || !world.valid(object)) return null;
            if (!composed) { world.ensureTransformsComposed(); composed = true; }
            let found = placed.get(object);
            if (!found) { found = surfacesUnder(world, object); placed.set(object, found); }
            return found;
        };
        for (const rig of rigsNow) {
            if (!world.valid(rig)) continue;
            const data = comps.has(rig) ? world.get(rig, GripPose) as GripPoseData : null;
            const ask = wanted.get(rig);
            const rightHandPath = data?.rightHand || ask?.rightHand || '', leftHandPath = data?.leftHand || ask?.leftHand || '';
            const handOf = (side: 'right' | 'left'): { key: string; def: GripPoseDef | null; weight: number; trigger: number; wrap?: Entity } => {
                const held = ask?.[side];
                if (held) return { key: held.key, def: held.pose, weight: held.weight, trigger: data ? (side === 'right' ? data.rightTrigger : data.leftTrigger) : 0, wrap: held.wrap };
                if (data) {
                    const name = side === 'right' ? data.rightPose : data.leftPose;
                    return { key: name, def: poses.get(name) ?? null, weight: side === 'right' ? data.rightWeight : data.leftWeight, trigger: side === 'right' ? data.rightTrigger : data.leftTrigger };
                }
                return { key: '', def: null, weight: 0, trigger: 0 };
            };
            const hands = { right: handOf('right'), left: handOf('left') };
            if (!hands.right.key && !hands.left.key && !known.has(rig)) continue;
            let state = known.get(rig);
            if (!state || state.rightHand !== rightHandPath || state.leftHand !== leftHandPath) {
                if (state) { letGo(world, state.right); letGo(world, state.left); }
                state = { right: null, left: null, rightHand: rightHandPath, leftHand: leftHandPath, tried: { right: false, left: false }, byComponent: !!data, blend: 0.15 };
                known.set(rig, state);
            }
            state.byComponent = !!data;
            // The holder's blend, else the component's, else the last one while fading out.
            const blend = ask ? ask.blendSeconds : data ? data.blendSeconds : state.blend;
            state.blend = blend;
            const moved = hasClipOn(world, rig);
            for (const side of ['right', 'left'] as const) {
                const poseName = hands[side].key;
                if (!state[side] && poseName && !state.tried[side]) {
                    state.tried[side] = true;
                    const path = side === 'right' ? rightHandPath : leftHandPath;
                    const hand = path ? resolveChildEntity(world, rig, path) : findHand(world, rig, side);
                    state[side] = hand === null ? null : buildHand(world, hand, side);
                    if (!state[side]) log.warn('animation', `a GripPose found no ${side} hand with fingers on "${nameOf(world, rig)}"${path ? ` at "${path}"` : ''}: name its joint in ${side}Hand`);
                    else if (state[side]!.missing.length) log.warn('animation', `the ${side} hand of "${nameOf(world, rig)}" has no bones for its ${state[side]!.missing.join(', ')}: a pose does without them`);
                }
                const hand = state[side];
                if (hand) holdHand(world, hand, poseName, hands[side].def, hands[side].weight, hands[side].trigger, blend, time.delta, moved, surfacesOf(hands[side].wrap));
            }
            if (!data && !ask && (!state.right || state.right.weight === 0) && (!state.left || state.left.weight === 0)) known.delete(rig);
        }
        wanted.clear();
    }, { name: 'GripPoseSystem' }), { runAfter: [SystemLabel.Animator], runIf: fxPreviewOrPlayMode });
}
