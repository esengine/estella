// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    installNativeAot.ts
 * @brief   AOT on a native host, which packs rows itself; this side supplies pool row locations and Changed ticks.
 * @details Refuses on a handshake mismatch, as the web road does.
 */

import { getComponent, isBuiltinComponent, type AnyComponentDef } from '../component';
import { log } from '../../util/logger';
import { type World, feedsTransformComposition } from '../world';
import type { SystemRunner } from '../system';
import { ENTITY_INDEX_MASK, type Entity } from '../../types';
import { WasmPoolMemory, type WasmHeap } from '../WasmPoolMemory';
import { AotSystems, aotTypeError, queriedComponents, type AotManifest, type AotThrown, type AotTwin } from './AotSystems';
import { AotResources, declaredResourceLayouts, resourceFieldNames, type ResourceReader } from './AotResources';
import type { AotDispatcher, AotRuntime } from './AotRuntime';
import { missingCapabilities, nativeAotCapabilities, whyInterpreted } from './executorCapabilities';
import { CMD_DESPAWN, readCommands, readEvents } from './AotContext';
import { AotEvents, type EventBusAccess } from './AotEvents';
import { AotCalls } from './AotCalls';
import { worldAddresses } from './installAot';
import type { AotAddresses } from './AotRuntime';
import type { CommandsInstance } from '../commands';
import { disposeAll } from '../../util/disposeAll';
import { moduleStateOf } from './moduleState';
import { AOT_RANDOM_RESOURCE, newRandomState } from './randomState';

/** `sizeof(es_addr_t)` where a loaded library runs. */
const NATIVE_ADDRESS_BYTES = 8;

/** The `es_aot_*` surface, as one object so a test can stand in for the host. */
export interface NativeAotBindings {
    /** Shared native dispatcher ownership across freshly created wrappers. */
    readonly runtimeIdentity?: object;
    install(path: string): number;
    /** Candidate contract validation before the live module is replaced. */
    installChecked?(path: string, expectedContract: string): number;
    index(name: string): number;
    bound(index: number): boolean;
    scriptRows(name: string, sparseOffset: number, sparseCount: number,
        rowsOffset: number, stride: number, indexMask: number,
        ownersOffset: number, ownerCount: number): boolean;
    resource(name: string, offset: number, bytes: number): boolean;
    /** Runs one system: -1 where the host cannot bind it this frame (the interpreter keeps it), else how many
     *  command records the call appended, which `commands` hands over. An older host answered the records it
     *  did not know, having applied the rest itself, and binds no `commands`. */
    run(index: number, scriptEpoch: number): number;
    /** The command records the last run appended, CMD_WORDS u32 each, for the SDK's world to apply. Absent on a
     *  host older than it, which applied them to its own Registry: such a host is given no system that commands. */
    commands?(): ArrayBuffer | undefined;
    /** What the last run threw: kind * 2^32 + the field's number in the manifest's throwNames, or 0. Absent on a
     *  host older than it, which is given no system that may throw. */
    thrown?(): number;
    /** The event records the last run appended, as doubles (per record its writer slot, then its fields). */
    events?(): ArrayBuffer | undefined;
    /** Where the next run reads an event's payloads: heap offsets, each block `bytes` long. Absent with `events`
     *  on a host older than both, which is given no system that reads or writes events. */
    payloads?(event: string, offsets: Uint32Array, bytes: number): boolean;
    reset(): void;
    /** Which BUILD the module is, or '' where the host cannot say — an older
     *  runtime template, which is unpaired and not paired. */
    contract?(): string;
}

const nativeOwners = new WeakMap<object, { retire(): void }>();

export interface InstallNativeAotOptions {
    readonly world: World;
    readonly runner: SystemRunner;
    /** Absolute path to the module the package staged. */
    readonly modulePath: string;
    /** What the build wrote beside it — the names and shapes, checked here. */
    readonly manifest: AotManifest;
    /** The host's linear heap: what a pool allocates from, so an offset means
     *  the same thing on both sides of the boundary. */
    readonly heap: WasmHeap;
    /** This world's resource values, for the mirror a call reads them from. */
    readonly resources?: ResourceReader;
    /** This world's event buses, by event name: what a compiled reader is fed and a writer sends to. */
    readonly events?: EventBusAccess;
    /** A Commands for a deferred call the compiled code records, as the web road has. */
    readonly commands?: () => CommandsInstance;
    /** The host calls, for a test to stand in for. Absent ⇒ read off globalThis. */
    readonly bindings?: NativeAotBindings;
}

