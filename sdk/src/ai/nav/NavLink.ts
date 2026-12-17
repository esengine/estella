// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavLink.ts
 * @brief   A way between two places the ground does not join — a drop off a
 *          ledge, a ladder, a plank across a gap.
 *
 * Both ends are offsets in the entity's own frame, so a link travels with whatever carries it.
 */

import { defineComponent } from '../../ecs/component';
import type { Vec3 } from '../../types';

export interface NavLinkData {
    start: Vec3;
    end: Vec3;
    /** A drop off a ledge is not. */
    bidirectional: boolean;
    /** How far from each end ground may be and still be joined; an end that reaches no ground joins nothing. */
    radius: number;
    enabled: boolean;
}

export const NavLink = defineComponent<NavLinkData>('NavLink', {
    start: { x: 0, y: 0, z: 0 },
    end: { x: 0, y: 0, z: 150 },
    bidirectional: true,
    radius: 50,
    enabled: true,
}, {
    // Written at 100 units a metre, scaled to the project.
    worldUnitFields: ['end', 'radius'],
    fields: {
        start: { unit: 'px', category: 'Navigation' },
        end: { unit: 'px', category: 'Navigation' },
        bidirectional: { category: 'Navigation', tooltip: 'Whether it can be taken both ways — a drop off a ledge cannot.' },
        radius: { min: 1, unit: 'px', category: 'Navigation', tooltip: 'How far from each end ground may be and still be joined.' },
        enabled: { category: 'Navigation' },
    },
});
