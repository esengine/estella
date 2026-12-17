// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    animatorIK.ts
 * @brief   Bending the posed skeleton to reach something the clips did not know about.
 *
 * Solves in the rig's own space from the pose this frame stated:
 * `Transform.worldPosition` is last frame's and would plant feet against a
 * character that has moved on. A two-bone chain is derived from its tip, so it
 * cannot be named inconsistently.
 */

import type { Entity } from '../types';
import type { World } from '../ecs/world';
import { Parent, Transform, type TransformData } from '../ecs/component';
import { resolveChildEntity } from '../ecs/childPath';
import type { JointResolver } from './animatorAvatar';
import { q } from '../math/quat';
import { leanQuat } from './quatMix';
import type { Pose } from './pose';
import type { MotionParams } from './motion';
import { v3 } from '../math/vec3';

export type AnimatorIKKind = 'two-bone' | 'look-at' | 'foot-plant' | 'stride-warp' | 'orientation-warp';

export interface AnimatorIK {
    kind: AnimatorIKKind;
    /** The joint the chain ends at, by childPath. */
    tip: string;
    target: string;
    /** 0 leaves the pose alone, 1 puts the tip on the target. */
    weight?: number;
    /** Float parameter scaling `weight`, to fade a constraint in. */
    parameter?: string;
    /** two-bone: a joint the middle one bends towards. Absent keeps its own bend. */
    pole?: string;
    /** look-at: the tip's axis that points at the target. */
    axis?: 'x' | 'y' | 'z';
    /** foot-plant: lowered (the hips) so the leg reaching the lowest foot still can. */
    pelvis?: string;
    /** foot-plant: lay the foot along the slope. Default true. */
    align?: boolean;
    /** foot-plant: ground search distance up and down, in rig units. Default the leg's length. */
    reach?: number;
    /** foot-plant: seconds to settle on a new height, so a kerb is not a jump. Default 0.06. */
    smooth?: number;
    /** foot-plant: physics layers that count as ground. Default all. */
    layers?: number;
    /**
     * orientation-warp: joints above the hips (the `tip`) that turn back by the
     * hips' turn, shared out in order, so the chest keeps facing forward.
     */
    spine?: string[];
    /** orientation-warp: degrees either way. Default 90. */
    maxAngle?: number;
    /**
     * stride-warp, orientation-warp: seconds the measured ratio and turn ease over.
     * The first warp that states it sets it for both. Default 0.1.
     */
    ease?: number;
    /** stride-warp: shortest stride as a share of the clip's. Default 0.5. */
    minStride?: number;
    /** stride-warp: longest stride as a share of the clip's. Default 1.6. */
    maxStride?: number;
}

export interface GroundHit {
    y: number;
    normal: Vec3;
}

/**
 * Ground below `origin` within `drop`. Injected, since a game may have no physics;
 * without one a foot-plant leaves the clip's feet alone.
 */
export type GroundProbe = (origin: Vec3, drop: number, layers: number) => GroundHit | null;

export interface GroundContext {
    probe: GroundProbe | null;
    dt: number;
    /** Where each foot had settled. */
    memory: Map<string, { lift: number; normal: Vec3 }>;
    /** Each joint a foot-plant moves, as it stood before the first one did. */
    rest?: Map<Entity, { position: Vec3; rotation: Quat }>;
    /** Ground speed over the motion's speed (1 = the clip's own) and world heading, measured by the animator. */
    stride?: { ratio: number; direction: Vec3; angle?: number };
}

interface Vec3 { x: number; y: number; z: number }
interface Quat { w: number; x: number; y: number; z: number }

/** In the rig's space. */
interface Placed {
    position: Vec3;
    rotation: Quat;
    parentRotation: Quat;
}

const AXIS: Record<'x' | 'y' | 'z', Vec3> = {
    x: { x: 1, y: 0, z: 0 }, y: { x: 0, y: 1, z: 0 }, z: { x: 0, y: 0, z: 1 },
};

const { add, sub, len, cross, dot, scale } = v3;

