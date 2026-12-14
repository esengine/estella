// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hotReload.ts
 * @brief   State-preserving hot-reload support (RC10 P3): collect a project bundle's
 *          re-registrations in isolation so the editor can decide hot-swap vs reload.
 */
import { AppContext, getDefaultContext, setDefaultContext, type PendingSystemEntry } from './ecs/context';
import { declareAsEngineComponentsAsync, getUserComponentFingerprint, seedEngineComponents } from './ecs/component';

/** The engine's own modules a project bundle imports (`esengine/gameplay`), read from its text. */
export function engineModulesOf(bundle: string): string[] {
    const found = new Set<string>();
    for (const [, name] of bundle.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["'](esengine\/[\w./-]+)["']/g)) found.add(name!);
    return [...found];
}

/**
 * Loads the engine's modules that a project bundle imports, before the bundle itself is evaluated, and counts the components they declare as the
 * engine's. Evaluated as a dependency of the bundle they were taken for the project's own: clearing the project's components took them away, and the
 * module, loaded once and for all, never declared them again. The second Play of a game then had no component of any module only its scripts import.
 * Call it each time, after the project's components are cleared. A module that cannot be loaded is left for the bundle to fail on.
 */
export async function loadEngineModulesOf(bundle: string, load: (module: string) => Promise<unknown>): Promise<void> {
    seedEngineComponents();
    await declareAsEngineComponentsAsync(async () => { await Promise.allSettled(engineModulesOf(bundle).map(load)); });
}

export interface ProbedRegistrations {
    /** Digest of the user component schemas the bundle declared (shape, not values). */
    fingerprint: string;
    /** The systems the bundle queued, to feed to {@link App.hotSwapSystems}. */
    pending: PendingSystemEntry[];
}

/**
 * Run `register` (a project-bundle re-import) inside a throwaway {@link AppContext}, so
 * its `defineComponent` / `addSystem` populate an isolated registry instead of the live
 * one — and return what it registered. The live context is always restored, even on
 * throw. The caller compares `fingerprint` to the live one (`getUserComponentFingerprint`
 * before calling) to choose hot-swap (unchanged → keep the World) vs full-reload, and
 * feeds `pending` to `App.hotSwapSystems`. Component identity is interned by name (see
 * component.ts), so the probe's component defs share the live `_id`s — the re-imported
 * systems' queries resolve to the live storage. See docs/REARCH_HOT_RELOAD.md.
 */
export async function probeRegistrations(register: () => Promise<void>): Promise<ProbedRegistrations> {
    const live = getDefaultContext();
    const probe = new AppContext();
    // The re-imported bundle only re-runs the PROJECT's registrations (the cached
    // esengine module does not), so seed the engine baseline first — otherwise the
    // probe fingerprint would omit every SDK component and never match live, so the
    // hot-swap fast path could never engage.
    seedEngineComponents(probe.componentRegistry);
    setDefaultContext(probe);
    try {
        await register();
        return { fingerprint: getUserComponentFingerprint(), pending: probe.drainPendingSystems() };
    } finally {
        setDefaultContext(live);
    }
}
