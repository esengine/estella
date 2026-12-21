// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotSystems.ts
 * @brief   The compiled twins a build produced; the runner calls a twin if one is installed.
 * @details A module whose contract hash differs is refused: wrong offsets read other fields silently.
 */

import type { AnyComponentDef } from '../component';
import { engineAbiDigest, projectShapeDigest, type ShapeDigestInput } from './abiDigest';
import { eventFieldsOf } from '../event';
import { scriptStrings } from '../scriptStrings';
import { AOT_CALL_PREFIX, type AotCallSite } from './AotCalls';

/** One system's declaration, as the build wrote it beside the module. */
export interface AotSystemDecl {
    readonly name: string;
    readonly symbol: string;
    /** One entry per declared Query, in the order the system names them. */
    readonly queries: readonly (readonly { comp: string; mut: boolean }[])[];
    /** Per query, the components its rows must lack, as `Query(...).without(X)` says. Absent is none anywhere. */
    readonly queryWithout?: readonly (readonly string[])[];
    /** One per declared Res/ResMut. `mut` is what makes a host write the mirror
     *  back after the call — without it the write is silently dropped. */
    /** `strings`: the fields of `fields` that hold a string, as its `stringId`. */
    readonly resources: readonly { name: string; mut: boolean; fields?: readonly string[]; strings?: readonly string[] }[];
    /**
     * Event readers, and the query slot each one's payloads go into. `fields`
     * is the payload's layout, in the order the compiled code reads it — the
     * host flattens an object into exactly that order or the code reads a
     * different field.
     */
    readonly readers?: readonly { slot: number; event: string; fields: readonly string[] }[];
    /** Event writers, by the slot the appended record names. */
    readonly writers?: readonly { slot: number; event: string; fields: readonly string[] }[];
    /**
     * Whether the body appends a COMMAND record. From the body rather than the
     * declaration: taking `Commands()` and never despawning writes nothing.
     * Absent is a manifest older than this field — read it as `true`, because
     * the road that cannot flush them fails silently.
     */
    readonly commands?: boolean;
    /**
     * Whether a call may end in a TypeError (a helper reading a field of an array's missing element). Absent is a
     * manifest older than this field, whose compiler compiled no such system: read it as `false`.
     */
    readonly throws?: boolean;
}

/** What a compiled call threw: 1 a field of undefined read, 2 one written, 3 and 4 the same of null, 5 a typed array's length
 *  that is none and 6 elements set where they do not fit, and the field's name. */
export interface AotThrown {
    readonly kind: number;
    readonly field: string;
}

/** The error JS throws for the same read or write, so a compiled throw is the interpreted one. */
export function aotTypeError(thrown: AotThrown): TypeError | RangeError {
    if (thrown.kind > 4) return new RangeError(thrown.kind === 5 ? 'Invalid typed array length' : 'offset is out of bounds');
    const of = thrown.kind > 2 ? 'null' : 'undefined';
    return new TypeError(thrown.kind % 2 === 0
        ? `Cannot set properties of ${of} (setting '${thrown.field}')`
        : `Cannot read properties of ${of} (reading '${thrown.field}')`);
}

/**
 * What a road knows that the manifest cannot say for itself. Each answer comes
 * from the RUNTIME, never from the manifest: a manifest compared against itself
 * always agrees.
 */
export interface InstallOptions {
    /** The fields this runtime's copy of a resource has, in ITS order, or
     *  undefined when there is no such resource. */
    readonly resourceFields?: (name: string) => readonly string[] | undefined;
    /** The fields this runtime's copy of an event payload has, in ITS order.
     *  Undefined is "cannot say" — an event declared without a payload value. */
    readonly eventFields?: (name: string) => readonly string[] | undefined;
    /** `sizeof(es_addr_t)` where this module will run: 4 in a wasm module
     *  addressing the engine's memory by offset, 8 in a library the host
     *  loaded into its own process. */
    readonly addressBytes?: 4 | 8;
    /** Which declarations become twins. The handshake is still checked over the
     *  WHOLE manifest, because that is what the module is. Default: all. */
    readonly runs?: (name: string) => boolean;
    /** What the ARTIFACT says it was built as, or null where this road cannot
     *  ask it. Two builds over one engine and one project agree on both digests
     *  while declaring different queries, mut flags and event payloads. */
    readonly moduleContract?: string | null;
    /** Who takes a call's throw: the module's own exports (the web road), or the host that ran it (a loading
     *  host, through its bindings). Default: the module. */
    readonly thrownBy?: 'module' | 'host';
}

