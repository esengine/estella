// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    flood-systems.ts
 * @brief   A system appending, in one call, more commands and events than the host's first buffers hold: its
 *          records grow (records.h) and every one arrives.
 */
import { defineComponent } from '../../src/ecs/component';
import { defineSystem } from '../../src/ecs/system';
import { Query, Mut } from '../../src/ecs/query';
import { Commands } from '../../src/ecs/commands';
import { defineEvent, EventWriter } from '../../src/ecs/event';

export const Spark = defineComponent('FloodSpark', { heat: 0 });

/** Two fields, so a record is three doubles. */
export const Flare = defineEvent<{ heat: number; twice: number }>('FloodFlare', { heat: 0, twice: 0 });

/**
 * @compiled
 */
export const floodSystem = defineSystem(
    [Query(Mut(Spark)), EventWriter(Flare), Commands()],
    (query, out, cmds) => {
        for (const [e, s] of query) {
            s.heat = s.heat - 1;
            out.send({ heat: s.heat, twice: s.heat * 2 });
            out.send({ heat: -s.heat, twice: 0 });
            if (s.heat <= 0) cmds.despawn(e);
        }
    },
    { name: 'FloodStep' },
);