/** Seeded off `v`'s smallest component so the cross never collapses. */
function perpendicular(v: Vec3): Vec3 {
    const seed = Math.abs(v.x) < Math.abs(v.y) && Math.abs(v.x) < Math.abs(v.z)
        ? AXIS.x
        : (Math.abs(v.y) < Math.abs(v.z) ? AXIS.y : AXIS.z);
    return cross(v, seed);
}

function angleBetween(a: Vec3, b: Vec3): number {
    const d = len(a) * len(b);
    if (d < 1e-9) return 0;
    return Math.acos(Math.min(1, Math.max(-1, dot(a, b) / d)));
}

/** This frame's local transform: the pose's, else the world's where no motion touched it. */
function localOf(world: World, pose: Pose, entity: Entity): TransformData | null {
    const track = pose.findTrack(entity, Transform);
    if (track?.def === Transform) return track.data as unknown as TransformData;
    return world.has(entity, Transform) ? world.get(entity, Transform) as TransformData : null;
}

/** `rigRoot` excluded; null when the joint is not under the rig. */
function chainTo(world: World, rigRoot: Entity, joint: Entity): Entity[] | null {
    const up: Entity[] = [];
    let at = joint;
    for (let guard = 0; guard < 64; guard++) {
        if (at === rigRoot) return up.reverse();
        up.push(at);
        const parent = parentOf(world, at);
        if (parent === null) return null;
        at = parent;
    }
    return null;
}

function parentOf(world: World, entity: Entity): Entity | null {
    const data = world.tryGet(entity, Parent) as { entity?: number } | null;
    return data && typeof data.entity === 'number' ? data.entity as Entity : null;
}

/** Composes the pose down the chain, ignoring per-joint scale. */
function place(world: World, pose: Pose, rigRoot: Entity, joint: Entity): Placed | null {
    const chain = chainTo(world, rigRoot, joint);
    if (!chain) return null;
    let position: Vec3 = { x: 0, y: 0, z: 0 };
    let rotation: Quat = { w: 1, x: 0, y: 0, z: 0 };
    let parentRotation: Quat = rotation;
    for (const link of chain) {
        const local = localOf(world, pose, link);
        if (!local) return null;
        parentRotation = rotation;
        position = add(position, q.rotate(rotation, local.position));
        rotation = q.normalize(q.mul(rotation, local.rotation));
    }
    return { position, rotation, parentRotation };
}

function weightOf(ik: AnimatorIK, params: MotionParams): number {
    const authored = ik.weight ?? 1;
    const scale = ik.parameter ? Number(params[ik.parameter] ?? 0) : 1;
    return Math.min(1, Math.max(0, authored * scale));
}

/**
 * Lean the local rotation `weight` of the way to the solved one: a share of the
 * answer, not of a per-joint correction, which would compound down the chain.
 */
function leanJoint(
    world: World, pose: Pose, joint: Entity,
    parentRotation: Quat, wanted: Quat, weight: number,
): Quat {
    const local = q.normalize(q.mul(q.conjugate(parentRotation), wanted));
    const current = localOf(world, pose, joint)?.rotation ?? { w: 1, x: 0, y: 0, z: 0 };
    const blended = { w: current.w, x: current.x, y: current.y, z: current.z };
    if (weight >= 1) { blended.w = local.w; blended.x = local.x; blended.y = local.y; blended.z = local.z; }
    else leanQuat(blended, local, weight);

    const track = pose.track(world, joint, Transform);
    if (track) {
        track.data.rotation = { w: blended.w, x: blended.x, y: blended.y, z: blended.z };
        track.touched.add('rotation');
    }
    return q.normalize(q.mul(parentRotation, blended));
}

function orthogonal(v: Vec3, axis: Vec3): Vec3 {
    const k = dot(v, axis);
    return { x: v.x - axis.x * k, y: v.y - axis.y * k, z: v.z - axis.z * k };
}

const normalized = (v: Vec3): Vec3 => {
    const l = len(v);
    return l < 1e-9 ? { x: 0, y: 0, z: 0 } : { x: v.x / l, y: v.y / l, z: v.z / l };
};


