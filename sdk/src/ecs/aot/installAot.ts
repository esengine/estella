// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    installAot.ts
 * @brief   Instantiate a built wasm module against the engine's memory and hand the runner its twins.
 * @details A digest mismatch refuses rather than falling back to the interpreter.
 */

import { platformInstantiateWasm } from '../../platform';
import { getComponent } from '../component';
import type { AnyComponentDef } from '../component';
import type { World } from '../world';
import type { SystemRunner } from '../system';
import { WasmPoolMemory, type WasmHeap } from '../WasmPoolMemory';
import { AotContext } from './AotContext';
import { AotResources, declaredResourceLayouts, resourceFieldNames, type ResourceReader } from './AotResources';
import { AotEvents, type EventBusAccess } from './AotEvents';
import { AotSystems, queriedComponents, type AotManifest } from './AotSystems';
import type { AotAddresses, AotRuntime } from './AotRuntime';
import { AotDispatch } from './AotDispatch';
import { missingCapabilities, whyInterpreted, WEB_AOT } from './executorCapabilities';
import { log } from '../../util/logger';
import { disposeAll } from '../../util/disposeAll';
import { moduleStateOf } from './moduleState';
import { AOT_RANDOM_RESOURCE, newRandomState } from './randomState';
import { AotCalls } from './AotCalls';
import { giveModuleStack, moduleImports } from './moduleStack';
import type { CommandsInstance } from '../commands';

/**
 * The engine module a compiled system shares memory with. The Memory OBJECT,
 * which the module imports as `env.memory`: a HEAP view's buffer is an
 * ArrayBuffer and cannot be imported.
 */
export type AotHost = WasmHeap & { readonly memory: WebAssembly.Memory };

export interface InstallAotOptions {
    readonly world: World;
    readonly runner: SystemRunner;
    /** The engine's wasm module: its memory is the one the systems read. */
    readonly host: AotHost;
    /** What the build wrote beside the module. */
    readonly manifest: AotManifest;
    /** The module: a package-relative path, or its bytes. A path is the only
     *  form WeChat takes (WXWebAssembly cannot compile a buffer), so the
     *  platform seam is what instantiates rather than this. */
    readonly wasm: string | BufferSource;
    /** The live value of a named resource, for the mirror to copy in. */
    readonly resources: ResourceReader;
    /**
     * The fields this runtime's `name` has, in its own order, or undefined when
     * there is no such resource. Two questions at once, and both are asked at
     * install: whether it exists, and whether it still looks the way the module
     * was built against.
     */
    readonly resourceFields?: (name: string) => readonly string[] | undefined;
    /** The bus a manifest's event NAME refers to, for reading and for sending. */
    readonly events?: EventBusAccess;
    /** A fresh command queue on this world, for a deferred call made on Commands. */
    readonly commands?: () => CommandsInstance;
}

/**
 * Install the twins. Throws if the module disagrees with this engine or this
 * project, and the message says which. Select the allocation domain before the
 * world's first pooled component. Replacement may reuse that allocator; moving
 * existing rows to another domain would leave addresses behind, so it refuses.
 */
export async function installAot(opts: InstallAotOptions): Promise<AotRuntime> {
    const runtime = await prepareAot(opts);
    opts.runner.useAot(runtime);
    return runtime;
}

/**
 * Everything install does except hand the twins to a runner, because the two
 * halves have different deadlines: the pool memory has to be in place before the
 * world's first pooled component, and a runner may not exist until the first
 * frame. A caller holding the result attaches it when it does.
 */
/**
 * What the module says it was built as. Two exported functions rather than a
 * constant: a module sharing the engine's memory carries no data section.
 */
function moduleContractOf(exports: Readonly<Record<string, unknown>>): string | null {
    const lo = exports['es_module_contract_lo'];
    const hi = exports['es_module_contract_hi'];
    if (typeof lo !== 'function' || typeof hi !== 'function') return null;
    const half = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
    return half((hi as () => number)()) + half((lo as () => number)());
}

