// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavVolume.ts
 * @brief   The box a navigation mesh is baked over — where a scene says its agents may walk.
 */

import { defineComponent } from '../../ecs/component';
import type { Vec3 } from '../../types';

export interface NavVolumeData {
    /** The Transform is its centre. */
    halfExtents: Vec3;
    /** Voxel size in the ground plane; smaller hugs the geometry more closely and bakes slower. */
    cellSize: number;
    /** Vertical voxel size: decides whether a balcony and the floor under it are two levels or one. */
    cellHeight: number;
    maxSlopeDegrees: number;
    /** Ground with less headroom is not walkable. */
    agentHeight: number;
    /** The mesh is pulled back from every wall by this, so routes clear walls without the planner's help. */
    agentRadius: number;
    /** Height difference between neighbouring cells an agent can climb. */
    stepHeight: number;
    /** 0 = every layer. */
    layers: number;
}

export const NavVolume = defineComponent<NavVolumeData>('NavVolume', {
    halfExtents: { x: 1000, y: 500, z: 1000 },
    cellSize: 50,
    cellHeight: 10,
    maxSlopeDegrees: 45,
    agentHeight: 180,
    agentRadius: 30,
    stepHeight: 40,
    layers: 0,
}, {
    // Written at 100 units a metre, scaled to the project.
    worldUnitFields: ['halfExtents', 'cellSize', 'cellHeight', 'agentHeight', 'agentRadius', 'stepHeight'],
    fields: {
        halfExtents: { unit: 'px', category: 'Navigation' },
        cellSize: { min: 1, unit: 'px', category: 'Navigation' },
        cellHeight: { min: 1, unit: 'px', category: 'Navigation', tooltip: 'Vertical voxel size; what separates one level from the one above it.' },
        maxSlopeDegrees: { min: 0, max: 89, unit: '°', category: 'Navigation' },
        agentHeight: { min: 0, unit: 'px', category: 'Navigation', tooltip: 'Headroom an agent needs to walk somewhere.' },
        agentRadius: { min: 0, unit: 'px', category: 'Navigation', tooltip: 'How wide the agent is; the mesh is pulled back from walls by this.' },
        stepHeight: { min: 0, unit: 'px', category: 'Navigation' },
        layers: { min: 0, category: 'Navigation', advanced: true, tooltip: 'Layer mask the ground is taken from; 0 = every layer.' },
    },
});
