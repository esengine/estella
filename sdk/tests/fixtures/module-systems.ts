// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    module-systems.ts
 * @brief   A system whose state is its module's own `let`s, read as closures and
 *          as the module the compiler makes of it.
 */
import { defineComponent } from '../../src/ecs/component';
import { defineSystem } from '../../src/ecs/system';
import { Query, Mut } from '../../src/ecs/query';
import { Res, Time } from '../../src/ecs/resource';
import { registerModuleState } from '../../src/ecs/aot/moduleState';

export const Spinner = defineComponent('ModSpinner', { turns: 0 });

let timer = 0;
let flips = 0;
let on = false;

/**
 * @compiled
 */
export const flipSystem = defineSystem(
    [Query(Mut(Spinner)), Res(Time)],
    (query, time) => {
        timer += time.delta;
        if (timer < 0.05) return;
        timer = 0;
        on = !on;
        flips++;
        for (const [, s] of query) s.turns = s.turns + (on ? 1 : 2);
    },
    { name: 'ModFlip' },
);

export function stateNow(): { timer: number; flips: number; on: boolean } {
    return { timer, flips, on };
}

export function resetState(): void {
    timer = 0; flips = 0; on = false;
}

// What a build appends to this module (pipeline moduleStatePlugin), written out
// because the suite imports the source rather than a bundle.
registerModuleState('module:module-systems.ts', {
    get timer() { return timer; }, set timer(v: number) { timer = v; },
    get flips() { return flips; }, set flips(v: number) { flips = v; },
    get on() { return on; }, set on(v: boolean) { on = v; },
});