/**
 * The mask a sparse table is addressed by — the SDK's own, imported rather than
 * spelled again. It was spelled again here, as a 20-bit mask against the real
 * 22-bit one, which aliased every entity above index 2^20 onto another row.
 */
const SPARSE_INDEX_MASK = ENTITY_INDEX_MASK;


/** Read the `es_aot_*` globals a native host bound, or null where it bound none. */
export function nativeAotBindings(
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): NativeAotBindings | null {
    const fn = (name: string): ((...args: never[]) => unknown) | null =>
        (typeof scope[name] === 'function' ? scope[name] as (...args: never[]) => unknown : null);
    const install = fn('es_aot_install');
    const checked = fn('es_aot_install_checked');
    const run = fn('es_aot_run');
    if (install === null || run === null) return null;
    const call = <T>(name: string, fallback: T) => (...args: unknown[]): T => {
        const f = fn(name);
        return f === null ? fallback : (f as (...a: unknown[]) => T)(...args);
    };
    return {
        runtimeIdentity: install,
        install: (path) => (install as (p: string) => number)(path),
        ...(checked === null ? {} : { installChecked: (path: string, expected: string) =>
            (checked as (p: string, e: string) => number)(path, expected) }),
        index: call<number>('es_aot_index', -1),
        bound: call<boolean>('es_aot_bound', false),
        scriptRows: call<boolean>('es_aot_script_rows', false),
        resource: call<boolean>('es_aot_resource', false),
        run: (index, scriptEpoch) =>
            (run as (i: number, e: number) => number)(index, scriptEpoch),
        reset: call<void>('es_aot_reset', undefined as void),
        ...(fn('es_aot_commands') === null ? {} : { commands: () => (fn('es_aot_commands') as () => ArrayBuffer | undefined)() }),
        ...(fn('es_aot_thrown') === null ? {} : { thrown: () => (fn('es_aot_thrown') as () => number)() }),
        ...(fn('es_aot_events') === null ? {} : { events: () => (fn('es_aot_events') as () => ArrayBuffer | undefined)() }),
        ...(fn('es_aot_payloads') === null ? {} : { payloads: (event: string, offsets: Uint32Array, bytes: number) =>
            (fn('es_aot_payloads') as (e: string, o: Uint32Array, b: number) => boolean)(event, offsets, bytes) }),
        contract: call<string>('es_aot_contract', ''),
    };
}

/**
 * Install a module and hand the runner its twins, or null where this host has
 * no `es_aot_*` at all — which is every host but a native one.
 */
