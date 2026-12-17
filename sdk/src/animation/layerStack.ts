// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    layerStack.ts
 * @brief   Laying one layer's pose over what the layers under it already said.
 *
 * Unlike poseMix.ts, whose weighted average commutes, a layer stack is ordered: weight 0.3 means three tenths
 * of the way from what is under it. A field only the layer wrote interpolates against the world's value,
 * where mixing would give a lone writer its field whole.
 */

import type { Pose, PoseTrack, PoseWorld } from './pose';
import {
    deltaQuat, isQuatLike as isQuat, isQuaternionField, leanQuat, turnByQuat, type QuatLike as Quat,
} from './quatMix';

function isNumericObject(v: unknown): v is Record<string, number> {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    const keys = Object.keys(v as object);
    if (keys.length === 0) return false;
    return keys.every(k => typeof (v as Record<string, unknown>)[k] === 'number');
}

/** Scratch; this does not re-enter. */
const DELTA: Quat = { w: 1, x: 0, y: 0, z: 0 };
const PART: Quat = { w: 1, x: 0, y: 0, z: 0 };

/** Turn `dst` by a `weight` share of the rotation from `from` to `to` (identity leaned toward the delta). */
function turnQuat(dst: Quat, from: Quat, to: Quat, weight: number): void {
    deltaQuat(DELTA, from, to);
    PART.w = 1; PART.x = 0; PART.y = 0; PART.z = 0;
    leanQuat(PART, DELTA, weight);
    turnByQuat(dst, PART);
}

/** A layer's mask; null admits every track. */
export interface LayerReach {
    admits(track: PoseTrack): boolean;
}

function leanField(
    dst: Record<string, unknown>, src: PoseTrack, field: string, weight: number,
): void {
    const from = dst[field];
    const to = src.data[field];
    if (isQuaternionField(src.def, field, to)) {
        if (isQuat(from)) leanQuat(from, to, weight);
        else dst[field] = { w: to.w, x: to.x, y: to.y, z: to.z };
    } else if (typeof to === 'number') {
        dst[field] = typeof from === 'number' ? from + (to - from) * weight : to;
    } else if (isNumericObject(to)) {
        if (isNumericObject(from)) {
            for (const axis of Object.keys(to)) {
                const a = from[axis];
                from[axis] = typeof a === 'number' ? a + (to[axis]! - a) * weight : to[axis]!;
            }
        } else dst[field] = { ...to };
    } else if (weight >= 1) {
        // A string or flag has no halfway, so it applies only at full weight.
        dst[field] = to;
    }
}

function addField(
    dst: Record<string, unknown>, src: PoseTrack,
    ref: Record<string, unknown>, field: string, weight: number,
): void {
    const from = dst[field];
    const to = src.data[field];
    const base = ref[field];
    if (isQuaternionField(src.def, field, to) && isQuat(base)) {
        if (isQuat(from)) turnQuat(from, base, to, weight);
    } else if (typeof to === 'number' && typeof base === 'number') {
        if (typeof from === 'number') dst[field] = from + (to - base) * weight;
    } else if (isNumericObject(to) && isNumericObject(base) && isNumericObject(from)) {
        for (const axis of Object.keys(to)) {
            const a = from[axis];
            if (typeof a === 'number') from[axis] = a + ((to[axis] ?? 0) - (base[axis] ?? 0)) * weight;
        }
    }
}

/**
 * Move each field the layer wrote a `weight` share of the way toward it; where
 * nothing below wrote the field, from the world's value.
 */
export function overlayPose(
    acc: Pose, layer: Pose, weight: number, world: PoseWorld, reach: LayerReach | null,
): void {
    if (weight <= 0) return;
    for (const src of layer.tracks) {
        if (src.touched.size === 0) continue;
        if (reach && !reach.admits(src)) continue;
        const dst = acc.track(world, src.entity, src.def);
        if (!dst) continue;
        for (const field of src.touched) {
            leanField(dst.data, src, field, weight);
            dst.touched.add(field);
        }
    }
}

/**
 * Add the layer's offset from its own `reference` pose onto `acc`, so a flinch
 * reads the same over a walk as over a run.
 */
export function addPoseOver(
    acc: Pose, layer: Pose, reference: Pose, weight: number,
    world: PoseWorld, reach: LayerReach | null,
): void {
    if (weight <= 0) return;
    for (const src of layer.tracks) {
        if (src.touched.size === 0) continue;
        if (reach && !reach.admits(src)) continue;
        const ref = reference.findTrack(src.entity, src.def);
        if (!ref) continue;
        const dst = acc.track(world, src.entity, src.def);
        if (!dst) continue;
        for (const field of src.touched) {
            if (!ref.touched.has(field)) continue;
            addField(dst.data, src, ref.data, field, weight);
            dst.touched.add(field);
        }
    }
}
