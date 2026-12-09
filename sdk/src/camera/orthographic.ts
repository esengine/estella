// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Vec3 } from '../types';

/** Anchor a view to a horizontal plane using its center ray and a normalized direction. */
export function orthographicGroundPoint(eye: Vec3, forward: Vec3, center: Vec3, clipHalfDepth?: number): Vec3 {
    const { x, y, z } = forward;
    const relativeY = eye.y - center.y;
    const closest = -((eye.x - center.x) * x + relativeY * y + (eye.z - center.z) * z);
    // Near parallel, blend toward the ray's nearest point to the layer, so
    // intersecting the plane cannot send the anchor to the horizon.
    const minVertical = 0.1;
    let along = Math.abs(y) >= minVertical ? -relativeY / y
        : closest - (relativeY + closest * y) * y / (minVertical * minVertical);
    // Take XZ from the visible segment of the ray. Projecting the clip plane onto
    // the ground instead would throw the anchor far sideways under a steep view.
    if (clipHalfDepth !== undefined && clipHalfDepth > 0) {
        along = Math.min(Math.max(along, -clipHalfDepth), clipHalfDepth);
    }
    return { x: eye.x + along * x, y: center.y, z: eye.z + along * z };
}
