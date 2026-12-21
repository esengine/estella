// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  aotDuties.mjs — what a road owes around one compiled call, declared.
 *
 * A twin replaces a closure, so everything the closure would have done to the
 * world has to be done by the road that took it. There are two roads and they
 * do not overlap in code at all — one packs rows into the engine's own memory,
 * the other tells a host in another process where they are — so a duty present
 * on one and absent on the other is not something a reader notices.
 *
 * Three were absent, and each was found by hand, months apart:
 *   - events, which faulted;
 *   - commands, where a despawn reached the C++ Registry and never the World,
 *     so the entity stayed in every query and its children kept rendering
 *     (the loading host now hands the records back for the World to apply);
 *   - the CALL COUNTER, which `App.compiledSystems` publishes to answer "did a
 *     twin ever actually run" — and which the loading road never incremented,
 *     so the instrument for spotting a silent fallback read 0 on the road whose
 *     fallback is by design.
 *
 * So the roads are clocked rather than read. Every effectful call each one makes
 * is named here, as a duty both perform or as one a CAPABILITY keeps off the
 * road that cannot (`sdk/src/ecs/aot/executorCapabilities.ts`). There is no
 * third answer: a duty a road neither performs nor refuses systems for is the
 * shape all three bugs had.
 *
 * And presence is not correctness. `resource-write-back` was implemented on both
 * roads and accounted for here while no source form existed that the two lowered
 * the same way, so every duty also names the DIFFERENTIAL that holds it against
 * the interpreter — per road, because a road that refuses a duty owes none.
 */

/**
 * `web` and `native` list the calls that PERFORM the duty on that road, or null
 * where the road does not perform it — and then `excusedBy` names the capability
 * that keeps such a system off it, which the checker holds against the model.
 *
 * `differential` and `owed` are keyed the same way: a road that performs a duty
 * owes either a differential holding it against the interpreter, or a sentence
 * saying nothing does.
 */
