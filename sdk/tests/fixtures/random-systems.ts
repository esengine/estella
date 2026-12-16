// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    random-systems.ts
 * @brief   A system that calls `Math.random`, read as closures and as the
 *          module the compiler makes of it.
 */
import { defineComponent } from '../../src/ecs/component';
import { defineSystem } from '../../src/ecs/system';
import { Query, Mut } from '../../src/ecs/query';

export const Wander = defineComponent('RngWander', { x: 0, low: 0, high: 0 });

/**
 * @compiled
 */
export const wanderSystem = defineSystem(
    [Query(Mut(Wander))],
    (query) => {
        for (const [, w] of query) {
            const r = Math.random();
            w.x = r;
            if (r < 0.5) w.low = w.low + 1;
            else w.high = w.high + 1;
        }
    },
    { name: 'RngWanderStep' },
);
