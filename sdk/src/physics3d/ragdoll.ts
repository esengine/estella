// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ragdoll.ts
 * @brief   A skinned character that goes limp: its bones become bodies joined by swing/twist limits, and give the pose back to the animation after.
 *
 * The ragdoll is read off the joints the character's `MeshSkin` names. Each long enough bone gets a box (a capsule is aligned to its body's y,
 * a bone is not) and a joint to the nearest bone above that has one, made at that frame's pose so nothing snaps. This is a passive ragdoll.
 */
import type { App } from '../app/app';
import type { Entity, Quat, Vec3 } from '../types';
import type { World } from '../ecs/world';
import { defineSystem, Schedule } from '../ecs/system';
import { Res, Time, type TimeData } from '../ecs/resource';
import { playModeOnly } from '../ecs/env';
import { defineComponent, getComponent, Name, Parent, Children, Transform, type ComponentDef, type ParentData, type ChildrenData, type TransformData } from '../ecs/component';
import type { MeshSkinData } from '../ecs/component.generated';
import { q } from '../math/quat';
import { log } from '../util/logger';
import { v3 } from '../math/vec3';
import { RigidBody3D, BoxCollider3D } from './Physics3DComponents';
import { SwingTwistJoint3D, SixDOFJoint3D, JointMotion3D, type SwingTwistJoint3DData, type SixDOFJoint3DData } from './AdvancedJoint3D';

/** How a ragdoll's joints are limited. */
export const RagdollProfile = {
    /** Every joint gets `swing` and `twist`. */
    Uniform: 0,
    /** Each joint gets its body part's share of them, read from the bone's name. An unrecognised bone gets all of it. */
    Humanoid: 1,
} as const;

/** Which of its own axes a character looks along. */
export const RagdollFacing = { PlusZ: 0, MinusZ: 1, PlusX: 2, MinusX: 3 } as const;

/** The fields of the `Ragdoll` component. @experimental */
export interface RagdollData {
    active: boolean;
    /** The entity holding the `MeshSkin`. 0 looks on this entity and then below it. */
    skin: number;
    /** {@link RagdollProfile} */
    profile: number;
    /** Degrees either way. With the humanoid profile, the most a loose joint (shoulder, hip) gets. */
    swing: number;
    /** Degrees either way. With the humanoid profile, the most a loose joint gets. */
    twist: number;
    /** One-way knee/elbow bend in degrees; 0 leaves them ordinary swing joints. Humanoid profile only. */
    bend: number;
    /** {@link RagdollFacing}: tells a bent knee from a hyperextended one. */
    facing: number;
    /** Fraction of the limb's length. */
    thickness: number;
    /** World units. A shorter bone gets no body; its parent carries it. */
    minBoneLength: number;
    friction: number;
    /** Seconds to blend back to the animation once `active` turns off. 0 pops. */
    recoverTime: number;
}

/**
 * A skinned character that can go limp.
 *
 * @experimental
 */
