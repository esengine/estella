// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    animatorAvatar.ts
 * @brief   How one rig spells the joints another rig's clips name.
 *
 * Clips name joints by `childPath`, so rigs exported with different names share
 * no clip without a translation. An avatar belongs to the rig, since one
 * controller drives many characters. It applies where a path becomes an entity;
 * clips are never rewritten, so several rigs can read one clip.
 */

import type { Entity } from '../types';
import type { World } from '../ecs/world';
import { resolveChildEntity } from '../ecs/childPath';
import { Transform } from '../ecs/component';
import { q } from '../math/quat';
import type { Pose, PoseWorld } from './pose';
import type { QuatLike } from './quatMix';

/** A rig's own spelling for each joint a clip may name, and its rest pose. */
export interface AnimatorAvatar {
    /** Clip name to this rig's `childPath`; a name with no entry resolves as itself. */
    joints: Record<string, string>;
    /**
     * Bind-pose rotations by clip name. A clip means the offset from rest, so rigs
     * bound differently need this to read one clip alike.
     */
    rest?: Record<string, Quat>;
    /**
     * Each joint's parent rotation at rest in rig space, so skeletons on different
     * axes (Z-up, Y-up) read one clip alike. Absent is the identity.
     */
    space?: Record<string, Quat>;
    /** Local rest positions: a clip that moves a joint (the hips) moves it from here. */
    restPosition?: Record<string, Vec3>;
    /**
     * Distance from the root to the furthest joint at rest; every avatar must use
     * this one measure. Scales displacement so a taller rig's steps do not slide.
     */
    scale?: number;
}

interface Quat { w: number; x: number; y: number; z: number }
interface Vec3 { x: number; y: number; z: number }

export type JointResolver = (root: Entity, path: string) => Entity | null;

/** What a `.esavatar` this build writes claims. */
export const AVATAR_FORMAT_VERSION = 1;

/**
 * Throws for a bad shape or an unknown newer version: a half-read translation
 * would silently animate the wrong joints.
 */
export function parseAvatar(raw: unknown): AnimatorAvatar {
    if (typeof raw !== 'object' || raw === null) throw new Error('Avatar data must be an object');
    const obj = raw as Record<string, unknown>;
    const version = obj['version'];
    if (version !== undefined && (typeof version !== 'number' || !Number.isInteger(version))) {
        throw new Error('Avatar "version" must be an integer');
    }
    if ((version as number | undefined ?? AVATAR_FORMAT_VERSION) > AVATAR_FORMAT_VERSION) {
        throw new Error(
            `Avatar is version ${version}; this build reads up to ${AVATAR_FORMAT_VERSION}.`,
        );
    }
    const joints = obj['joints'];
    if (typeof joints !== 'object' || joints === null || Array.isArray(joints)) {
        throw new Error('An avatar needs a "joints" object mapping clip names to childPaths');
    }
    const out: Record<string, string> = {};
    for (const [name, path] of Object.entries(joints as Record<string, unknown>)) {
        if (typeof path !== 'string') {
            throw new Error(`Avatar joint "${name}" must map to a childPath string`);
        }
        if (path && path !== name) out[name] = path;
    }
    const scale = obj['scale'];
    if (scale !== undefined && (typeof scale !== 'number' || !(scale > 0))) {
        throw new Error('Avatar "scale" must be a positive number');
    }
    const rest = obj['rest'] === undefined ? undefined : readRest(obj['rest']);
    const space = obj['space'] === undefined ? undefined : readRest(obj['space']);
    const restPosition = obj['restPosition'] === undefined ? undefined : readPositions(obj['restPosition']);
    const avatar: AnimatorAvatar = { joints: out };
    if (rest) avatar.rest = rest;
    if (space) avatar.space = space;
    if (restPosition) avatar.restPosition = restPosition;
    if (scale !== undefined) avatar.scale = scale as number;
    return avatar;
}

