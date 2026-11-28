// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { AssetEntry, AssetIndex } from './assetDb';

export const TILE_DOCUMENT = /\.(?:tmj|tmx|tsj|estileset)$/i;

/** Fixed grids and per-tile images use the source pixels before any texture cooking. */
export function wholeTileImageIds(
  byUuid: ReadonlyMap<string, AssetEntry>, deps: AssetIndex['deps'], documents: Iterable<string> = byUuid.keys(),
): Set<string> {
  const images = new Set<string>();
  for (const uuid of documents) {
    const asset = byUuid.get(uuid);
    if (!asset || !TILE_DOCUMENT.test(asset.path)) continue;
    for (const dep of deps[uuid] ?? []) {
      if (byUuid.get(dep)?.type === 'texture') images.add(dep);
    }
  }
  return images;
}
