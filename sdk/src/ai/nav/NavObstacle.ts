// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavObstacle.ts
 * @brief   A box that takes ground away from the navigable world — a door, a
 *          gate, a placed building.
 *
 * Colliders already block through the bake; this is for what blocks without being geometry, or stops blocking
 * without moving. The box turns with the entity, unlike a NavVolume, which is the voxel grid itself.
 */

import { defineComponent } from '../../ecs/component';
import type { Vec3 } from '../../types';

export interface NavObstacleData {
    /** The Transform is its centre. */
    halfExtents: Vec3;
    /** A door that opens is this field. */
    enabled: boolean;
}

export const NavObstacle = defineComponent<NavObstacleData>('NavObstacle', {
    halfExtents: { x: 50, y: 100, z: 50 },
    enabled: true,
}, {
    // Written at 100 units a metre, scaled to the project.
    worldUnitFields: ['halfExtents'],
    fields: {
        halfExtents: { unit: 'px', category: 'Navigation' },
        enabled: { category: 'Navigation', tooltip: 'Whether it blocks right now — a door that opens.' },
    },
});
