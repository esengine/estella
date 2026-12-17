// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    entryPlugins.ts
 * @brief   Optional-subsystem plugins an entry point installs, read by the app factory.
 *
 * Kept out of `webAppFactory`, which every SDK entry re-exports wholesale, so the
 * setter is not public API.
 */
import type { Plugin } from '../app/app';

const makers = new Map<string, () => Plugin>();

/**
 * Keyed by subsystem so a second registration replaces rather than adds: the
 * editor registers Spine both through `esengine/spine` and an entry's
 * `installOptionalPlugins()`.
 */
export function addEntryPlugin(id: string, make: () => Plugin): void {
    makers.set(id, make);
}

/** A fresh instance for an isolated app that needs only one optional subsystem. */
export function entryPlugin(id: string): Plugin | undefined {
    return makers.get(id)?.();
}

/** Fresh instances per app: a plugin carries per-app state once built. */
export function entryPlugins(): Plugin[] {
    return [...makers.values()].map((make) => make());
}
