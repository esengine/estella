// GENERATED from sdk/tests/fixtures/conformance-systems.ts — do not edit.
// The same systems, with the imports a PROJECT writes. Regenerate with
// ESTELLA_AOT_WRITE=1 pnpm --filter @estella/sdk test aot-conformance.
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    conformance-systems.ts
 * @brief   One source, read twice: as closures, and as the module the compiler
 *          makes of it.
 *
 * @details Imported by relative path rather than through `esengine`, because
 *          the same file has to be importable by the suite AND lowerable by the
 *          compiler — which matches `defineSystem` by name, not by where it
 *          came from.
 */
import { defineComponent, defineSystem, Query, Mut, defineEvent, EventReader, EventWriter, Commands, Res, ResMut, Time, defineResource } from 'esengine';

export const Mover = defineComponent('ConfMover', { x: 0, speed: 0, bounces: 0 });

/** A resource the compiled code WRITES. A ResMut lands in the mirror and
 *  nowhere else, so it is in the world only if the road copied it back. Its
 *  `label` is a string, in the block as its id and copied back as text. */
export const Tally = defineResource({ bounces: 0, frames: 0, census: 0, label: 'tally' }, 'ConfTally');

/** A second population, so the road that despawns never touches the rows the
 *  C++ harness models. */
export const Doomed = defineComponent('ConfDoomed', { ttl: 0 });

/** The payload is a VALUE, because a compiled system reads its layout. */
export const Bounced = defineEvent<{ amount: number }>('ConfBounced', { amount: 0 });

/**
 * @compiled
 */
export const driftSystem = defineSystem(
    [Query(Mut(Mover)), Res(Time)],
    (query, time) => {
        for (const [, m] of query) {
            m.x = m.x + m.speed * time.delta;
        }
    },
    { name: 'ConfDrift' },
);

/**
 * @compiled
 */
export const clampSystem = defineSystem(
    [Query(Mut(Mover))],
    (query) => {
        for (const [, m] of query) {
            if (m.x > 10) {
                m.x = 10;
                m.speed = -m.speed;
                m.bounces = m.bounces + 1;
            } else if (m.x < -10) {
                m.x = -10;
                m.speed = -m.speed;
                m.bounces = m.bounces + 1;
            }
        }
    },
    { name: 'ConfClamp' },
);

/**
 * Both spellings of a ResMut write: `.get()` hands back the resource object, which a write through changes, and
 * `.modify` does the same in a callback.
 *
 * @compiled
 */
export const tallySystem = defineSystem(
    [Query(Mover), ResMut(Tally)],
    (query, tally) => {
        const t = tally.get();
        t.frames = t.frames + 1;
        if (t.label === 'tally' && t.frames > 3) t.label = 'counted';
        else if (t.label === 'counted' && t.frames > 7) t.label = 'done';
        for (const [, m] of query) {
            tally.modify((t) => {
                t.bounces = t.bounces + m.bounces;
            });
        }
    },
    { name: 'ConfTally' },
);

/**
 * @compiled
 */
export const announceSystem = defineSystem(
    [Query(Mover), EventWriter(Bounced)],
    (query, out) => {
        for (const [, m] of query) {
            if (m.bounces > 0) out.send({ amount: 1 });
        }
    },
    { name: 'ConfAnnounce' },
);

/**
 * @compiled
 */
export const absorbSystem = defineSystem(
    [EventReader(Bounced), Query(Mut(Doomed))],
    (hits, query) => {
        for (const h of hits) {
            for (const [, d] of query) {
                d.ttl = d.ttl + h.amount;
            }
        }
    },
    { name: 'ConfAbsorb' },
);

/**
 * @compiled
 */
export const reapSystem = defineSystem(
    [Query(Mut(Doomed)), Commands()],
    (query, cmds) => {
        for (const [e, d] of query) {
            if (d.ttl >= 8) cmds.despawn(e);
        }
    },
    { name: 'ConfReap' },
);

/**
 * A compiled query over rows that LEAVE, which is the only way the cached row
 * table is ever invalidated. A road reusing last frame's addresses walks a slot
 * nothing owns any more and this number stops agreeing.
 *
 * @compiled
 */
export const censusSystem = defineSystem(
    [Query(Doomed), ResMut(Tally)],
    (query, tally) => {
        for (const [, d] of query) {
            tally.modify((t) => {
                t.census = t.census + d.ttl + 1;
            });
        }
    },
    { name: 'ConfCensus' },
);

/** What the probe writes, row by row, until its helper throws: what it wrote before the throw stays. */
export const Probe = defineResource({ marks: 0 }, 'ConfProbe');

interface Mark { at: number }

/** An element an array of objects may not have: reading its field throws JS's TypeError on some frames. */
function markAt(n: number): number {
    const marks: Mark[] = [{ at: 1 }, { at: 2 }];
    return marks[n % 7 === 0 ? 3 : 1]!.at;
}

/**
 * A system whose helper throws on some frames, part way through its rows. Every road throws the interpreter's
 * TypeError on the same frames, with the marks of the rows before it written back.
 *
 * @compiled
 */
export const probeSystem = defineSystem(
    [Query(Mover), ResMut(Probe), Res(Tally)],
    (query, probe, tally) => {
        let k = 0;
        for (const [, m] of query) {
            k = k + 1;
            probe.modify((p) => {
                p.marks = p.marks + m.bounces + markAt(tally.frames * 3 + k);
            });
        }
    },
    { name: 'ConfProbe' },
);

/** What the heap system leaves each frame: which mover weighed most, and the text it measured so far. */
export const Heap = defineResource({ heaviest: 0, chars: 0 }, 'ConfHeap');

interface Weighed { at: number; w: number }

/** A module constant table: nothing writes it, so the body reads a copy made at the start of each call. */
const WEIGHTS = [1, 3 | 4, 2];

/** Text a helper makes from a number, which the system measures. */
function caption(n: number): string {
    return n > 1 ? `many ${n}` : `one ${n}`;
}

/**
 * A system body on the heap: an array of objects it builds from its rows and lets go of by the end of the call, a
 * constant table, and a helper's string.
 *
 * @compiled
 */
export const heapSystem = defineSystem(
    [Query(Mover), ResMut(Heap)],
    (query, heap) => {
        const all: Weighed[] = [];
        let k = 0;
        for (const [, m] of query) {
            all.push({ at: k, w: Math.abs(m.x) * WEIGHTS[k % WEIGHTS.length]! });
            k = k + 1;
        }
        let best = 0;
        for (let i = 1; i < all.length; i++) if (all[i]!.w > all[best]!.w) best = i;
        const h = heap.get();
        h.heaviest = all.length > 0 ? all[best]!.at : -1;
        h.chars = h.chars + caption(all.length).length;
    },
    { name: 'ConfHeap' },
);
