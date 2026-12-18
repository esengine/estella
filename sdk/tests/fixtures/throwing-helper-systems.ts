// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    throwing-helper-systems.ts
 * @brief   A system whose helpers read an element an array of objects or of strings may not have: on some rows
 *          the field of undefined throws, after the rows before it were written and a despawn was commanded.
 */
import { defineComponent } from '../../src/ecs/component';
import { defineSystem } from '../../src/ecs/system';
import { Query, Mut } from '../../src/ecs/query';
import { Commands } from '../../src/ecs/commands';

export const Probe = defineComponent('ThrowingProbe', { steps: 0, hits: 0 });

interface Pin { at: number }

function pinAt(n: number): number {
    const pins: Pin[] = [{ at: 1 }, { at: 2 }, { at: 3 }];
    return pins[Math.floor(Math.abs(n)) % 13 === 0 ? 4 : 1]!.at;
}

function tagLength(n: number): number {
    const tags: string[] = ['a', 'bb', 'ccc'];
    return tags[Math.floor(Math.abs(n)) % 17 === 0 ? 9 : 2]!.length;
}

/**
 * @compiled
 */
export const probeSystem = defineSystem(
    [Query(Mut(Probe)), Commands()],
    (query, cmds) => {
        for (const [e, p] of query) {
            p.steps = p.steps + 1;
            if (p.steps % 9 === 0) cmds.despawn(e);
            p.hits = p.hits + tagLength(p.steps) * 10 + pinAt(p.steps);
        }
    },
    { name: 'ThrowingProbeStep' },
);