export function installNativeAot(opts: InstallNativeAotOptions): AotRuntime | null {
    const installedRegistry = opts.world.getCppRegistry();
    const installedModule = opts.world.getWasmModule();
    const bindings = opts.bindings ?? nativeAotBindings();
    if (bindings === null) return null;

    const systems = new AotSystems();
    const exports: Record<string, unknown> = {};
    for (const decl of opts.manifest.systems) {
        exports[decl.symbol] = () => {
            throw new Error(`AOT: ${decl.name} is the host's to call, not this runtime's`);
        };
    }
    // A module's own `let`s are a resource the world does not hold: their
    // accessors are registered by name, by code the build appended to it.
    // And so is compiled `Math.random`'s state, one per installed module.
    const random = newRandomState();
    const readResource: ResourceReader = (name) =>
        (name === AOT_RANDOM_RESOURCE ? random : undefined) ?? moduleStateOf(name) ?? opts.resources?.(name);
    const resourceFields = (name: string) => resourceFieldNames(readResource(name));
    // Reject runtime shape/ABI mismatches before the host changes its module.
    systems.install(opts.manifest, exports, getComponent, {
        addressBytes: NATIVE_ADDRESS_BYTES, runs: () => false, resourceFields, thrownBy: 'host',
    });

    // Before the first pooled component exists: a pool cannot move to other
    // memory once it has rows, and the host addresses only this heap.
    const memory = new WasmPoolMemory(opts.heap);
    opts.world.useScriptPoolMemory(memory, true);

    const count = bindings.installChecked
        ? bindings.installChecked(opts.modulePath, opts.manifest.moduleContract ?? '')
        : bindings.install(opts.modulePath);
    if (count < 0) return null;

    const identity = bindings.runtimeIdentity ?? bindings;
    const previous = nativeOwners.get(identity);
    const lease = { retire: () => {} };
    nativeOwners.set(identity, lease);
    const ownsHost = () => nativeOwners.get(identity) === lease;
    try { previous?.retire(); }
    catch (error) { log.warn('runtime', 'Native compiled runtime retirement error', error); }

    try {
        opts.world.useScriptPoolMemory(memory);
        opts.world.poolForCompiledCode(queriedComponents(opts.manifest));

        // The index the scheduler keeps. Whether the host can BIND one is settled at
        // the first run instead: a script pool does not exist until an entity has
        // that component, and until then the interpreter keeps the system.
        const byName = new Map<string, number>();
        for (const decl of opts.manifest.systems) {
            const missing = missingCapabilities(decl, nativeAotCapabilities(bindings.commands !== undefined,
                bindings.thrown !== undefined, bindings.events !== undefined && bindings.payloads !== undefined));
            if (missing.length > 0) {
                log.info('runtime', whyInterpreted(decl.name, missing));
                continue;
            }
            const at = bindings.index(decl.name);
            if (at >= 0) byName.set(decl.name, at);
        }

        // Handshake the whole manifest at the loading address width; the host owns the function pointers and artifact.
        const paired = bindings.contract?.() ?? '';
        systems.install(opts.manifest, exports, (name) => getComponent(name), {
            addressBytes: NATIVE_ADDRESS_BYTES,
            thrownBy: 'host',
            runs: (name) => byName.has(name),
            moduleContract: paired === '' ? null : paired,
            // From the RUNTIME's own copy. The default answers "no fields" for every
            // resource, so this road's handshake could not see a project resource at
            // all and the mirror was laid out from the manifest alone.
            resourceFields,
        });

        // Every script component any twin names, so one epoch change re-reports all
        // of them rather than whichever twin happened to run first.
        const pooled = new Set<string>();
        for (const decl of opts.manifest.systems) {
            for (const query of decl.queries) for (const arg of query) pooled.add(arg.comp);
        }
        // The resources, mirrored into the same heap the pools use. A resource has no
        // address of its own until something writes one down, and doing that per call
        // is what the contract promises — the address is good for one call.
        const resources = new AotResources(memory, readResource,
            declaredResourceLayouts(opts.manifest));
        // The payloads a reader is fed, in the same heap, and what a writer's record becomes: an event, or the
        // deferred call it records. The web road's, as the web road has them.
        const events = new AotEvents(memory, opts.events ?? (() => undefined));
        const addresses = worldAddresses(resources, events,
            new AotCalls(opts.manifest.calls ?? {}, readResource, (name) => getComponent(name), opts.commands));

        let disposed = false;
        const runtime: AotRuntime = {
            dispose() {
                if (disposed) return;
                disposed = true;
                systems.clear();
                const current = ownsHost();
                if (current) nativeOwners.delete(identity);
                disposeAll([() => { if (current) bindings.reset(); }, () => events.dispose(), () => resources.dispose()],
                    action => action());
            },
            systems,
            addresses,
            ctx: null as unknown as AotRuntime['ctx'],
            dispatcherFor: (world) => {
                const dispatch = new NativeAotDispatch(world, bindings, byName, pooled, resources, systems,
                    opts.manifest.throwNames ?? [], addresses);
                // The host's run(index, epoch) always addresses the registry it installed against.
                return { run: twin => !disposed && world.getCppRegistry() === installedRegistry
                    && world.getWasmModule() === installedModule && dispatch.run(twin) };
            },
        };
        lease.retire = () => runtime.dispose?.();
        if (!ownsHost()) {
            runtime.dispose?.();
            throw new Error('Native compiled installation was superseded during preparation');
        }
        opts.runner.useAot(runtime);
        return runtime;
    } catch (error) {
        try { lease.retire(); } catch (releaseError) { log.warn('runtime', 'Native compiled cleanup error', releaseError); }
        if (ownsHost()) {
            nativeOwners.delete(identity);
            try { bindings.reset(); } catch (resetError) { log.warn('runtime', 'Native compiled reset error', resetError); }
        }
        throw error;
    }
}

/**
 * One twin's frame on a host that packs its own rows.
 *
 * Two things happen here and nothing else: the pools are re-reported when they
 * may have moved, and the Changed ticks are marked. The call itself is one
 * number crossing the boundary.
 */
class NativeAotDispatch implements AotDispatcher {
    private lifetime_: symbol | undefined;
    /** The epoch the pools were last reported at. Null means never. */
    private reportedAt_: number | null | undefined = undefined;
    /** Systems the host has taken at least once, so it is said once. */
    private readonly running_ = new Set<string>();
    private readonly assetQueries_ = new Map<AotTwin, {
        comps: AnyComponentDef[];
        scripts: AnyComponentDef[];
        addresses: ((entity: Entity) => number | undefined)[];
    }[]>();