/**
 * Constructed, not iterated: the law of cosines places the elbow on a circle
 * about the root-to-target line and the pole picks the point. Nudging by angle
 * differences cannot reach the circle's far side.
 */
function solveTwoBone(
    world: World, pose: Pose, rigRoot: Entity, ik: AnimatorIK, weight: number,
    resolveJoint: JointResolver,
): boolean {
    const tip = resolveJoint(rigRoot, ik.tip);
    const target = resolveJoint(rigRoot, ik.target);
    if (tip === null || target === null) return false;
    const pTarget = place(world, pose, rigRoot, target);
    if (!pTarget) return false;
    return bendChain(world, pose, rigRoot, tip, pTarget.position, ik, weight, resolveJoint) !== null;
}

/** Bends the two joints above `tip` to put it at `goal`; answers the parent's final rotation, or null without a chain. */
function bendChain(
    world: World, pose: Pose, rigRoot: Entity, tip: Entity, goal: Vec3, ik: AnimatorIK, weight: number,
    resolveJoint: JointResolver,
): Quat | null {
    const mid = parentOf(world, tip);
    const root = mid === null ? null : parentOf(world, mid);
    if (mid === null || root === null) return null;

    const pTip = place(world, pose, rigRoot, tip);
    const pMid = place(world, pose, rigRoot, mid);
    const pRoot = place(world, pose, rigRoot, root);
    if (!pTip || !pMid || !pRoot) return null;

    const upper = sub(pMid.position, pRoot.position);
    const lower = sub(pTip.position, pMid.position);
    const reach = sub(goal, pRoot.position);
    const a = len(upper);
    const b = len(lower);
    if (a < 1e-6 || b < 1e-6 || len(reach) < 1e-6) return null;
    const c = Math.min(Math.max(len(reach), Math.abs(a - b) + 1e-5), a + b - 1e-5);
    const along = normalized(reach);

    // The pole, else the current bend, else any direction for a straight limb.
    const pole = ik.pole ? resolveJoint(rigRoot, ik.pole) : null;
    const poleAt = pole === null ? null : place(world, pose, rigRoot, pole);
    const bendTowards = pickBend(along, [
        poleAt ? orthogonal(sub(poleAt.position, pRoot.position), along) : null,
        orthogonal(upper, along),
    ]);

    const cosRoot = Math.min(1, Math.max(-1, (a * a + c * c - b * b) / (2 * a * c)));
    const newMid = add(pRoot.position,
                       add(scale(along, a * cosRoot),
                           scale(bendTowards, a * Math.sqrt(Math.max(0, 1 - cosRoot * cosRoot)))));
    const newTip = add(pRoot.position, scale(along, c));

    const rootWanted = q.normalize(q.mul(
        q.rotationTo(upper, sub(newMid, pRoot.position)), pRoot.rotation));
    // The lower bone as the root's new turn carries it, before the elbow turns.
    const carried = q.normalize(q.mul(rootWanted, q.conjugate(pRoot.rotation)));
    const midWanted = q.normalize(q.mul(
        q.rotationTo(q.rotate(carried, lower), sub(newTip, newMid)),
        q.mul(carried, pMid.rotation)));

    const rootActual = leanJoint(world, pose, root, pRoot.parentRotation, rootWanted, weight);
    return leanJoint(world, pose, mid, rootActual, midWanted, weight);
}

function pickBend(along: Vec3, candidates: (Vec3 | null)[]): Vec3 {
    for (const c of candidates) {
        if (c && len(c) > 1e-6) return normalized(c);
    }
    return normalized(perpendicular(along));
}

function solveLookAt(
    world: World, pose: Pose, rigRoot: Entity, ik: AnimatorIK, weight: number,
    resolveJoint: JointResolver,
): boolean {
    const tip = resolveJoint(rigRoot, ik.tip);
    const target = resolveJoint(rigRoot, ik.target);
    if (tip === null || target === null) return false;
    const pTip = place(world, pose, rigRoot, tip);
    const pTarget = place(world, pose, rigRoot, target);
    if (!pTip || !pTarget) return false;

    const facing = q.rotate(pTip.rotation, AXIS[ik.axis ?? 'z']);
    const toward = sub(pTarget.position, pTip.position);
    if (len(toward) < 1e-6) return false;
    const wanted = q.normalize(q.mul(q.rotationTo(facing, toward), pTip.rotation));
    leanJoint(world, pose, tip, pTip.parentRotation, wanted, weight);
    return true;
}

