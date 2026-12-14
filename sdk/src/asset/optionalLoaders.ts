// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  optionalLoaders.ts — asset loaders an optional subsystem registers when its subpath is imported,
 * so projects without it do not carry its parser.
 */
import type { AssetLoader } from './AssetLoader';

const makers = new Map<string, () => AssetLoader<unknown>>();

/** Called by an optional subsystem's support module. */
export function addAssetLoader(id: string, make: () => AssetLoader<unknown>): void {
  makers.set(id, make);
}

/** Fresh instances per registry: a loader may hold per-registry state. */
export function optionalAssetLoaders(): Array<AssetLoader<unknown>> {
  return [...makers.values()].map((make) => make());
}