export const DUTIES = [
    {
        id: 'row-addresses',
        what: 'the rows a query walks are reachable by the call',
        // Different owners, same duty: the wasm module shares the engine's
        // memory so this side writes the table, and a loading host packs its own
        // and is told where the script pools are.
        web: ['runtime.addresses.componentNamed', 'runtime.ctx.build', 'plans.clear'],
        native: ['world.scriptSpanOf', 'bindings.scriptRows', 'world.addressResolver', 'world.hasPortableScriptAssetRefs', 'assetQueries_.clear'],
        differential: {
            web: [
                { path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.trace\[f\]/ },
                { path: 'sdk/tests/aot-row-cache.test.ts', probe: /rebinds builtin address resolvers when the registry changes/ },
            ],
            native: [
                { path: 'tools/verify-native-conformance.mjs', probe: /disagrees at frame/ },
                { path: 'sdk/tests/aot-native-install.test.ts', probe: /interprets every matching row with a portable asset ref/ },
                { path: 'sdk/tests/native-aot-ownership.test.ts', probe: /keeps the host-bound registry with its installed module/ },
            ],
        },
    },
    {
        id: 'query-filters',
        what: "a query's rows leave out what its without() names",
        web: ['world.queryEntities'],
        // The host packs its rows from the module's query table, which names no filter.
        native: null,
        excusedBy: 'queryFilters',
        differential: {
            web: [{ path: 'sdk/tests/aot-row-cache.test.ts', probe: /leave out an entity that has the component, and take it back when it goes/ }],
        },
    },
    {
        id: 'composition-stale',
        what: 'a compiled write to a transform input says the composition is stale',
        // Not behind `isChangeTracked`: with no Changed(Transform) consumer, transforms would move and nothing recompose.
        // Once per invocation. The web road stamps every row it wrote (changed-ticks), so its staleness is a stamped one.
        web: ['world.invalidateStampedTransforms'],
        native: ['world.invalidateTransformComposition'],
        differential: {
            web: [{
                path: 'sdk/tests/world-transform-authority.test.ts',
                probe: /no Changed consumer anywhere/,
            }],
            native: [{
                path: 'sdk/tests/world-transform-authority.test.ts',
                probe: /no Changed consumer anywhere/,
            }],
        },
    },
    {
        id: 'layout-vouched',
        what: 'an address is reused only while something says the rows have not moved',
        web: ['world.layoutEpoch'],
        native: ['world.layoutEpoch', 'world.scriptLayoutEpoch'],
        differential: {
            // `ConfCensus` queries the population a despawn empties, so a host
            // keeping last frame's table walks a slot nothing owns. Freezing the
            // epoch handed to it is red at frame 2: 45 against the author's 36.
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /about the resource/ }],
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /follows a relocated Transform pool with unchanged matching sprites and meshes/ }],
        },
    },
    {
        id: 'resource-in',
        what: 'a declared resource is at an address for exactly this call',
        web: ['runtime.addresses.resourceAt'],
        native: ['resources.addressOf', 'resources.bytesOf', 'bindings.resource'],
        // Jointly with the rows: `Res(Time)` is what moves them, so a resource
        // at the wrong address is a row that disagrees on frame 0.
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.trace\[f\]/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /disagrees at frame/ }],
        },
    },
    {
        id: 'resource-write-back',
        what: 'a ResMut the call wrote lands in the world, not only in the mirror',
        web: ['runtime.addresses.resourceWriteBack'],
        native: ['resources.writeBack'],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.resource\[f\]/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /about the resource/ }],
        },
    },
    {
        id: 'call',
        what: 'the compiled function runs',
        web: ['twin.call'],
        native: ['bindings.run'],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.trace\[f\]/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /disagrees at frame/ }],
        },
    },
    {
        id: 'call-counted',
        what: 'App.compiledSystems can tell a module that loaded from one that ran',
        web: ['runtime.systems.noteCall'],
        native: ['systems.noteCall'],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.calls/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /were dispatched to/ }],
        },
    },
    {
        id: 'changed-ticks',
        what: 'the Changed ticks the compiled code could not leave',
        // stampEngineWrite: the engine's own stamp for a row no script watches, which composition and the renderer read.
        web: ['world.isChangeTracked', 'world.markChanged', 'world.stampEngineWrite', 'world.queryEntities'],
        native: ['world.isChangeTracked', 'world.markChanged', 'world.queryEntities'],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.ticks\[f\]/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /changed row\(s\) at frame/ }],
        },
    },
    {
        id: 'event-payloads-in',
        what: "this frame's payloads reach a reader as rows",
        // The native road reports the payloads' offsets for its host to pack the reader's rows from.
        web: ['runtime.addresses.payloadRows'],
        native: ['addresses.payloadRows', 'bindings.payloads'],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.pop\[f\]/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /ConfAnnounce and ConfAbsorb, the systems that send and read an event/ }],
        },
    },
    {
        id: 'event-payloads-released',
        what: 'the payload blocks a call was given are handed back after it',
        web: ['runtime.addresses.beginPayloads', 'runtime.addresses.releasePayloads'],
        native: ['addresses.beginPayloads', 'addresses.releasePayloads'],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.pop\[f\]/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /ConfAnnounce and ConfAbsorb, the systems that send and read an event/ }],
        },
    },
    {
        id: 'event-records-sized',
        what: 'the record area is sized for the payloads a writer may append',
        // Natively the host's arena holds the records (AotHost.hpp CallArena), and they are read back with each
        // writer's length off the declaration: no call to name.
        web: ['runtime.ctx.setRecordLengths'],
        native: [],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.pop\[f\]/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /ConfAnnounce and ConfAbsorb, the systems that send and read an event/ }],
        },
    },
    {
        id: 'events-out',
        what: 'what the call appended is delivered as an event',
        web: ['runtime.ctx.events', 'runtime.addresses.sendEvent'],
        native: ['bindings.events', 'addresses.sendEvent'],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.pop\[f\]/ }],
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /ConfAnnounce and ConfAbsorb, the systems that send and read an event/ }],
        },
    },
    {
        id: 'commands-out',
        what: 'a command record reaches the world the interpreter would have used',
        // The native road since its host hands the records back (es_aot_commands); a host older than that
        // binding is given no system that commands (nativeAotCapabilities).
        web: ['runtime.ctx.commands', 'world.despawn'],
        native: ['bindings.commands', 'world.despawn'],
        differential: {
            web: [{ path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.pop\[f\]/ }],
            // ConfReap despawns, compiled, and the population is compared with the interpreter's every frame.
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /ConfReap, the system that despawns/ }],
        },
    },
    {
        id: 'throw-out',
        what: 'a TypeError the call ended in is thrown, after what it wrote is applied',
        // The native road where its host binds es_aot_thrown; an older host gets no system that may throw.
        web: ['twin.takeThrown'],
        native: ['bindings.thrown'],
        differential: {
            web: [
                { path: 'sdk/tests/aot-throwing-helpers.test.ts', probe: /throws what the interpreted system throws/ },
                { path: 'sdk/tests/aot-conformance.test.ts', probe: /twins\.throws\[f\]/ },
            ],
            // ConfProbe throws, compiled, and each frame's throw and the marks before it are compared.
            native: [{ path: 'tools/verify-native-conformance.mjs', probe: /ConfProbe, the system whose helper throws/ }],
        },
    },
];

/**
 * Calls that are a road's own bookkeeping rather than a duty to the world.
 *
 * Named one by one, not matched by a pattern: "it looked internal" is how a duty
 * hides. An entry nobody makes any more is a finding, the same way a stale
 * excuse is.
 */
export const BOOKKEEPING = {
    'assetQueries_.get': 'per-twin query declaration cache; no entity rows or resource receipts are held',
    'assetQueries_.set': 'refreshing query address resolvers when script layout metadata changes',
    'plans.get': 'the per-system plan cache, which only this road has',
    'plans.set': 'the per-system plan cache, which only this road has',
    'indexByName.get': "the host's index for a system name, resolved at install",
    'running_.has': 'so the "running compiled" line is said once per system',
    'running_.add': 'so the "running compiled" line is said once per system',
};

/** The two roads, and where each one's dispatcher lives. */
export const ROADS = [
    {
        id: 'web',
        path: 'sdk/src/ecs/aot/AotDispatch.ts',
        className: 'AotDispatch',
        capabilities: 'WEB_AOT',
    },
    {
        id: 'native',
        path: 'sdk/src/ecs/aot/installNativeAot.ts',
        className: 'NativeAotDispatch',
        capabilities: 'NATIVE_AOT',
    },
];

export const CAPABILITIES_AT = 'sdk/src/ecs/aot/executorCapabilities.ts';