/** Steeper ground is a wall, or a ray that hit the wrong thing. */
const MAX_FOOT_TILT = Math.PI / 4;
const UP: Vec3 = { x: 0, y: 1, z: 0 };

/** A root with no parent is read from this frame's values, not last frame's world record. */
function rigFrame(world: World, rigRoot: Entity): { p: Vec3; r: Quat; s: Vec3 } {
    const t = world.get(rigRoot, Transform) as TransformData;
    return parentOf(world, rigRoot) === null
        ? { p: t.position, r: t.rotation, s: t.scale }
        : { p: t.worldPosition, r: t.worldRotation, s: t.worldScale };
}

/**
 * Moves the rig's floor under each foot to the real ground, keeping the clip's
 * height above it so a lifted foot stays lifted. All feet are measured first,
 * since the pelvis drops for the lowest before any leg is solved.
 */
function plantFeet(
    world: World, pose: Pose, rigRoot: Entity, feet: readonly { ik: AnimatorIK; weight: number }[],
    resolveJoint: JointResolver, ground: GroundContext,
): void {
    const frame = rigFrame(world, rigRoot);
    const inverse = q.conjugate(frame.r);
    const toWorld = (v: Vec3): Vec3 => add(frame.p, q.rotate(frame.r, { x: v.x * frame.s.x, y: v.y * frame.s.y, z: v.z * frame.s.z }));
    const toRig = (v: Vec3): Vec3 => {
        const l = q.rotate(inverse, sub(v, frame.p));
        return { x: l.x / frame.s.x, y: l.y / frame.s.y, z: l.z / frame.s.z };
    };
    // A joint no clip keys still holds last frame's solve; measuring that as the clip's
    // foot would undo the lift every other frame, so restore the rest pose first.
    const rest = ground.rest ??= new Map();
    const unbend = (joint: Entity | null): void => {
        if (joint === null) return;
        const local = localOf(world, pose, joint);
        if (!local) return;
        if (!rest.has(joint)) rest.set(joint, { position: { ...local.position }, rotation: { ...local.rotation } });
        const was = rest.get(joint)!;
        const track = pose.track(world, joint, Transform);
        if (!track) return;
        if (!track.touched.has('rotation')) { track.data.rotation = { ...was.rotation }; track.touched.add('rotation'); }
        if (!track.touched.has('position')) { track.data.position = { ...was.position }; track.touched.add('position'); }
    };
    for (const { ik } of feet) {
        const tip = resolveJoint(rigRoot, ik.tip);
        if (tip === null) continue;
        const mid = parentOf(world, tip);
        unbend(tip);
        unbend(mid);
        unbend(mid === null ? null : parentOf(world, mid));
        if (ik.pelvis) unbend(resolveJoint(rigRoot, ik.pelvis));
    }

    const planted: { ik: AnimatorIK; weight: number; tip: Entity; at: Vec3; rotation: Quat; lift: number; normal: Vec3 }[] = [];
    for (const { ik, weight } of feet) {
        const tip = resolveJoint(rigRoot, ik.tip);
        if (tip === null) continue;
        const pTip = place(world, pose, rigRoot, tip);
        const mid = parentOf(world, tip);
        const root = mid === null ? null : parentOf(world, mid);
        const pMid = mid === null ? null : place(world, pose, rigRoot, mid);
        const pRoot = root === null ? null : place(world, pose, rigRoot, root);
        if (!pTip || !pMid || !pRoot) continue;

        const reach = ik.reach ?? len(sub(pMid.position, pRoot.position)) + len(sub(pTip.position, pMid.position));
        const foot = toWorld(pTip.position);
        const span = reach * Math.abs(frame.s.y);
        const hit = ground.probe!({ x: foot.x, y: foot.y + span, z: foot.z }, span * 2, ik.layers ?? 0);

        let wantedLift = 0;
        let wantedNormal = UP;
        if (hit) {
            const landed = toRig({ x: foot.x, y: hit.y + pTip.position.y * frame.s.y, z: foot.z });
            wantedLift = landed.y - pTip.position.y;
            wantedNormal = q.rotate(inverse, hit.normal);
        }
        const key = `${rigRoot}/${ik.tip}`;
        const held = ground.memory.get(key);
        const tau = ik.smooth ?? 0.06;
        const k = !held || tau <= 0 ? 1 : 1 - Math.exp(-ground.dt / tau);
        const lift = held ? held.lift + (wantedLift - held.lift) * k : wantedLift;
        const normal = normalized(held ? add(held.normal, scale(sub(wantedNormal, held.normal), k)) : wantedNormal);
        ground.memory.set(key, { lift, normal });
        planted.push({ ik, weight, tip, at: pTip.position, rotation: pTip.rotation, lift, normal });
    }

    // A pelvis only drops; on rising ground the knees take it.
    const drops = new Map<string, number>();
    for (const f of planted) {
        if (!f.ik.pelvis) continue;
        drops.set(f.ik.pelvis, Math.min(drops.get(f.ik.pelvis) ?? 0, f.lift * f.weight));
    }
    for (const [path, drop] of drops) {
        if (drop >= 0) continue;
        const pelvis = resolveJoint(rigRoot, path);
        const placed = pelvis === null ? null : place(world, pose, rigRoot, pelvis);
        const track = pelvis === null ? null : pose.track(world, pelvis, Transform);
        if (!placed || !track) continue;
        track.data.position = add(track.data.position as Vec3, q.rotate(q.conjugate(placed.parentRotation), { x: 0, y: drop, z: 0 }));
        track.touched.add('position');
    }

    for (const f of planted) {
        // From the clip's foot, not where the dropped pelvis carried it.
        const goal = { x: f.at.x, y: f.at.y + f.lift, z: f.at.z };
        const carrier = bendChain(world, pose, rigRoot, f.tip, goal, f.ik, f.weight, resolveJoint);
        if (!carrier || f.ik.align === false) continue;
        const tilt = angleBetween(UP, f.normal);
        const limited = tilt > MAX_FOOT_TILT ? normalized(add(scale(UP, Math.sin(tilt - MAX_FOOT_TILT)), scale(f.normal, Math.sin(MAX_FOOT_TILT)))) : f.normal;
        leanJoint(world, pose, f.tip, carrier, q.normalize(q.mul(q.rotationTo(UP, limited), f.rotation)), f.weight);
    }
}

