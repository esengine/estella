// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import type { TransformData } from '../ecs/component';
import { q } from '../math/quat';
import type { Vec3 } from '../types';

export type FieldAxes = readonly [number, number, number, number];

export interface FieldArea {
    originX: number;
    originZ: number;
    sizeX: number;
    sizeZ: number;
    gridAxes?: FieldAxes;
}

/** The field's local XZ rectangle laid out in world units, including its horizontal heading and mirrors. */
export function fieldArea(t: TransformData, centre: Vec3, width: number, depth: number): FieldArea {
    const sx = t.worldScale.x || 1, sz = t.worldScale.z || 1;
    const xAxis = q.rotate(t.worldRotation, { x: 1, y: 0, z: 0 });
    const zAxis = q.rotate(t.worldRotation, { x: 0, y: 0, z: 1 });
    const yaw = Math.hypot(xAxis.x, xAxis.z) > 1e-6
        ? Math.atan2(-xAxis.z, xAxis.x) : Math.atan2(zAxis.x, zAxis.z);
    const face = xAxis.x * zAxis.z - xAxis.z * zAxis.x < 0 ? -1 : 1;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const gridAxes = [c * Math.sign(sx), -s * Math.sign(sx), s * Math.sign(sz) * face, c * Math.sign(sz) * face] as const;
    const [xx, xz, zx, zz] = gridAxes;
    const sizeX = width * Math.abs(sx), sizeZ = depth * Math.abs(sz);
    return {
        originX: centre.x - (sizeX * xx + sizeZ * zx) / 2,
        originZ: centre.z - (sizeX * xz + sizeZ * zz) / 2,
        sizeX, sizeZ,
        ...(xx === 1 && xz === 0 && zx === 0 && zz === 1 ? {} : { gridAxes }),
    };
}

/** Apply the axes to offsets measured in the field, then add the world origin. */
export function fieldPoint(originX: number, originZ: number, x: number, z: number, axes?: FieldAxes): [number, number] {
    if (!axes) return [originX + x, originZ + z];
    const [xx, xz, zx, zz] = axes;
    return [originX + x * xx + z * zx, originZ + x * xz + z * zz];
}