    constructor(
        private readonly world: World,
        private readonly bindings: NativeAotBindings,
        private readonly indexByName: ReadonlyMap<string, number>,
        private readonly pooled: ReadonlySet<string>,
        private readonly resources: AotResources,
        private readonly systems: AotSystems,
        /** The names a throw names, by the number the host reports. */
        private readonly throwNames: readonly string[],
        /** Event payloads in, records out: the web road's services. */
        private readonly addresses: AotAddresses,
    ) {}

    run(twin: AotTwin): boolean {
        const at = this.indexByName.get(twin.decl.name);
        if (at === undefined) return false;
        const lifetime = this.world.entityLifetime;
        if (this.lifetime_ !== lifetime) {
            this.lifetime_ = lifetime;
            this.reportedAt_ = undefined;
            this.assetQueries_.clear();
        }
        // Mirroring a resource can run project code. Publish component spans
        // and check whether rows are addressable after those callbacks return.
        if (!this.reportResources_(twin, lifetime)) return this.world.entityLifetime !== lifetime;
        if (this.world.entityLifetime !== lifetime) return true;
        // A portable reference lives beside its numeric pool until resolved.
        // The host only sees numeric memory, so never let it run a partial
        // query while the interpreter can still see the authored string.
        let queries = this.assetQueries_.get(twin);
        if (!queries) {
            queries = twin.decl.queries.map(query => {
                const comps = query.map(arg => getComponent(arg.comp))
                    .filter((def): def is AnyComponentDef => def !== undefined);
                const scripts = comps.filter(def => !isBuiltinComponent(def));
                return { comps, scripts, addresses: scripts.map(def => this.world.addressResolver(def)) };
            });
            this.assetQueries_.set(twin, queries);
        }
        for (const query of queries) {
            if (!query.scripts.some(def => this.world.hasPortableScriptAssetRefs(def))) continue;
            for (const entity of this.world.queryEntities(query.comps)) {
                for (let i = 0; i < query.scripts.length; i++) {
                    if (query.addresses[i](entity) === undefined) return false;
                }
            }
        }
        this.reportPools_(lifetime);
        if (this.world.entityLifetime !== lifetime) return true;
        // This frame's payloads for each event it reads, where the host packs its reader rows from; held until the
        // run is over.
        const readers = twin.decl.readers ?? [];
        const payloadsFrom = readers.length > 0 && this.addresses.beginPayloads ? this.addresses.beginPayloads() : undefined;
        let appended: number;
        try {
            for (const reader of readers) {
                const rows = this.addresses.payloadRows(reader.event, reader.fields);
                if (this.world.entityLifetime !== lifetime) return true;
                const offsets = Uint32Array.from(rows, (row) => row[1]!);
                if (this.bindings.payloads
                    && !this.bindings.payloads(reader.event, offsets, AotEvents.payloadBytes(reader.fields))) return false;
            }
            // The layout epoch, so the host can reuse its row table. Negative: something is still unnameable, so
            // interpret this frame.
            appended = this.bindings.run(at, this.world.scriptLayoutEpoch());
        } finally {
            if (readers.length > 0) this.addresses.releasePayloads(payloadsFrom);
        }
        if (appended < 0) return this.world.entityLifetime !== lifetime;
        // Taken at once, as on the web road: the next run would replace it.
        const thrown = twin.decl.throws && this.bindings.thrown ? this.thrownOf_(this.bindings.thrown()) : null;
        // The counter `App.compiledSystems` reports to say installed is not RAN.
        // It was web-only, so on the road whose fallback is by design the
        // instrument for spotting one answered 0 every frame.
        this.systems.noteCall();
        // Once, the first time the host takes it. "Installed" says a module
        // loaded; this says a system is actually running as machine code, and
        // the two are different frames when a pool has to exist first.
        if (!this.running_.has(twin.decl.name)) {
            this.running_.add(twin.decl.name);
            log.info('runtime', `AOT: ${twin.decl.name} is running compiled`);
        }
        this.writeBackResources_(twin, lifetime);
        // What it commanded, applied to this World as the interpreter's Commands would, after the call and the
        // mirrors as on the web road: a despawn invalidates the rows the call read.
        const records = appended > 0 && this.bindings.commands ? this.bindings.commands() : undefined;
        // What it sent, rebuilt from each writer's fields, as on the web road: before the commands it issued.
        const writers = twin.decl.writers ?? [];
        const sent = writers.length > 0 && this.bindings.events ? this.bindings.events() : undefined;
        if (sent) {
            const lengths: number[] = [];
            for (const w of writers) lengths[w.slot] = w.fields.length + 1;
            for (const rec of readEvents(new Float64Array(sent), sent.byteLength / 8, (slot) => lengths[slot] ?? 1)) {
                if (this.world.entityLifetime !== lifetime) break;
                const decl = writers.find((w) => w.slot === rec.slot);
                if (decl) this.addresses.sendEvent(decl.event, decl.fields, rec.fields);
            }
        }
        this.settle_(twin, records ? readCommands(new Uint32Array(records), 0, appended) : [], lifetime);
        // A run that threw is thrown after what it wrote is applied, as the runner flushes a closure's Commands
        // before its throw goes on.
        if (thrown) throw aotTypeError(thrown);
        return true;
    }