export const Ragdoll: ComponentDef<RagdollData> = defineComponent<RagdollData>('Ragdoll', {
    active: false, skin: 0, profile: RagdollProfile.Humanoid, swing: 100, twist: 60, bend: 130, facing: RagdollFacing.PlusZ, thickness: 0.25, minBoneLength: 0.05, friction: 0.5, recoverTime: 0.4,
}, {
    entityFields: ['skin'],
    fields: {
        active: { category: 'Ragdoll', tooltip: 'Whether the character is limp. Turn it on when it is knocked down, off to stand it up.' },
        skin: { category: 'Ragdoll', tooltip: 'The entity that holds the skinned mesh, whose joints are the skeleton. Empty looks on this entity and then below it.' },
        profile: { enum: [{ label: 'Uniform', value: RagdollProfile.Uniform }, { label: 'Humanoid', value: RagdollProfile.Humanoid }], category: 'Limits', tooltip: 'Uniform gives every joint the same limits. Humanoid gives each the share of them its part of a body has, read from the bone\'s name: a spine stiff, a shoulder loose, a shin almost a hinge.' },
        swing: { min: 0, max: 175, category: 'Limits', tooltip: 'How far a limb may swing from its bone\'s line, in degrees. With the humanoid profile, the most a loose joint (a shoulder, a hip) is given.' },
        twist: { min: 0, max: 175, category: 'Limits', tooltip: 'How far a limb may twist about its own line, in degrees. With the humanoid profile, the most a loose joint is given.' },
        thickness: { min: 0.01, max: 2, category: 'Bodies', tooltip: 'A limb\'s thickness as a fraction of its length.' },
        minBoneLength: { min: 0, category: 'Bodies', tooltip: 'A bone shorter than this gets no body of its own (a finger, a toe): its parent carries it.' },
        bend: { min: 0, max: 175, category: 'Limits', tooltip: 'How far a knee or an elbow may bend, in degrees, and only one way: a shin folds back, a forearm folds forward. 0 leaves them swinging like any other joint. Humanoid profile only.' },
        facing: { enum: [{ label: '+Z', value: RagdollFacing.PlusZ }, { label: '-Z', value: RagdollFacing.MinusZ }, { label: '+X', value: RagdollFacing.PlusX }, { label: '-X', value: RagdollFacing.MinusX }], category: 'Limits', tooltip: 'Which of its own axes the character looks along. It is what tells a knee from a hyperextended one.' },
        friction: { min: 0, category: 'Bodies' },
        recoverTime: { min: 0, category: 'Recovery', tooltip: 'Seconds to blend from the limp pose back to the animation once the ragdoll is turned off.' },
    },
});

/** The fields of the `RagdollJoint` component. @experimental */
export interface RagdollJointData {
    /** Off: the bone above carries this one. */
    body: boolean;
    /** The limits below replace the profile's. */
    custom: boolean;
    /** Degrees either way. */
    swing: number;
    /** Degrees either way. */
    twist: number;
    /** One-way bend in degrees; 0 is an ordinary swing and twist joint. */
    bend: number;
    /** Bend direction: 0 as the bone's name says, 1 toward the facing, -1 away from it. */
    fold: number;
}

/**
 * Per-bone ragdoll override, placed on the bone's entity.
 *
 * @experimental
 */
export const RagdollJoint: ComponentDef<RagdollJointData> = defineComponent<RagdollJointData>('RagdollJoint', {
    body: true, custom: false, swing: 70, twist: 40, bend: 0, fold: 0,
}, {
    fields: {
        body: { category: 'Ragdoll', tooltip: 'Whether this bone gets a body of its own. Off, the bone above carries it.' },
        custom: { category: 'Limits', tooltip: 'Use the limits below instead of the ones the ragdoll\'s profile gives this joint.' },
        swing: { min: 0, max: 175, category: 'Limits', tooltip: 'How far the limb may swing from its bone\'s line, in degrees, either way.', shownWhen: { field: 'custom', values: [1] } },
        twist: { min: 0, max: 175, category: 'Limits', tooltip: 'How far the limb may twist about its own line, in degrees, either way.', shownWhen: { field: 'custom', values: [1] } },
        bend: { min: 0, max: 175, category: 'Limits', tooltip: 'How far it may bend, in degrees, one way only (a knee, an elbow). 0 is an ordinary swing and twist joint.', shownWhen: { field: 'custom', values: [1] } },
        fold: { enum: [{ label: 'As its name says', value: 0 }, { label: 'Toward the facing', value: 1 }, { label: 'Away from the facing', value: -1 }], category: 'Limits', tooltip: 'Which way a bend goes where the bone\'s name does not say.', shownWhen: { field: 'custom', values: [1] } },
    },
});

/** A bone in world space, with the nearest bone above it. */
export interface RagdollBone {
    id: number;
    /** The humanoid profile classifies the bone by name. */
    name?: string;
    /** From a {@link RagdollJoint}; limits in degrees. */
    override?: { body?: boolean; swing?: number; twist?: number; bend?: number; fold?: number };
    parent: number | null;
    position: Vec3;
    rotation: Quat;
}

