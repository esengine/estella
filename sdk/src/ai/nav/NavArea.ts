// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavArea.ts
 * @brief   A box of ground that costs more or less to cross — mud, water, a road.
 *
 * A route through the box is charged `cost` per unit. It never blocks: an agent with nowhere else to go wades
 * through, unlike a {@link NavObstacle}.
 */

import { defineComponent } from '../../ecs/component';
import type { Vec3 } from '../../types';

export interface NavAreaData {
    /** The Transform is its centre. */
    halfExtents: Vec3;
    /** Against 1 for open ground. 0 or less is a mistake and reads as free ground. */
    cost: number;
    enabled: boolean;
}

export const NavArea = defineComponent<NavAreaData>('NavArea', {
    halfExtents: { x: 200, y: 100, z: 200 },
    cost: 3,
    enabled: true,
}, {
    // Written at 100 units a metre, scaled to the project.
    worldUnitFields: ['halfExtents'],
    fields: {
        halfExtents: { unit: 'px', category: 'Navigation' },
        cost: { min: 0, category: 'Navigation', tooltip: 'What crossing it costs against 1 for open ground.' },
        enabled: { category: 'Navigation' },
    },
});
