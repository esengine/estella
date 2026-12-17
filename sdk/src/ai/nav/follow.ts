// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    follow.ts
 * @brief   Kinematic path following — pure, unit-testable movement integration.
 */

import type { Vec3 } from '../../types';

/**
 * Moves `pos` in place up to `distance` along the waypoints, snapping onto each one reached so a frame can cross
 * several. Returns the new index; `>= waypoints.length` means the end was reached. The walk is 3D, so a slope costs
 * its true length rather than its shadow's.
 */
export function advanceAlongPath(
    pos: Vec3,
    waypoints: Vec3[],
    startIndex: number,
    distance: number,
): number {
    let index = startIndex;
    let remaining = distance;
    while (remaining > 0 && index < waypoints.length) {
        const wp = waypoints[index];
        const dx = wp.x - pos.x;
        const dy = wp.y - pos.y;
        const dz = wp.z - pos.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist === 0) {
            index++;
            continue;
        }
        if (dist <= remaining) {
            pos.x = wp.x;
            pos.y = wp.y;
            pos.z = wp.z;
            remaining -= dist;
            index++;
        } else {
            pos.x += (dx / dist) * remaining;
            pos.y += (dy / dist) * remaining;
            pos.z += (dz / dist) * remaining;
            remaining = 0;
        }
    }
    return index;
}
