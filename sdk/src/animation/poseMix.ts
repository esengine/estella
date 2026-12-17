// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    poseMix.ts
 * @brief   Composing several weighted poses into the one that gets written.
 *
 * Each field is a weighted average over the poses that wrote it, renormalized per field, so a field only one
 * motion drives arrives whole. The sum commutes, so the result does not depend on sample order.
 */

import { PoseTrackIndex, type Pose, type PoseTrack, type PoseWorld } from './pose';
import {
    accumulateQuat, canonicalizeQuat, isQuatLike as isQuat, isQuaternionField, normalizeQuat,
    type QuatLike as Quat,
} from './quatMix';

export interface WeightedPose {
    pose: Pose;
    weight: number;
}

function isNumericObject(v: unknown): v is Record<string, number> {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    const keys = Object.keys(v as object);
    if (keys.length === 0) return false;
    return keys.every(k => typeof (v as Record<string, unknown>)[k] === 'number');
}

/** The contributors to one component, gathered once per mixed track. */
interface Contribution {
    track: PoseTrack;
    weight: number;
}

function mixQuaternionField(field: string, parts: Contribution[], into: Record<string, unknown>): void {
    // The first contributor names the hemisphere; canonicalize makes the choice irrelevant.
    let ref: Quat | null = null;
    const acc: Quat = { w: 0, x: 0, y: 0, z: 0 };
    for (const part of parts) {
        const value = part.track.data[field];
        if (!isQuat(value)) continue;
        if (ref === null) ref = value;
        accumulateQuat(acc, ref, value, part.weight);
    }
    if (ref === null) return;
    normalizeQuat(acc);
    canonicalizeQuat(acc);
    // `+ 0` collapses -0, which would otherwise make two orderings differ bit for bit.
    const dst = (into[field] ??= {}) as Record<string, number>;
    dst.w = acc.w + 0; dst.x = acc.x + 0; dst.y = acc.y + 0; dst.z = acc.z + 0;
}

function mixNumericObjectField(
    field: string, parts: Contribution[], total: number, into: Record<string, unknown>,
): void {
    const dst = (into[field] ??= {}) as Record<string, number>;
    const sums: Record<string, number> = {};
    for (const part of parts) {
        const value = part.track.data[field];
        if (!isNumericObject(value)) continue;
        for (const axis of Object.keys(value)) {
            sums[axis] = (sums[axis] ?? 0) + value[axis]! * part.weight;
        }
    }
    for (const axis of Object.keys(sums)) dst[axis] = sums[axis]! / total;
}

function mixScalarField(
    field: string, parts: Contribution[], total: number, into: Record<string, unknown>,
): void {
    let sum = 0;
    for (const part of parts) {
        const value = part.track.data[field];
        if (typeof value === 'number') sum += value * part.weight;
    }
    into[field] = sum / total;
}

/**
 * Weights need not sum to one: each field divides by the weight that reached it.
 * `count` reads a prefix of `sources`, so a varying blend need not allocate.
 */
export function mixPoses(
    sources: readonly WeightedPose[], out: Pose, world: PoseWorld,
    count: number = sources.length,
): void {
    out.reset();

    const byComponent = new PoseTrackIndex<Contribution[]>();
    // Keep seeding and writeback in first-contributor order across components.
    const groups: Contribution[][] = [];
    for (let i = 0; i < count; i++) {
        const { pose, weight } = sources[i]!;
        if (weight <= 0) continue;
        for (const track of pose.tracks) {
            if (track.touched.size === 0) continue;
            const part = { track, weight };
            const list = byComponent.lookup(track.entity, track.def);
            if (list) list.push(part);
            else {
                const group = [part];
                byComponent.set(track.entity, track.def, group);
                groups.push(group);
            }
        }
    }

    for (const parts of groups) {
        const first = parts[0]!;
        const target = out.track(world, first.track.entity, first.track.def);
        if (!target) continue;

        // Per field, not per track.
        const fields = new Set<string>();
        for (const part of parts) for (const f of part.track.touched) fields.add(f);

        for (const field of fields) {
            const writers: Contribution[] = [];
            let total = 0;
            for (const part of parts) {
                if (!part.track.touched.has(field)) continue;
                writers.push(part);
                total += part.weight;
            }
            if (total <= 0) continue;

            const sample = writers[0]!.track.data[field];
            if (isQuaternionField(target.def, field, sample)) mixQuaternionField(field, writers, target.data);
            else if (typeof sample === 'number') mixScalarField(field, writers, total, target.data);
            else if (isNumericObject(sample)) {
                mixNumericObjectField(field, writers, total, target.data);
            } else {
                // A string or flag stays at the base value; picking a side would
                // depend on sample order.
                continue;
            }
            target.touched.add(field);
        }
    }
}
