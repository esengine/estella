// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sense.ts
 * @brief   Line-of-sight / field-of-view sensing — pure geometry, unit-testable.
 *
 * Occlusion is a callback so the core stays free of physics types. Sensing is 3D with the flat case as its
 * degenerate: a cone measured in x and y sees through floors.
 */
import type { Quat, Vec3 } from '../../types';
import { q } from '../../math/quat';

export interface SenseResult {
    visible: boolean;
    /** Set even when not visible. */
    distance: number;
    /** Unit direction observer→target, or zero when not visible. */
    dir: Vec3;
}

/**
 * The entity's own axis its sensing cone points down: `x` is where a flat scene's characters face (screen-right);
 * `-z` is where an imported model, the camera and lights face. Neither derives from the other.
 */
export type FacingAxis = 'x' | '-z';

export function facingFromRotation(rot: Quat, axis: FacingAxis = 'x'): Vec3 {
    return q.rotate(rot, axis === 'x' ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: -1 });
}

/** Wrap an angle to (-π, π]. */
export function normalizeAngle(a: number): number {
    const twoPi = Math.PI * 2;
    a %= twoPi;
    if (a > Math.PI) a -= twoPi;
    else if (a <= -Math.PI) a += twoPi;
    return a;
}

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * `facing` need not be unit. `halfFov` is in radians; ≥ π means omnidirectional. An observer standing on the
 * target sees it.
 */
export function senseTarget(
    observer: Vec3, facing: Vec3,
    target: Vec3,
    range: number, halfFov: number,
    isBlocked?: (from: Vec3, to: Vec3) => boolean,
): SenseResult {
    const dx = target.x - observer.x;
    const dy = target.y - observer.y;
    const dz = target.z - observer.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist === 0) return { visible: true, distance: 0, dir: ZERO };

    const miss: SenseResult = { visible: false, distance: dist, dir: ZERO };
    if (dist > range) return miss;
    if (halfFov < Math.PI) {
        // A dot product rather than an angle difference, which only works in a plane.
        const fl = Math.sqrt(facing.x * facing.x + facing.y * facing.y + facing.z * facing.z);
        if (fl === 0) return miss;
        const cos = (dx * facing.x + dy * facing.y + dz * facing.z) / (dist * fl);
        if (cos < Math.cos(halfFov)) return miss;
    }
    if (isBlocked?.(observer, target)) return miss;
    return { visible: true, distance: dist, dir: { x: dx / dist, y: dy / dist, z: dz / dist } };
}