export interface AotManifest {
    /** The engine the module was built against (EHT offsets, resource shapes,
     *  struct sizes, address width). */
    readonly engineAbi: string;
    /** The project's own component shapes, scoped to the ones it names. */
    readonly projectShapes: string;
    /**
     * Which BUILD this sidecar belongs to. The artifact bakes the same number,
     * so the two can be asked the question neither digest above answers: are
     * these halves from one run? Optional only for a module built before it
     * existed, which a loader treats as unpaired rather than as paired.
     */
    readonly moduleContract?: string;
    readonly systems: readonly AotSystemDecl[];
    /**
     * The string literals the compiled code stores and compares, each as its
     * `stringId`. Registered before any system runs, so the text behind an id
     * a compiled system writes is known. Absent when there are none.
     */
    readonly strings?: readonly string[];
    /** The deferred calls the code records, by channel; see AotCalls. */
    readonly calls?: Readonly<Record<string, AotCallSite>>;
    /** The names a throw names, by the number es_thrown_field_id answers: the module holds no string of its own. */
    readonly throwNames?: readonly string[];
}

/** Compiled system artifacts for the engine heaps a package supports. @experimental */
export interface AotModuleConfig<Source = string> {
    module: Source;
    /** The same systems linked for a shared WebAssembly memory. */
    sharedModule?: Source;
    manifest: AotManifest;
}

/** A twin, resolved: its declaration and the function that runs it. */
export interface AotTwin {
    readonly decl: AotSystemDecl;
    readonly call: (ctx: number) => void;
    /** The components this system may write, for the Changed bookkeeping the
     *  compiled code cannot do — it never calls back. */
    readonly mutated: readonly (readonly AnyComponentDef[])[];
    /** For a system that may throw (`decl.throws`): what the last call threw, taken so the next starts clear. */
    readonly takeThrown?: () => AotThrown | null;
}

/**
 * The twins available to a world. Empty in the editor and in dev, which is why
 * dispatch needs no mode flag: there is simply nothing to find.
 */
export class AotSystems {
    private readonly byName = new Map<string, AotTwin>();
    private calls_ = 0;

    get size(): number {
        return this.byName.size;
    }

    /** The systems a module supplied twins for. Install is all-or-nothing. */
    names(): readonly string[] {
        return [...this.byName.keys()];
    }

    /**
     * How many times a twin has been called. Installed is not the same question
     * as ran: a differential cannot tell them apart, because the closure that
     * would have run produces the same numbers.
     */
    get calls(): number {
        return this.calls_;
    }

    /** Counted by the runner, which is the only thing that dispatches. */
    noteCall(): void {
        this.calls_++;
    }

    /** Install a module after checking its digests. `resolve` maps component names to this world's definitions. */
    install(
        manifest: AotManifest,
        exports: Readonly<Record<string, unknown>>,
        resolve: (name: string) => AnyComponentDef | undefined,
        opts: InstallOptions = {},
    ): void {
        const {
            resourceFields = () => [],
            eventFields = eventFieldsOf,
            addressBytes = 4,
            runs = () => true,
            moduleContract = null,
            thrownBy = 'module',
        } = opts;
        // Two questions with two fixes, so two answers rather than one that can
        // only say "something moved".
        const engine = engineAbiDigest(addressBytes);
        if (manifest.engineAbi !== engine) {
            throw new Error(
                `AOT module refused: built for engine ${manifest.engineAbi}, this is ${engine}. `
                + 'Rebuild the module against this engine — a wrong offset reads a different '
                + 'field rather than failing.');
        }
        if (moduleContract !== null && manifest.moduleContract !== moduleContract) {
            throw new Error(
                `AOT module refused: the module was built as ${moduleContract} and the manifest `
                + `beside it says ${manifest.moduleContract ?? '(nothing)'}. They are from `
                + 'different builds — the declarations this runtime reads are not the ones the '
                + 'module compiled. Rebuild both.');
        }
        const shapes = projectShapeDigest(scriptShapes(manifest, resolve, resourceFields, eventFields));
        if (manifest.projectShapes !== shapes) {
            throw new Error(
                `AOT module refused: built for components ${manifest.projectShapes}, this project `
                + `has ${shapes}. Rebuild the project — a component's fields moved under it.`);
        }
        // Last of the refusals and the only one that changes anything: pinning is
        // all or nothing, so a refused module leaves the table as it found it.
        const clash = scriptStrings.pin(manifest.strings ?? []);
        if (clash !== null) {
            throw new Error(`AOT module refused: its string ${JSON.stringify(clash)} has the id of `
                + 'another string this game already holds. Its systems stay interpreted.');
        }
        for (const decl of manifest.systems) {
            for (const r of decl.resources) {
                // A resource with no address is not a slow path: the ctx would
                // carry 0 and the compiled code would read whatever is there.
                if (!resourceFields(r.name)) {
                    throw new Error(`AOT module refused: '${decl.name}' reads resource `
                        + `'${r.name}', which this runtime does not have`);
                }
            }
            const call = exports[decl.symbol];
            if (typeof call !== 'function') {
                throw new Error(`AOT module refused: it declares '${decl.name}' but exports no `
                    + `'${decl.symbol}'`);
            }
            if (!runs(decl.name)) continue;
            const mutated = decl.queries.map((q) => q
                .filter((a) => a.mut)
                .map((a) => resolve(a.comp))
                .filter((c): c is AnyComponentDef => c !== undefined));
            const takeThrown = decl.throws && thrownBy === 'module' ? thrownReader(manifest, exports, decl.name) : undefined;
            this.byName.set(decl.name, {
                decl, mutated, call: call as (ctx: number) => void, ...(takeThrown ? { takeThrown } : {}),
            });
        }
    }

