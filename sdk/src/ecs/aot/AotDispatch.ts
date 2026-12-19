// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotDispatch.ts
 * @brief   One compiled system call: pack rows, resolve resources, ready commands, apply the results.
 * @details This is the cost of a compiled system, so anything fixed is planned once per system.
 */

import { isBuiltinComponent, type AnyComponentDef } from '../component';
import { computeQueryCacheKey, type World, queryDepIds, feedsTransformComposition } from '../world';
import type { Entity } from '../../types';
import { CMD_DESPAWN, type AotCommand } from './AotContext';
import type { AotRuntime } from './AotRuntime';
import { aotTypeError, type AotThrown, type AotTwin } from './AotSystems';

/** No `With`/`Without` on a compiled query; the subset has no syntax for one. */
const NO_FILTERS: AnyComponentDef[] = [];
const NO_RECORDS: readonly { slot: number; fields: readonly number[] }[] = [];
/** What a query that named an unknown component matches. */
const EMPTY_ENTITIES: readonly Entity[] = [];
type PayloadRows = ReturnType<AotRuntime['addresses']['payloadRows']>;

/** What one declared Query needs, resolved once. */
interface QueryPlan {
    /** The components it names, in the order the rows must carry them. */
    readonly comps: AnyComponentDef[];
    /** The components a row must lack: the query's `without` filter. */
    readonly without: AnyComponentDef[];
    /** One address resolver per component, hoisted out of the row loop. */
    readonly resolvers: ((entity: Entity) => number | undefined)[];
    /** The components it may write AND something is watching — the only ones
     *  worth a `Changed` tick, since `recordChanged` would drop the rest. */
    readonly mutated: AnyComponentDef[];
    readonly key: string;
    readonly depIds: symbol[];
    /** `1 + comps.length`: the entity, then one address each. */
    readonly width: number;
    /** False when a name in the manifest is not a component of this world; such
     *  a query matches nothing rather than reading address zero. */
    readonly resolved: boolean;
    /** Set when this slot is an event READER: its rows are this frame's
     *  payloads, so they are rebuilt every call and never reused. */
    readonly reader: { readonly event: string; readonly fields: readonly string[] } | null;
}

interface Plan {
    readonly queries: QueryPlan[];
    /** Whether any slot is an event reader, so a call took payload blocks. */
    readonly reads: boolean;
    readonly resources: readonly { name: string; mut: boolean }[];
    /** Rows for every query, back to back, in query order. */
    scratch: Uint32Array;
    /** Rows written per query this call. */
    readonly counts: Uint32Array;
    /** Where each query's rows begin in `scratch`, in words. */
    readonly offsets: Uint32Array;
    /** How much of `scratch` this call filled. */
    rowWords: number;
    /** The entity array each query was packed from, by identity: the query cache
     *  returns the same one while its answer stands, and a different one the
     *  moment the set or the order changed. */
    readonly packedFrom: (readonly Entity[] | null)[];
    /** `World.layoutEpoch` when they were packed; null when it cannot be had. */
    packedAt: number | null;
}

/**
 * The compiled half of the scheduler: given a twin, run it against this world.
 *
 * One per installed runtime, holding one plan per twin — a system's shape is
 * fixed by the build that produced it, so nothing here is recomputed per frame.
 */
/** A component with no fields: a query filters on it and nothing reads it. */
function isTagDef(def: AnyComponentDef): boolean {
    const shape = (def as { _default?: unknown })._default;
    return typeof shape === 'object' && shape !== null && Object.keys(shape).length === 0;
}

/**
 * A TAG has no fields, so no bytes and no address — and a resolver answering
 * `undefined` would drop the whole row. Its slot is never read (the verifier
 * refuses a field read against a shape with none), so zero is a filler.
 */
function resolverFor(world: World, def: AnyComponentDef): (entity: Entity) => number | undefined {
    return isTagDef(def) ? () => 0 : world.addressResolver(def);
}

export class AotDispatch {
    private readonly plans = new Map<AotTwin, Plan>();
    private lifetime_: symbol | undefined;

    constructor(private readonly world: World, private readonly runtime: AotRuntime) {}

