// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    string-systems.ts
 * @brief   A script component with string fields, read as closures and as the
 *          module the compiler makes of it.
 */
import { defineComponent } from '../../src/ecs/component';
import { defineSystem } from '../../src/ecs/system';
import { Query, Mut } from '../../src/ecs/query';
import { Res, ResMut, Time } from '../../src/ecs/resource';
import { Physics3DDebugDraw } from '../../src/physics3d/Physics3DDebugDraw';
import { Health } from '../../src/gameplay/Health';

export const Guard = defineComponent('StrGuard', { kind: 'grunt', state: 'idle', hp: 10, alert: 0 });

/**
 * A state machine over a string field.
 *
 * @compiled
 */
export const guardSystem = defineSystem(
    [Query(Mut(Guard)), Res(Time)],
    (query, time) => {
        for (const [, g] of query) {
            g.alert = g.alert + time.delta;
            if (g.state === 'idle' && g.alert > 0.05) {
                g.state = g.kind === 'captain' ? 'command' : 'patrol';
            } else if (g.state === 'patrol' && g.hp < 5) {
                g.state = 'flee';
            }
            if (g.kind !== 'grunt') g.hp = g.hp - 1;
        }
    },
    { name: 'StrGuardBrain' },
);

/**
 * A component the SDK defines, which no project source declares: its shape
 * reaches the compiler from scriptShapes.generated.ts.
 *
 * @compiled
 */
export const bleedSystem = defineSystem(
    [Query(Mut(Health)), Res(Time)],
    (query, time) => {
        for (const [, h] of query) {
            if (h.current > 0) h.current = h.current - h.max * time.delta;
        }
    },
    { name: 'StrHealthBleed' },
);

/**
 * A resource the SDK defines, written through ResMut: its field order reaches
 * the compiler from scriptShapes.generated.ts and the manifest carries it.
 *
 * @compiled
 */
export const overlaySystem = defineSystem(
    [ResMut(Physics3DDebugDraw)],
    (debug) => {
        debug.modify((config) => { config.enabled = !config.enabled; });
    },
    { name: 'StrOverlayToggle' },
);