/** A box in its bone's frame, and the joint to the limb above. */
export interface RagdollLimb {
    entity: number;
    /** Null for the topmost limb. */
    connected: number | null;
    halfExtents: Vec3;
    center: Vec3;
    /** The twist axis and a perpendicular reference, in the bone's own frame. */
    axis: Vec3;
    normalAxis: Vec3;
    /** Share (0 to 1) of the component's swing and twist. */
    swing: number;
    twist: number;
    /** Author limits in degrees; they replace the share. */
    swingDeg?: number;
    twistDeg?: number;
    /**
     * A one-way hinge (knee, elbow) in the bone's own frame. `lower` <= 0 <= `upper` are radians measured from
     * the pose at the moment the joint is made.
     */
    hinge?: { axis: Vec3; normalAxis: Vec3; lower: number; upper: number };
}

export type BoneClass = 'spine' | 'neck' | 'head' | 'shoulder' | 'upperArm' | 'forearm' | 'hand' | 'thigh' | 'shin' | 'foot' | 'toe' | 'other';

/** Each body part's share of the swing and twist. */
export const BONE_LIMITS: Readonly<Record<BoneClass, { swing: number; twist: number }>> = {
    spine: { swing: 0.3, twist: 0.35 },
    neck: { swing: 0.45, twist: 0.6 },
    head: { swing: 0.4, twist: 0.6 },
    shoulder: { swing: 0.25, twist: 0.15 },
    upperArm: { swing: 1, twist: 0.8 },
    forearm: { swing: 0.8, twist: 0.1 },
    hand: { swing: 0.45, twist: 0.25 },
    thigh: { swing: 0.75, twist: 0.4 },
    shin: { swing: 0.9, twist: 0.08 },
    foot: { swing: 0.35, twist: 0.2 },
    toe: { swing: 0.25, twist: 0.08 },
    other: { swing: 1, twist: 1 },
};

/**
 * Classifies a bone by name (Rigify's `DEF-upper_arm.L`, Mixamo's `LeftArm`, `forearm_r`). Checks run from most to least specific,
 * because a forearm is also an arm.
 *
 * @experimental
 */
export function classifyBone(name: string | undefined): BoneClass {
    const n = (name ?? '').toLowerCase().replace(/[^a-z]/g, '');
    if (!n) return 'other';
    if (/toe/.test(n)) return 'toe';
    if (/foot|ankle/.test(n)) return 'foot';
    if (/shin|calf|lowerleg|knee/.test(n)) return 'shin';
    if (/thigh|upperleg|upleg/.test(n)) return 'thigh';
    if (/hand|wrist|palm/.test(n)) return 'hand';
    if (/forearm|lowerarm|elbow/.test(n)) return 'forearm';
    if (/upperarm|uparm/.test(n)) return 'upperArm';
    if (/shoulder|clavicle|collar/.test(n)) return 'shoulder';
    if (/neck/.test(n)) return 'neck';
    if (/head/.test(n)) return 'head';
    if (/spine|chest|torso|abdomen|belly/.test(n)) return 'spine';
    // A bare "arm" or "leg": Mixamo's LeftArm is the upper arm, its LeftLeg the thigh.
    if (/arm/.test(n)) return 'upperArm';
    if (/leg/.test(n)) return 'thigh';
    return 'other';
}

const EPS = 1e-9;