export async function prepareAot(opts: Omit<InstallAotOptions, 'runner'> & {
    /** Owner cancellation gate before selecting the world's allocation domain. */
    readonly beforeCommit?: () => void;
}): Promise<AotRuntime> {
    const memory = new WasmPoolMemory(opts.host);
    const installedModule = opts.world.getWasmModule();
    const installedRegistry = opts.world.getCppRegistry();
    const canAddress = (world: World): boolean => {
        const module = world.getWasmModule();
        if (module?.wasmMemory) return module.wasmMemory === opts.host.memory;
        return module === installedModule && (module !== null || world.getCppRegistry() === installedRegistry);
    };

    const { instance } = await platformInstantiateWasm(
        // The memory, and the engine's allocator and Number's toString, which a module holding strings or arrays imports.
        wasmSource(opts.wasm), { env: moduleImports(opts.host) });
    const exports = instance.exports as unknown as Record<string, unknown>;
    // A STANDALONE_WASM reactor runs its data setup here rather than at an entry
    // point, and the module has none.
    (exports['_initialize'] as (() => void) | undefined)?.();
    // Its C stack on the engine's heap: where its linker put it is the engine's own data. Let go of again if the install
    // goes no further (refused, cancelled, the memory changed).
    const stack = giveModuleStack(opts.host, exports);
    try {
        // A module's own `let`s are a resource the world does not hold: their
        // accessors are registered by name, by code the build appended to it.
        // And so is compiled `Math.random`'s state, one per installed module.
        const random = newRandomState();
        const readResource: ResourceReader = (name) =>
            (name === AOT_RANDOM_RESOURCE ? random : undefined) ?? moduleStateOf(name) ?? opts.resources(name);
        const systems = new AotSystems();
        // Through the same question the loading road asks, though this road answers
        // yes to all of it: a road that does not DECLARE what it carries is a road
        // outside the model, and the next capability to differ would find no gate.
        const takeable = new Map(opts.manifest.systems.map((decl) => {
            const missing = missingCapabilities(decl, WEB_AOT);
            if (missing.length > 0) log.info('runtime', whyInterpreted(decl.name, missing));
            return [decl.name, missing.length === 0];
        }));
        systems.install(opts.manifest, exports, componentNamed, {
            resourceFields: opts.resourceFields ?? (name => resourceFieldNames(readResource(name))),
            runs: (name) => takeable.get(name) ?? false,
            moduleContract: moduleContractOf(exports),
        });

        opts.beforeCommit?.();
        if (!canAddress(opts.world)) throw new Error('The engine memory changed while installing compiled systems');
        opts.world.useScriptPoolMemory(memory);
        opts.world.poolForCompiledCode(queriedComponents(opts.manifest));
        const resources = new AotResources(memory, readResource, declaredResourceLayouts(opts.manifest));
        const events = new AotEvents(memory, opts.events ?? (() => undefined));
        // A record buffer a system grew is the module's, let go by the module's allocator.
        const releaseRecords = exports['es_records_free'] as ((address: number) => void) | undefined;
        const ctx = new AotContext(memory, (address) => releaseRecords?.(address));
        let disposed = false;
        const runtime: AotRuntime = {
            dispose() {
                if (disposed) return;
                disposed = true;
                disposeAll([() => events.dispose(), () => resources.dispose(), () => ctx.dispose(), () => stack?.dispose()], action => action());
            },
            systems,
            addresses: worldAddresses(resources, events,
                new AotCalls(opts.manifest.calls ?? {}, readResource, componentNamed, opts.commands)),
            ctx,
            // This module shares the engine's memory, so the rows go there and the
            // call takes their address.
            dispatcherFor: (world) => {
                const dispatch = new AotDispatch(world, runtime);
                return { run: twin => !disposed && canAddress(world) && dispatch.run(twin) };
            },
        };
        return runtime;
    } catch (err) {
        stack?.dispose();
        throw err;
    }
}

/**
 * The module as the platform seam takes it. A view over a pooled buffer (what
 * node hands back for a file read) is a window onto other bytes, so it gives up
 * its own rather than the pool's.
 */
function wasmSource(wasm: string | BufferSource): string | ArrayBuffer {
    if (typeof wasm === 'string' || wasm instanceof ArrayBuffer) return wasm;
    return wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer;
}

/** What a manifest's component NAME means in this runtime. */
function componentNamed(name: string): AnyComponentDef | undefined {
    return getComponent(name);
}

/**
 * What the manifest's names mean here, and where a resource's mirror is. A
 * COMPONENT's address is not among them: `AotDispatch` takes a resolver from the
 * world once per system rather than asking per row.
 */
export function worldAddresses(resources: AotResources, payloads: AotEvents, calls?: AotCalls): AotAddresses {
    return {
        componentNamed,
        resourceAt: (name: string) => resources.addressOf(name),
        resourceWriteBack: (name: string) => resources.writeBack(name),
        payloadRows: (event, fields) => payloads.rowsFor(event, fields),
        // A deferred call's record is no event: it is the call, made now.
        sendEvent: (event, fields, values) => {
            if (calls?.has(event)) calls.make(event, values);
            else payloads.send(event, fields, values);
        },
        beginPayloads: () => payloads.beginCall(),
        releasePayloads: from => payloads.release(from),
    };
}
