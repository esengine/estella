// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    resolveAssetKey.ts
 * @brief   Maps a component's authored ref to the key its data asset is registered under.
 * @details Resolver then Catalog, as loading does; code-registered names fall back to the raw value.
 */

import type { AssetsData } from './AssetPlugin';

/** Resolve an authored asset ref to its runtime-store key (or the ref itself). */
export function resolveAssetKey(assets: AssetsData | null | undefined, ref: string): string {
    return assets ? assets.resolveLoadPath(ref) : ref;
}