const yawTurn = (angle: number): Quat => ({ w: Math.cos(angle / 2), x: 0, y: Math.sin(angle / 2), z: 0 });

/**
 * Fits strides to the character's real speed so the feet do not slide: each foot
 * is drawn in or let out from the hip along the heading by the speed ratio. It
 * keeps its height and facing, so a foot-plant still applies after.
 */
function warpStrides(
    world: World, pose: Pose, rigRoot: Entity, feet: readonly { ik: AnimatorIK; weight: number }[],
    resolveJoint: JointResolver, stride: { ratio: number; direction: Vec3 },
): void {
    const frame = rigFrame(world, rigRoot);
    const way = q.rotate(q.conjugate(frame.r), stride.direction);
    const flat = Math.hypot(way.x, way.z);
    if (flat < 1e-6) return;
    const along = { x: way.x / flat, y: 0, z: way.z / flat };
    for (const { ik, weight } of feet) {
        const ratio = Math.min(ik.maxStride ?? 1.6, Math.max(ik.minStride ?? 0.5, stride.ratio));
        if (Math.abs(ratio - 1) < 1e-3) continue;
        const tip = resolveJoint(rigRoot, ik.tip);
        if (tip === null) continue;
        const mid = parentOf(world, tip);
        const hip = mid === null ? null : parentOf(world, mid);
        const pTip = place(world, pose, rigRoot, tip);
        const pHip = hip === null ? null : place(world, pose, rigRoot, hip);
        if (!pTip || !pHip) continue;
        // The foot's lead over the hip along the heading is what scales.
        const ahead = (pTip.position.x - pHip.position.x) * along.x + (pTip.position.z - pHip.position.z) * along.z;
        const goal = add(pTip.position, scale(along, ahead * (ratio - 1)));
        const carrier = bendChain(world, pose, rigRoot, tip, goal, ik, weight, resolveJoint);
        if (carrier) leanJoint(world, pose, tip, carrier, pTip.rotation, weight);
    }
}