    get(name: string): AotTwin | undefined {
        return this.byName.get(name);
    }

    clear(): void {
        this.byName.clear();
    }
}

/** What reads a module's last throw: its kind and field number off the module, the name off the manifest. */
function thrownReader(manifest: AotManifest, exports: Readonly<Record<string, unknown>>, system: string): () => AotThrown | null {
    const take = exports['es_take_thrown'];
    const which = exports['es_thrown_field_id'];
    if (typeof take !== 'function' || typeof which !== 'function') {
        throw new Error(`AOT module refused: '${system}' may throw, and the module exports no es_take_thrown`);
    }
    const names = manifest.throwNames ?? [];
    return () => {
        const kind = (take as () => number)();
        if (!kind) return null;
        const at = (which as () => number)() >>> 0;
        return { kind, field: names[at] ?? `#${at}` };
    };
}

/** Every component a manifest's systems query, once each. */
export function queriedComponents(manifest: AotManifest): Set<string> {
    const out = new Set<string>();
    for (const decl of manifest.systems) for (const q of decl.queries) for (const a of q) out.add(a.comp);
    return out;
}

/**
 * The script-component shapes a manifest names, as this runtime has them. Engine
 * components are covered by the engine digest, from EHT's own table, so they are
 * skipped here rather than counted twice.
 */
function scriptShapes(
    manifest: AotManifest,
    resolve: (name: string) => AnyComponentDef | undefined,
    resourceFields: (name: string) => readonly string[] | undefined,
    eventFields: (name: string) => readonly string[] | undefined,
): ShapeDigestInput[] {
    const seen = new Set<string>();
    const out: ShapeDigestInput[] = [];
    for (const decl of manifest.systems) {
        // A resource the project declared is a project shape: its fields are
        // what the code reads at each offset, so a change has to refuse a
        // module built before it.
        for (const r of decl.resources) {
            if (!r.fields || seen.has(r.name)) continue;
            seen.add(r.name);
            // As the RUNTIME has it: the module baked in an order, and this is
            // what says whether that order is still the one here.
            out.push({ name: r.name, fields: [...(resourceFields(r.name) ?? [])] });
        }
        // A payload's field ORDER is what the compiled code baked in, and this
        // side reads it off the value `defineEvent` carries — never off the
        // manifest, which compared against itself always agrees.
        for (const ch of [...(decl.readers ?? []), ...(decl.writers ?? [])]) {
            // A deferred call's channel is no event of the project; its template
            // is in the module contract instead.
            if (seen.has(ch.event) || ch.event.startsWith(AOT_CALL_PREFIX)) continue;
            seen.add(ch.event);
            out.push({ name: ch.event, fields: [...(eventFields(ch.event) ?? [])] });
        }
        // A reader's slot IS that event, counted just above rather than resolved
        // here: both halves of a digest must range over the same set.
        const payloads = new Set((decl.readers ?? []).map((r) => r.slot));
        for (const [k, query] of decl.queries.entries()) {
            if (payloads.has(k)) continue;
            for (const arg of query) {
                if (seen.has(arg.comp)) continue;
                seen.add(arg.comp);
                const def = resolve(arg.comp);
                if (!def || def._builtin) continue;
                const shape = (def as { _default?: unknown })._default;
                if (shape === null || typeof shape !== 'object') continue;
                out.push({ name: arg.comp, fields: Object.keys(shape as object) });
            }
        }
    }
    return out;
}