    /** The host's kind * 2^32 + field number, as the throw it names. */
    private thrownOf_(word: number): AotThrown | null {
        const kind = Math.floor(word / 4294967296);
        if (kind === 0) return null;
        const at = word - kind * 4294967296;
        return { kind, field: this.throwNames[at] ?? `#${at}` };
    }

    /** What the run commanded, then the Changed ticks (of every row it was given: of one that threw, a superset). */
    private settle_(twin: AotTwin, commands: readonly { kind: number; a: number }[], lifetime: symbol): void {
        for (const cmd of commands) {
            if (this.world.entityLifetime !== lifetime) return;
            // Only despawn is in the v1 record set.
            if (cmd.kind === CMD_DESPAWN) this.world.despawn(cmd.a as unknown as Entity);
        }
        if (this.world.entityLifetime === lifetime) this.markChanged_(twin, lifetime);
    }

    /** Mirror each declared resource into the heap and say where it landed. */
    private reportResources_(twin: AotTwin, lifetime: symbol): boolean {
        for (const res of twin.decl.resources) {
            if (this.world.entityLifetime !== lifetime) return false;
            const at = this.resources.addressOf(res.name);
            if (!at || this.world.entityLifetime !== lifetime) return false;
            if (!this.bindings.resource(res.name, at, this.resources.bytesOf(res.name))) return false;
        }
        return true;
    }

    /** A `ResMut` the compiled code wrote is in the mirror, not in the world. */
    private writeBackResources_(twin: AotTwin, lifetime: symbol): void {
        for (const res of twin.decl.resources) {
            if (this.world.entityLifetime !== lifetime) return;
            if (res.mut) this.resources.writeBack(res.name);
        }
    }

    /**
     * Tell the host where each script component's rows are NOW.
     *
     * Keyed on the layout epoch, which is what the engine and the pools both
     * bump when anything moved. Null means nobody could say, and then the answer
     * has to be "assume they moved" — the same rule the row cache follows.
     */
    private reportPools_(lifetime: symbol): void {
        const epoch = this.world.layoutEpoch();
        if (epoch !== null && epoch === this.reportedAt_) return;
        this.reportedAt_ = epoch;
        for (const name of this.pooled) {
            if (this.world.entityLifetime !== lifetime) return;
            const def = getComponent(name);
            if (def === undefined || isBuiltinComponent(def)) continue;
            const span = this.world.scriptSpanOf(def);
            if (span === undefined) {
                this.bindings.scriptRows(name, 0, 0, 0, 0, SPARSE_INDEX_MASK, 0, 0);
                continue;
            }
            this.bindings.scriptRows(name, span.sparse, span.sparseCount,
                span.rows, span.stride, SPARSE_INDEX_MASK, span.owners, span.ownerCount);
        }
    }

    /**
     * The ticks the compiled code could not leave. The matched set is walked
     * here rather than carried back: it is the same set — every component
     * present — and a query is cheaper than marshalling the rows. Only when
     * something watches, because that walk is the whole cost.
     */
    private markChanged_(twin: AotTwin, lifetime: symbol): void {
        for (let k = 0; k < twin.decl.queries.length; k++) {
            // Before the tracking filter below: composition staleness is not an
            // observation and must not inherit its opt-in.
            for (const def of twin.mutated[k] ?? []) {
                if (feedsTransformComposition(def)) {
                    this.world.invalidateTransformComposition();
                    break;
                }
            }
            const mutated = (twin.mutated[k] ?? []).filter((def) => this.world.isChangeTracked(def));
            if (mutated.length === 0) continue;
            const comps = twin.decl.queries[k]!
                .map((arg) => getComponent(arg.comp))
                .filter((def): def is AnyComponentDef => def !== undefined);
            for (const entity of this.world.queryEntities(comps)) {
                for (const def of mutated) {
                    this.world.markChanged(entity as Entity, def);
                    if (def.assetFields?.length && this.world.entityLifetime !== lifetime) return;
                }
            }
        }
    }
}