    run(twin: AotTwin): boolean {
        const lifetime = this.world.entityLifetime;
        if (this.lifetime_ !== lifetime) {
            this.plans.clear();
            this.lifetime_ = lifetime;
        }
        const plan = this.planFor_(twin);
        const writers = twin.decl.writers ?? [];
        let commands: AotCommand[];
        let events: typeof NO_RECORDS;
        let thrown: AotThrown | null = null;
        const payloadStart = plan.reads && this.runtime.addresses.beginPayloads
            ? this.runtime.addresses.beginPayloads() : undefined;
        try {
            const resources: number[] = [];
            for (const r of plan.resources) {
                if (this.world.entityLifetime !== lifetime) return true;
                const address = this.runtime.addresses.resourceAt(r.name);
                if (!address) return this.world.entityLifetime !== lifetime;
                resources.push(address);
            }
            if (this.world.entityLifetime !== lifetime) return true;
            // Resolve host values before component addresses. A resource getter or
            // event reader can grow a pool or change which entities match.
            const payloads: PayloadRows[] | undefined = plan.reads ? [] : undefined;
            if (payloads) {
                for (let i = 0; i < plan.queries.length; i++) {
                    const reader = plan.queries[i].reader;
                    if (!reader) continue;
                    payloads[i] = this.runtime.addresses.payloadRows(reader.event, reader.fields);
                    if (this.world.entityLifetime !== lifetime) return true;
                }
            }
            if (!this.packRows_(plan, this.world.layoutEpoch(), payloads)) {
                // Only the originating population may retry through the interpreter.
                return this.world.entityLifetime !== lifetime;
            }
            if (this.world.entityLifetime !== lifetime) return true;
            // By the SLOT a record names, not by the writer's place in the list:
            // a Commands parameter before a writer takes a channel slot too.
            const lengths: number[] = [];
            for (const wr of writers) lengths[wr.slot] = wr.fields.length;
            this.runtime.ctx.setRecordLengths(lengths);
            this.runtime.ctx.build(plan.scratch, plan.rowWords, plan.offsets, plan.counts, resources);
            twin.call(this.runtime.ctx.address);
            // Taken at once: another dispatch can run before this one is done, and would find it.
            thrown = twin.takeThrown ? twin.takeThrown() : null;
            this.runtime.systems.noteCall();
            // A host callback can dispatch another system into this same ABI buffer.
            commands = this.runtime.ctx.commands();
            events = writers.length > 0 ? this.runtime.ctx.events() : NO_RECORDS;
        } finally {
            if (plan.reads) this.runtime.addresses.releasePayloads(payloadStart);
        }

        this.settle_(plan, writers, events, commands, lifetime);
        // A call that threw is thrown after what it wrote is applied, as the runner flushes a closure's Commands
        // before its throw goes on.
        if (thrown) throw aotTypeError(thrown);
        return true;
    }

    /** What the call wrote, applied to the world: mirrors back, events sent, commands, Changed ticks (of every
     *  row the call was given: of one that threw, a superset of the rows it reached). */
    private settle_(plan: Plan, writers: NonNullable<AotTwin['decl']['writers']>, events: typeof NO_RECORDS,
        commands: readonly AotCommand[], lifetime: symbol): void {
        // A resource is a MIRROR: a `ResMut` write lands in the block and nowhere
        // else. Only the declared ones — copying a read-only mirror back would
        // overwrite what the engine wrote this frame with a pre-call snapshot.
        for (const r of plan.resources) {
            if (!r.mut) continue;
            if (this.world.entityLifetime !== lifetime) return;
            this.runtime.addresses.resourceWriteBack(r.name);
        }

        // What it sent. The compiled code appended numbers; the payload is rebuilt
        // from the same field list that flattened it.
        for (const rec of events) {
            if (this.world.entityLifetime !== lifetime) return;
            const decl = writers.find((wr) => wr.slot === rec.slot);
            if (decl) this.runtime.addresses.sendEvent(decl.event, decl.fields, rec.fields);
        }
        for (const cmd of commands) {
            if (this.world.entityLifetime !== lifetime) return;
            // Only despawn is in the v1 record set.
            if (cmd.kind === CMD_DESPAWN) this.world.despawn(cmd.a as unknown as Entity);
        }
        if (this.world.entityLifetime === lifetime) this.markChanged_(plan, lifetime);
    }

    /** Drop the plans; the next call rebuilds them. */
    reset(): void {
        this.plans.clear();
    }

    /**
     * Every row of every query, written into one block.
     *
     * Every matching row must be addressable. If one is not, the interpreter
     * runs the whole system; skipping it would silently lose authored work.
     */
    private packRows_(plan: Plan, epoch: number | null, eventRows?: readonly PayloadRows[]): boolean {
        // The whole table or none of it: one query's rows moving says nothing
        // about another's, but a repack is a walk of both and this way there is
        // one condition to reason about rather than one per query.
        let reuse = epoch !== null && epoch === plan.packedAt;
        const lists: (readonly Entity[])[] = [];
        for (let k = 0; k < plan.queries.length; k++) {
            const q = plan.queries[k];
            // A reader's rows are THIS frame's payloads. Nothing about the world's
            // layout says whether one was sent, so the epoch cannot vouch for them.
            if (q.reader) { reuse = false; lists.push(EMPTY_ENTITIES); continue; }
            const entities = q.resolved
                ? this.world.queryEntities(q.comps, NO_FILTERS, q.without, q.key, undefined, q.depIds)
                : EMPTY_ENTITIES;
            lists.push(entities);
            if (entities !== plan.packedFrom[k]) reuse = false;
        }
        if (reuse) return true;
        plan.packedAt = null;

        let at = 0;
        for (let k = 0; k < plan.queries.length; k++) {
            const q = plan.queries[k];
            plan.offsets[k] = at;
            plan.packedFrom[k] = lists[k]!;
            if (q.reader) {
                const payloads = eventRows![k];
                plan.scratch = grow(plan.scratch, at + payloads.length * q.width);
                for (let i = 0; i < payloads.length; i++) {
                    const row = payloads[i]!;
                    plan.scratch[at + i * q.width] = row[0]!;
                    plan.scratch[at + i * q.width + 1] = row[1]!;
                }
                plan.counts[k] = payloads.length;
                at += payloads.length * q.width;
                continue;
            }
            if (!q.resolved) {
                plan.counts[k] = 0;
                continue;
            }
            const entities = lists[k]!;
            plan.scratch = grow(plan.scratch, at + entities.length * q.width);
            const rows = plan.scratch;
            const width = q.width;
            const resolvers = q.resolvers;
            let n = 0;
            for (let i = 0; i < entities.length; i++) {
                const entity = entities[i];
                const write = at + n * width;
                let whole = true;
                for (let c = 0; c < resolvers.length; c++) {
                    const address = resolvers[c](entity);
                    if (address === undefined) { whole = false; break; }
                    rows[write + 1 + c] = address;
                }
                if (!whole) return false;
                rows[write] = entity as unknown as number;
                n++;
            }
            plan.counts[k] = n;
            at += n * width;
        }
        plan.rowWords = at;
        plan.packedAt = epoch;
        return true;
    }