/** Displacement scale from `source` to `target`; 1 unless both state their size. */
export function travelRatio(
    source: AnimatorAvatar | null, target: AnimatorAvatar | null,
): number {
    const from = source?.scale;
    const to = target?.scale;
    return from && to ? to / from : 1;
}

/** A joint without a usable rotation is refused, not defaulted to identity. */
function readRest(raw: unknown): Record<string, Quat> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new Error('Avatar "rest" must be an object of joint rotations');
    }
    const out: Record<string, Quat> = {};
    for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
        const q = value as Partial<Quat> | null;
        if (!q || ['w', 'x', 'y', 'z'].some((k) => typeof q[k as 'w'] !== 'number')) {
            throw new Error(`Avatar rest pose for "${name}" must be a quaternion`);
        }
        out[name] = { w: q.w!, x: q.x!, y: q.y!, z: q.z! };
    }
    return out;
}

/** A joint without all three components is refused. */
function readPositions(raw: unknown): Record<string, Vec3> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new Error('Avatar "restPosition" must be an object of joint positions');
    }
    const out: Record<string, Vec3> = {};
    for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
        const v = value as Partial<Vec3> | null;
        if (!v || ['x', 'y', 'z'].some((k) => typeof v[k as 'x'] !== 'number')) {
            throw new Error(`Avatar rest position for "${name}" must be a vector`);
        }
        out[name] = { x: v.x!, y: v.y!, z: v.z! };
    }
    return out;
}

export function emptyAvatar(): AnimatorAvatar & { version: number } {
    return { version: AVATAR_FORMAT_VERSION, joints: {} };
}

export function avatarResolver(
    world: Pick<World, 'tryGet'>, avatar: AnimatorAvatar | null,
): JointResolver {
    if (!avatar) return (root, path) => resolveChildEntity(world, root, path);
    return (root, path) => resolveChildEntity(world, root, avatar.joints[path] ?? path);
}

/**
 * Retarget `pose` onto `target`: the turn off rest `D = Sₚ·stated·(Sₚ·rest)⁻¹`
 * becomes `Tₚ⁻¹·D·Tₚ·targetRest` (Sₚ, Tₚ each rig's parent space). A moved joint
 * moves by the same rig-space displacement, scaled by the rigs' sizes.
 */
export function rebasePose(
    pose: Pose, root: Entity, source: AnimatorAvatar, target: AnimatorAvatar,
    resolveJoint: JointResolver, world: PoseWorld,
): void {
    const rests = source.rest;
    const targetRests = target.rest;
    if (!rests || !targetRests) return;
    const ratio = travelRatio(source, target);
    for (const [joint, sourceRest] of Object.entries(rests)) {
        const targetRest = targetRests[joint];
        if (!targetRest) continue;
        const entity = resolveJoint(root, joint);
        if (entity === null) continue;
        const track = pose.track(world, entity, Transform);
        if (!track || !track.touched.has('rotation')) continue;
        const stated = track.data.rotation as QuatLike | undefined;
        if (!stated) continue;
        const sp = source.space?.[joint] ?? IDENTITY;
        const tp = target.space?.[joint] ?? IDENTITY;
        const turn = q.mul(q.mul(sp, stated), q.conjugate(q.mul(sp, sourceRest)));
        const rebased = q.normalize(q.mul(q.mul(q.conjugate(tp), q.mul(turn, tp)), targetRest));
        track.data.rotation = { w: rebased.w, x: rebased.x, y: rebased.y, z: rebased.z };

        const from = source.restPosition?.[joint];
        const onto = target.restPosition?.[joint];
        const moved = track.touched.has('position') ? track.data.position as Vec3 | undefined : undefined;
        if (from && onto && moved) {
            const away = q.rotate(q.conjugate(tp), q.rotate(sp, {
                x: moved.x - from.x, y: moved.y - from.y, z: moved.z - from.z,
            }));
            track.data.position = { x: onto.x + away.x * ratio, y: onto.y + away.y * ratio, z: onto.z + away.z * ratio };
        }
    }
}

const IDENTITY: Quat = { w: 1, x: 0, y: 0, z: 0 };
