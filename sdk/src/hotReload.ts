// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hotReload.ts
 * @brief   State-preserving hot reload: collect a project bundle's re-registrations
 *          in isolation so the editor can decide hot-swap vs reload.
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
 * Loads the engine's modules a project bundle imports, before the bundle, and counts their components as the engine's. Loaded as the
 * bundle's dependency they would count as the project's, be cleared with them, and never be declared again by the cached module.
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
 * Run `register` (a project-bundle re-import) inside a throwaway {@link AppContext} and
 * return what it registered. The caller compares `fingerprint` with the live one to choose
 * hot-swap (unchanged: keep the World) or a full reload. Components are interned by name,
 * so the re-imported systems' queries resolve to the live storage.
 */
export async function probeRegistrations(register: () => Promise<void>): Promise<ProbedRegistrations> {
    const live = getDefaultContext();
    const probe = new AppContext();
    // The re-import re-runs only the project's registrations (the esengine module is
    // cached), so without the engine baseline the fingerprint could never match live.
    seedEngineComponents(probe.componentRegistry);
    setDefaultContext(probe);
    try {
        await register();
        return { fingerprint: getUserComponentFingerprint(), pending: probe.drainPendingSystems() };
    } finally {
        setDefaultContext(live);
    }
}