/**
 * Turns the hips about up toward the real heading so the legs do not slide
 * sideways, and turns the spine back by as much, joint by joint, so the chest
 * keeps facing where the character faces.
 */
function warpOrientation(
    world: World, pose: Pose, rigRoot: Entity, warps: readonly { ik: AnimatorIK; weight: number }[],
    resolveJoint: JointResolver, angle: number,
): void {
    for (const { ik, weight } of warps) {
        const limit = (ik.maxAngle ?? 90) * Math.PI / 180;
        const turn = Math.max(-limit, Math.min(limit, angle)) * weight;
        if (Math.abs(turn) < 1e-4) continue;
        const hips = resolveJoint(rigRoot, ik.tip);
        if (hips === null) continue;
        const pHips = place(world, pose, rigRoot, hips);
        if (!pHips) continue;
        leanJoint(world, pose, hips, pHips.parentRotation, q.normalize(q.mul(yawTurn(turn), pHips.rotation)), 1);
        const spine = (ik.spine ?? []).map((path) => resolveJoint(rigRoot, path)).filter((e): e is Entity => e !== null);
        if (spine.length === 0) continue;
        const back = yawTurn(-turn / spine.length);
        for (const joint of spine) {
            const placed = place(world, pose, rigRoot, joint);
            if (!placed) continue;
            leanJoint(world, pose, joint, placed.parentRotation, q.normalize(q.mul(back, placed.rotation)), 1);
        }
    }
}

/**
 * Orientation warps, stride warps and foot-plants run first, as groups, since
 * they move the body the rest are measured from; the others then run in
 * declared order.
 */
export function solveAnimatorIK(
    world: World, rigRoot: Entity, pose: Pose,
    constraints: readonly AnimatorIK[], params: MotionParams,
    resolveJoint: JointResolver = (root, path) => resolveChildEntity(world, root, path),
    ground?: GroundContext,
): void {
    if (ground?.stride?.angle) {
        const warps = constraints.filter((ik) => ik.kind === 'orientation-warp')
            .map((ik) => ({ ik, weight: weightOf(ik, params) })).filter((f) => f.weight > 0);
        if (warps.length) warpOrientation(world, pose, rigRoot, warps, resolveJoint, ground.stride.angle);
    }
    if (ground?.stride) {
        const feet = constraints.filter((ik) => ik.kind === 'stride-warp')
            .map((ik) => ({ ik, weight: weightOf(ik, params) })).filter((f) => f.weight > 0);
        if (feet.length) warpStrides(world, pose, rigRoot, feet, resolveJoint, ground.stride);
    }
    if (ground?.probe) {
        const feet = constraints.filter((ik) => ik.kind === 'foot-plant')
            .map((ik) => ({ ik, weight: weightOf(ik, params) })).filter((f) => f.weight > 0);
        if (feet.length) plantFeet(world, pose, rigRoot, feet, resolveJoint, ground);
    }
    for (const ik of constraints) {
        if (ik.kind === 'foot-plant' || ik.kind === 'stride-warp' || ik.kind === 'orientation-warp') continue;
        const weight = weightOf(ik, params);
        if (weight <= 0) continue;
        if (ik.kind === 'look-at') solveLookAt(world, pose, rigRoot, ik, weight, resolveJoint);
        else solveTwoBone(world, pose, rigRoot, ik, weight, resolveJoint);
    }
}