function perpendicular(a: Vec3): Vec3 {
    const ref = Math.abs(a.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    return v3.normalize(v3.cross(a, ref));
}

/**
 * Pure: bones in, limbs out, parents before children. A bone points at its longest child; a leaf takes its parent's line
 * at half its length. A bone shorter than `minBoneLength` gets no limb, and its children hang from the limb above.
 *
 * @experimental
 */
export function planRagdoll(bones: readonly RagdollBone[], options: { thickness: number; minBoneLength: number; profile?: number; bend?: number; forward?: Vec3 }): RagdollLimb[] {
    const byId = new Map(bones.map((b) => [b.id, b]));
    const children = new Map<number, RagdollBone[]>();
    for (const b of bones) {
        if (b.parent === null || !byId.has(b.parent)) continue;
        let list = children.get(b.parent);
        if (!list) children.set(b.parent, list = []);
        list.push(b);
    }
    const limbs: RagdollLimb[] = [];
    const limbOf = new Map<number, RagdollLimb>();
    const lengthTo = (a: Vec3, b: Vec3): number => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

    const roots = bones.filter((b) => b.parent === null || !byId.has(b.parent));
    const order: RagdollBone[] = [];
    const visit = (b: RagdollBone): void => { order.push(b); for (const c of children.get(b.id) ?? []) visit(c); };
    for (const r of roots) visit(r);

    for (const bone of order) {
        if (bone.override?.body === false) continue;
        let target: Vec3 | null = null, length = 0;
        for (const c of children.get(bone.id) ?? []) {
            const d = lengthTo(bone.position, c.position);
            if (d > length) { length = d; target = v3.sub(c.position, bone.position); }
        }
        if (!target) {
            const above = bone.parent === null ? undefined : byId.get(bone.parent);
            if (!above) continue;
            const run = v3.sub(bone.position, above.position);
            length = Math.hypot(run.x, run.y, run.z) / 2;
            target = v3.scale(v3.normalize(run), length);
        }
        if (length < Math.max(options.minBoneLength, EPS)) continue;

        // In the bone's frame, but world units: the collider is not scaled by the entity.
        const local = q.rotate(q.conjugate(bone.rotation), target);
        const axisIndex = Math.abs(local.x) >= Math.abs(local.y) && Math.abs(local.x) >= Math.abs(local.z) ? 0 : Math.abs(local.y) >= Math.abs(local.z) ? 1 : 2;
        const thickness = Math.max(length * options.thickness, 1e-4);
        const half = [thickness, thickness, thickness];
        half[axisIndex] = length / 2;
        const axis = v3.normalize(local);

        let above = bone.parent === null ? undefined : byId.get(bone.parent);
        while (above && !limbOf.has(above.id)) above = above.parent === null ? undefined : byId.get(above.parent);

        const limb: RagdollLimb = {
            entity: bone.id,
            connected: above ? above.id : null,
            halfExtents: { x: half[0]!, y: half[1]!, z: half[2]! },
            center: { x: local.x / 2, y: local.y / 2, z: local.z / 2 },
            axis,
            normalAxis: perpendicular(axis),
            ...(options.profile === RagdollProfile.Uniform ? { swing: 1, twist: 1 } : BONE_LIMITS[classifyBone(bone.name)]),
        };
        // A knee folds back and an elbow forward; the hinge lies across the parent's line and the facing, and its
        // limits are measured from the current pose.
        const kind = classifyBone(bone.name);
        const ov = bone.override;
        if (ov?.swing !== undefined) limb.swingDeg = ov.swing;
        if (ov?.twist !== undefined) limb.twistDeg = ov.twist;
        const bend = ov?.bend ?? (options.profile !== RagdollProfile.Uniform ? options.bend : 0) ?? 0;
        const side = ov?.fold ? (ov.fold > 0 ? 1 : -1) : kind === 'shin' ? -1 : kind === 'forearm' ? 1 : 0;
        if (bend > 0 && side !== 0 && options.forward && above) {
            const hinge = hingeFor(bone, above, target, side as 1 | -1, options.forward, (bend * Math.PI) / 180);
            if (hinge) limb.hinge = hinge;
        }
        limbs.push(limb);
        limbOf.set(bone.id, limb);
    }
    return limbs;
}

interface Pose { position: Vec3; rotation: Quat }

/**
 * Null where the facing runs along the bone, so no side bends. `bendSide` is 1 for folding toward the facing, -1 away.
 */
function hingeFor(bone: RagdollBone, above: RagdollBone, target: Vec3, bendSide: 1 | -1, forward: Vec3, bend: number): RagdollLimb['hinge'] | null {
    const run = v3.sub(bone.position, above.position);
    if (Math.hypot(run.x, run.y, run.z) < 1e-9) return null;
    const a0 = v3.normalize(run);
    const f = v3.scale(forward, bendSide);
    const side = v3.sub(f, v3.scale(a0, v3.dot(f, a0)));
    if (Math.hypot(side.x, side.y, side.z) < 0.3) return null;
    const d = v3.normalize(side);
    const h = v3.normalize(v3.cross(a0, d));
    const b = v3.normalize(target);
    // Current bend toward the bending side; negative past straight.
    const now = Math.atan2(v3.dot(v3.cross(a0, b), h), v3.dot(a0, b));
    const toLocal = (v: Vec3): Vec3 => q.rotate(q.conjugate(bone.rotation), v);
    const axis = toLocal(h);
    return { axis, normalAxis: perpendicular(axis), lower: Math.min(-now, -0.02), upper: Math.max(bend - now, 0.02) };
}

interface Limp {
    limbs: Entity[];
    /** Body poses from the last fixed step, written back over the animation. */
    posed: Map<Entity, Pose>;
}

interface Recovery {
    elapsed: number;
    duration: number;
    from: Map<Entity, Pose>;
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

function nlerp(a: Quat, b: Quat, t: number): Quat {
    const dot = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
    const s = dot < 0 ? -1 : 1;
    return q.normalize({ w: a.w + (s * b.w - a.w) * t, x: a.x + (s * b.x - a.x) * t, y: a.y + (s * b.y - a.y) * t, z: a.z + (s * b.z - a.z) * t });
}

export interface RagdollPlan {
    skin: Entity;
    bones: Entity[];
    limbs: Array<{
        limb: RagdollLimb;
        /** A one-way hinge is a six-axis joint. Null for the topmost limb. */
        joint: { kind: 'swingTwist'; data: SwingTwistJoint3DData } | { kind: 'sixDOF'; data: SixDOFJoint3DData } | null;
    }>;
}

/** The entity named, or this one, or the first skinned entity below it. */
function skinOf(world: World, entity: Entity, data: RagdollData): { skin: Entity; joints: Entity[] } | null {
    // By name: the joints list is variable-length and has no component-table layout.
    const skinDef = getComponent('MeshSkin');
    if (!skinDef) return null;
    let skin: Entity | null = null;
    if (data.skin > 0 && world.valid(data.skin as Entity) && world.has(data.skin as Entity, skinDef)) skin = data.skin as Entity;
    const queue: Entity[] = data.skin > 0 ? [] : [entity];
    for (let i = 0; skin === null && i < queue.length && i < 4096; i++) {
        const e = queue[i]!;
        if (!world.valid(e)) continue;
        if (world.has(e, skinDef)) { skin = e; break; }
        if (world.has(e, Children)) queue.push(...(world.get(e, Children) as ChildrenData).entities);
    }
    if (skin === null) return null;
    const joints = (world.get(skin, skinDef) as MeshSkinData).joints.filter((j) => world.valid(j) && world.has(j, Transform));
    return joints.length > 0 ? { skin, joints } : null;
}

/**
 * The ragdoll for the skeleton's current pose; the same plan the bodies are built from, so the editor can draw it
 * before Play. Null without a skinned mesh.
 *
 * @experimental
 */
export function ragdollPlan(world: World, entity: Entity, data: RagdollData): RagdollPlan | null {
    const rig = skinOf(world, entity, data);
    if (!rig) return null;
    world.ensureTransformsComposed();
    const set = new Set<number>(rig.joints as number[]);
    const nearestBone = (e: Entity): number | null => {
        let p = world.has(e, Parent) ? (world.get(e, Parent) as ParentData).entity : undefined;
        for (let guard = 0; p !== undefined && world.valid(p) && guard < 256; guard++) {
            if (set.has(p)) return p as number;
            p = world.has(p, Parent) ? (world.get(p, Parent) as ParentData).entity : undefined;
        }
        return null;
    };
    const bones: RagdollBone[] = rig.joints.map((j) => {
        const t = world.get(j, Transform) as TransformData;
        const mark = world.has(j, RagdollJoint) ? world.get(j, RagdollJoint) as RagdollJointData : null;
        return {
            id: j as number, parent: nearestBone(j),
            name: world.has(j, Name) ? (world.get(j, Name) as { value: string }).value : undefined,
            position: { x: t.worldPosition.x, y: t.worldPosition.y, z: t.worldPosition.z },
            rotation: { w: t.worldRotation.w, x: t.worldRotation.x, y: t.worldRotation.y, z: t.worldRotation.z },
            ...(mark ? { override: { body: mark.body, fold: mark.fold, ...(mark.custom ? { swing: mark.swing, twist: mark.twist, bend: mark.bend } : {}) } } : {}),
        };
    });
    const facing = [{ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }, { x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }][data.facing] ?? { x: 0, y: 0, z: 1 };
    const rootT = world.get(entity, Transform) as TransformData;
    const forward = q.rotate({ w: rootT.worldRotation.w, x: rootT.worldRotation.x, y: rootT.worldRotation.y, z: rootT.worldRotation.z }, facing);
    const limbs = planRagdoll(bones, { thickness: data.thickness, minBoneLength: data.minBoneLength, profile: data.profile, bend: data.bend, forward });
    const rad = (deg: number): number => (Math.min(Math.max(deg, 0), 175) * Math.PI) / 180;
    const none = { x: 0, y: 0, z: 0 };
    return {
        skin: rig.skin, bones: rig.joints,
        limbs: limbs.map((limb) => {
            if (limb.connected === null) return { limb, joint: null };
            if (limb.hinge) {
                // The joint lives on this bone and limits the parent relative to it, so the hinge range is negated.
                const h = limb.hinge;
                return { limb, joint: { kind: 'sixDOF' as const, data: {
                    connectedEntity: limb.connected, anchor: none, axis: h.axis, normalAxis: h.normalAxis,
                    enableMotor: false, angularVelocity: none, maxMotorTorque: 10, collideConnected: false, enabled: true, breakForce: 0, breakTorque: 0,
                    translationMotion: none, rotationMotion: { x: JointMotion3D.Limited, y: JointMotion3D.Locked, z: JointMotion3D.Locked },
                    translationLower: none, translationUpper: none,
                    rotationLower: { x: -h.upper, y: 0, z: 0 }, rotationUpper: { x: -h.lower, y: 0, z: 0 },
                    linearVelocity: none, maxMotorForce: 0,
                } } };
            }
            const swing = rad(limb.swingDeg ?? data.swing * limb.swing), twist = rad(limb.twistDeg ?? data.twist * limb.twist);
            return { limb, joint: { kind: 'swingTwist' as const, data: {
                connectedEntity: limb.connected, anchor: none, axis: limb.axis, normalAxis: limb.normalAxis,
                enableMotor: false, angularVelocity: none, maxMotorTorque: 10, collideConnected: false, enabled: true, breakForce: 0, breakTorque: 0,
                normalHalfConeAngle: swing, planeHalfConeAngle: swing, twistMinAngle: -twist, twistMaxAngle: twist,
            } } };
        }),
    };
}

/**
 * The animation is never switched off: the solver writes bones in the fixed steps, the animator overwrites them in Update, and
 * PostUpdate writes the body poses back. A paused animator does not resume cleanly and leaves nothing to blend back to.
 */
export function installRagdolls(app: App): void {
    const limp = new Map<Entity, Limp>();
    const recovering = new Map<Entity, Recovery>();
    const world = app.world;

    const localPose = (bone: Entity): Pose => {
        const t = world.get(bone, Transform) as TransformData;
        return {
            position: { x: t.position.x, y: t.position.y, z: t.position.z },
            rotation: { w: t.rotation.w, x: t.rotation.x, y: t.rotation.y, z: t.rotation.z },
        };
    };

    const writePose = (bone: Entity, pose: Pose): void => {
        const t = world.get(bone, Transform) as TransformData;
        t.position.x = pose.position.x; t.position.y = pose.position.y; t.position.z = pose.position.z;
        t.rotation.x = pose.rotation.x; t.rotation.y = pose.rotation.y; t.rotation.z = pose.rotation.z; t.rotation.w = pose.rotation.w;
        world.set(bone, Transform, t);
    };

    const activate = (entity: Entity, data: RagdollData): void => {
        const plan = ragdollPlan(world, entity, data);
        if (!plan) {
            log.warn('physics3d', `Ragdoll on entity ${entity} found no skinned mesh with joints on it or below it`);
            return;
        }
        log.info('physics3d', `Ragdoll on entity ${entity}: ${plan.limbs.length} limbs from ${plan.bones.length} bones`);
        for (const { limb, joint } of plan.limbs) {
            const e = limb.entity as Entity;
            world.insert(e, RigidBody3D, { bodyType: 2, enabled: true });
            world.insert(e, BoxCollider3D, { halfExtents: limb.halfExtents, center: limb.center, friction: data.friction, restitution: 0, isSensor: false, enabled: true });
            if (joint?.kind === 'sixDOF') world.insert(e, SixDOFJoint3D, joint.data);
            else if (joint) world.insert(e, SwingTwistJoint3D, joint.data);
        }
        recovering.delete(entity);
        limp.set(entity, { limbs: plan.limbs.map((l) => l.limb.entity as Entity), posed: new Map() });
    };

    const deactivate = (entity: Entity, data: RagdollData): void => {
        const held = limp.get(entity);
        if (!held) return;
        limp.delete(entity);
        log.info('physics3d', `Ragdoll on entity ${entity} stands up (blend ${data.recoverTime}s)`);
        for (const e of held.limbs) {
            if (!world.valid(e)) continue;
            world.remove(e, SwingTwistJoint3D);
            world.remove(e, SixDOFJoint3D);
            world.remove(e, BoxCollider3D);
            world.remove(e, RigidBody3D);
        }
        if (data.recoverTime > 0 && held.posed.size > 0) recovering.set(entity, { elapsed: 0, duration: data.recoverTime, from: held.posed });
    };

    app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
        for (const entity of world.getEntitiesWithComponents([Ragdoll])) {
            const data = world.get(entity, Ragdoll) as RagdollData;
            const isLimp = limp.has(entity);
            if (data.active && !isLimp) activate(entity, data);
            else if (!data.active && isLimp) deactivate(entity, data);
        }
        for (const entity of [...limp.keys()]) if (!world.valid(entity)) limp.delete(entity);
        for (const entity of [...recovering.keys()]) if (!world.valid(entity)) recovering.delete(entity);
    }, { name: 'RagdollSystem' }), { runIf: playModeOnly });

    // Capture the solver's poses before the animation overwrites them.
    app.addSystemToSchedule(Schedule.FixedPostUpdate, defineSystem([], () => {
        for (const held of limp.values()) {
            for (const bone of held.limbs) if (world.valid(bone)) held.posed.set(bone, localPose(bone));
        }
    }, { name: 'RagdollCaptureSystem' }), { runIf: playModeOnly });

    // After the animation: draw the body poses, and blend recovering limbs from them.
    app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([Res(Time)], (time: TimeData) => {
        for (const held of limp.values()) {
            for (const [bone, pose] of held.posed) if (world.valid(bone)) writePose(bone, pose);
        }
        for (const [entity, r] of recovering) {
            r.elapsed += time.delta;
            const w = smooth(Math.min(r.elapsed / r.duration, 1));
            for (const [bone, was] of r.from) {
                if (!world.valid(bone)) continue;
                const now = localPose(bone);
                writePose(bone, {
                    position: {
                        x: was.position.x + (now.position.x - was.position.x) * w,
                        y: was.position.y + (now.position.y - was.position.y) * w,
                        z: was.position.z + (now.position.z - was.position.z) * w,
                    },
                    rotation: nlerp(was.rotation, now.rotation, w),
                });
            }
            if (r.elapsed >= r.duration) { recovering.delete(entity); log.info('physics3d', `Ragdoll on entity ${entity} is back on the animation`); }
        }
    }, { name: 'RagdollPoseSystem' }), { runIf: playModeOnly });
}
