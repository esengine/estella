// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotRuntime.ts
 * @brief   The twins, the manifest's names and a layout arena the runner needs; component addresses come from
 *          AotDispatch.
 */

import type { AnyComponentDef } from '../component';
import type { World } from '../world';
import type { AotContext } from './AotContext';
import type { AotSystems, AotTwin } from './AotSystems';

/** Where the bytes are, in the memory the compiled code reads. */
export interface AotAddresses {
    /**
     * The named resource's bytes, ready for THIS call. A resource is a host
     * record with no address of its own, so an implementation mirrors it — and
     * doing that per call rather than per row is why it is one call.
     */
    resourceAt(name: string): number | undefined;
    /** Copy the mirror back, for a resource the system declared `ResMut`. */
    resourceWriteBack(name: string): void;
    /**
     * This frame's payloads of `event`, as rows: one per payload, each carrying
     * the address of a block laid out in `fields` order. Entity-less, because
     * an event is not carried by one.
     */
    payloadRows(event: string, fields: readonly string[]): readonly (readonly number[])[];
    /** Deliver one payload the compiled code appended, rebuilt from `fields`. */
    sendEvent(event: string, fields: readonly string[], values: readonly number[]): void;
    /** Start an event-payload scope on runtimes that share an allocator across nested calls. */
    beginPayloads?(): number;
    /** Hand back the blocks acquired by this invocation. */
    releasePayloads(from?: number): void;
    /** The definition a manifest's component NAME refers to in this world. */
    componentNamed(name: string): AnyComponentDef | undefined;
}

/**
 * One twin's frame, whoever lays the rows out.
 *
 * A wasm module shares the engine's memory, so they go HERE and the call takes
 * their address. A host loading a library has 64-bit addresses nothing here can
 * hold, so it packs them itself and takes only which system to run.
 */
export interface AotDispatcher {
    /**
     * True when dispatch consumed this invocation, including when its world retired.
     * False lets the interpreter run the system against the same live population.
     */
    run(twin: AotTwin): boolean;
}

/**
 * Installed by a shipping build, absent everywhere else. That absence is the
 * whole of the mode policy: with no twins there is nothing to dispatch to, so
 * the editor and dev builds need no flag and take no branch worth measuring.
 */
export interface AotRuntime {
    /** Retire dispatch and release its owned arenas/mirrors. Idempotent. */
    dispose?(): void;
    readonly systems: AotSystems;
    readonly addresses: AotAddresses;
    readonly ctx: AotContext;
    /**
     * How this runtime's twins are called, for the world that will call them.
     * The runtime decides, because it is what knows where the rows can live —
     * the runner asking would be the runner knowing which host it is on.
     */
    dispatcherFor(world: World): AotDispatcher;
}
