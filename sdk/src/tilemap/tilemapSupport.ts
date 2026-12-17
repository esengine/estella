// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tilemapSupport.ts
 * @brief   Registers the tilemap plugin and the `.tmj` / tileset loaders with the core.
 *
 * A call, not a module side effect, so bundlers cannot drop it; loaders live here so only
 * packages that ship tilemaps carry their parsers.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { addAssetLoader } from '../asset/optionalLoaders';
import { TilemapPlugin } from './tilemapPlugin';
import { TilemapAssetLoader } from '../asset/loaders/TilemapAssetLoader';
import { TilesetAssetLoader } from '../asset/loaders/TilesetAssetLoader';

export function registerTilemapSupport(): void {
  addEntryPlugin('tilemap', () => new TilemapPlugin());
  addAssetLoader('tilemap', () => new TilemapAssetLoader() as never);
  addAssetLoader('tileset', () => new TilesetAssetLoader() as never);
}
