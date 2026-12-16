// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    call-systems.ts
 * @brief   Calls on a service resource and on Commands, read as closures and as
 *          the module the compiler makes of them.
 */
import { defineComponent } from '../../src/ecs/component';
import { defineSystem } from '../../src/ecs/system';
import { Query, Mut } from '../../src/ecs/query';
import { Res, defineResource } from '../../src/ecs/resource';
import { Commands } from '../../src/ecs/commands';

export const Beacon = defineComponent('CallBeacon', { pulses: 0, tag: 'blue' });
export const Echo = defineComponent('CallEcho', { from: 0, strength: 0, tag: 'none' });

/** A project resource a deferred call inserts. */
export const Tally = defineResource({ echoes: 0, last: 0 }, 'CallTally');

/** A service: something a system calls. Records what it was asked, in order. */
export const Signals = defineResource({
    heard: [] as unknown[][],
    ping(entity: number, strength: number, opts: { loud: boolean; label: string }): void {
        this.heard.push([entity, strength, opts.loud, opts.label]);
    },
}, 'CallSignals');

/**
 * @compiled
 */
export const beaconSystem = defineSystem(
    [Query(Mut(Beacon)), Res(Signals), Commands()],
    (query, signals, cmds) => {
        for (const [e, b] of query) {
            b.pulses = b.pulses + 1;
            signals.ping(e, b.pulses * 10, { loud: b.pulses > 2, label: 'beacon' });
            if (b.pulses === 3) {
                cmds.spawn().insert(Echo, { from: e, strength: b.pulses, tag: b.tag });
                cmds.insertResource(Tally, { echoes: b.pulses, last: e });
            }
        }
    },
    { name: 'CallBeaconPulse' },
);
