// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    executorCapabilities.ts
 * @brief   What each execution road can carry out of a call, against what a system needs.
 * @details Events and despawn commands are not carried by every road, and fail silently where not.
 */
import type { AotSystemDecl } from './AotSystems';

/** The parts of a call a road may not be able to carry. */
export interface AotExecutorCapabilities {
    /** Payloads delivered INTO a call, as a query slot of event rows. */
    readonly eventRead: boolean;
    /** Payloads appended BY a call, which the host has to deliver after it. */
    readonly eventWrite: boolean;
    /** Command records appended by a call, which the host has to apply — to the
     *  same world the interpreter would have applied them to. */
    readonly commands: boolean;
    /** A TypeError a call ended in, which the host has to throw after applying what the call wrote. */
    readonly throws: boolean;
    /** Rows matched with a query's `without` filter, which the host packs. */
    readonly queryFilters: boolean;
}

/**
 * The wasm road: the module shares the engine's memory, so every table the ctx
 * carries has somewhere to live and `AotDispatch` drains all of them.
 */
export const WEB_AOT: AotExecutorCapabilities = {
    eventRead: true,
    eventWrite: true,
    commands: true,
    throws: true,
    queryFilters: true,
};

/**
 * The loading road: a host in its own process, packing its own rows. The SDK reports an event's payloads before a
 * run (`es_aot_payloads`); its event and command records (`es_aot_events`, `es_aot_commands`) and a throw
 * (`es_aot_thrown`) the host hands back after it.
 */
export const NATIVE_AOT: AotExecutorCapabilities = {
    eventRead: true,
    eventWrite: true,
    commands: true,
    throws: true,
    // The host packs its rows from the module's own query table, which names no filter.
    queryFilters: false,
};

/**
 * What a loading host carries, by the bindings it has. One without `es_aot_commands` applied records to its C++
 * Registry alone, half a despawn; one without `es_aot_thrown` cannot say a call threw; one without `es_aot_events`
 * and `es_aot_payloads` laid out no event table. Each gets no such system.
 */
export function nativeAotCapabilities(handsBackCommands: boolean, takesThrows: boolean, carriesEvents: boolean): AotExecutorCapabilities {
    return {
        eventRead: carriesEvents && NATIVE_AOT.eventRead,
        eventWrite: carriesEvents && NATIVE_AOT.eventWrite,
        commands: handsBackCommands && NATIVE_AOT.commands,
        throws: takesThrows && NATIVE_AOT.throws,
        queryFilters: NATIVE_AOT.queryFilters,
    };
}

/** What this system needs a road to carry, off what the build declared. */
export function requiredCapabilities(decl: AotSystemDecl): AotExecutorCapabilities {
    return {
        eventRead: (decl.readers?.length ?? 0) > 0,
        eventWrite: (decl.writers?.length ?? 0) > 0,
        // Absent means a manifest older than this field, and the road that
        // cannot flush them is the one that would crash quietly: assume the
        // system commands rather than assume it does not.
        commands: decl.commands ?? true,
        // Absent is a manifest from before compiled systems could throw.
        throws: decl.throws ?? false,
        queryFilters: decl.queryWithout?.some((w) => w.length > 0) ?? false,
    };
}

/** Every capability this system needs that the road does not have. */
export function missingCapabilities(
    decl: AotSystemDecl,
    road: AotExecutorCapabilities,
): (keyof AotExecutorCapabilities)[] {
    const need = requiredCapabilities(decl);
    return (Object.keys(need) as (keyof AotExecutorCapabilities)[])
        .filter((k) => need[k] && !road[k]);
}

/** What to say when a road leaves a system to the interpreter, in one place so
 *  both roads say it the same way. */
export function whyInterpreted(name: string, missing: readonly string[]): string {
    const what = missing.map((m) => SAID[m] ?? m).join(' and ');
    return `AOT: ${name} needs ${what}, which this host cannot hand compiled code `
        + '— the interpreter keeps it';
}

const SAID: Record<string, string> = {
    eventRead: 'to read events',
    eventWrite: 'to write events',
    commands: 'to append commands',
    throws: 'to throw a TypeError out of a call',
    queryFilters: 'a query with a without() filter',
};