    /**
     * The `Changed` ticks the compiled code could not record — it never calls
     * back. Asked once per component rather than per row: `recordChanged`
     * self-gates on the same answer, and on a hot path with nothing listening
     * that is a per-row cost spent for nothing.
     */
    private markChanged_(plan: Plan, lifetime: symbol): void {
        for (let k = 0; k < plan.queries.length; k++) {
            const q = plan.queries[k];
            const n = plan.counts[k];
            if (q.mutated.length === 0 || n === 0) continue;
            // NOT an observation, so it must not inherit `isChangeTracked`'s
            // opt-in: a server with no `Changed(Transform)` consumer would
            // otherwise move transforms nobody recomposes.
            const base = plan.offsets[k];
            for (const def of q.mutated) {
                if (this.world.isChangeTracked(def)) {
                    // Through the mutation seam: stamps the engine's copy too, and tells Changed() queries.
                    for (let i = 0; i < n; i++) {
                        this.world.markChanged(plan.scratch[base + i * q.width] as unknown as Entity, def);
                        if (def.assetFields?.length && this.world.entityLifetime !== lifetime) return;
                    }
                } else if (isBuiltinComponent(def)) {
                    // Nothing in script watches it, but the engine's readers of changes do (composition recomposes only the
                    // Transforms stamped since its last pass; the renderer keeps what it built for the rest).
                    for (let i = 0; i < n; i++) this.world.stampEngineWrite(plan.scratch[base + i * q.width] as unknown as Entity, def);
                }
            }
            for (const def of q.mutated) {
                if (feedsTransformComposition(def)) {
                    this.world.invalidateStampedTransforms();
                    break;
                }
            }
        }
    }

    private planFor_(twin: AotTwin): Plan {
        let plan = this.plans.get(twin);
        if (plan) return plan;
        const readers = new Map((twin.decl.readers ?? []).map((r) => [r.slot, r]));
        const queries = twin.decl.queries.map((args, k): QueryPlan => {
            const reader = readers.get(k);
            // A reader's slot declares no components: its width is the entity
            // word (always zero, nothing carries an event) and one payload
            // address, which is the shape `payloadRows` hands back.
            if (reader) {
                return {
                    comps: [], without: [], resolvers: [], mutated: [], key: '', depIds: [],
                    width: 2, resolved: true,
                    reader: { event: reader.event, fields: reader.fields },
                };
            }
            const comps: AnyComponentDef[] = [];
            for (const a of args) {
                const def = this.runtime.addresses.componentNamed(a.comp);
                if (def) comps.push(def);
            }
            const resolved = comps.length === args.length;
            // A component this runtime never registered is on no entity, so leaving it out excludes nothing it should.
            const without: AnyComponentDef[] = [];
            for (const name of twin.decl.queryWithout?.[k] ?? []) {
                const def = this.runtime.addresses.componentNamed(name);
                if (def) without.push(def);
            }
            return {
                comps,
                without,
                resolvers: comps.map((c) => resolverFor(this.world, c)),
                mutated: [...(twin.mutated[k] ?? [])],
                key: computeQueryCacheKey(comps, NO_FILTERS, without),
                depIds: queryDepIds(comps, NO_FILTERS, without),
                width: 1 + comps.length,
                resolved,
                reader: null,
            };
        });
        plan = {
            queries,
            reads: queries.some((q) => q.reader !== null),
            resources: twin.decl.resources,
            scratch: new Uint32Array(0),
            counts: new Uint32Array(queries.length),
            offsets: new Uint32Array(queries.length),
            rowWords: 0,
            packedFrom: queries.map(() => null),
            packedAt: null,
        };
        this.plans.set(twin, plan);
        return plan;
    }
}

/** At least `words` long, keeping what is already written. */
function grow(rows: Uint32Array, words: number): Uint32Array {
    if (rows.length >= words) return rows;
    const bigger = new Uint32Array(Math.max(words, rows.length * 2, 64));
    bigger.set(rows);
    return bigger;
}
