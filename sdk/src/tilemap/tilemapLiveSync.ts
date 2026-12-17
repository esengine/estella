// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tilemapLiveSync.ts
 * @brief   Editor→runtime live channel for a TilemapLayer's `.estileset` ref list.
 *
 * `tilesetAssets` is not a C++ ABI field, so the editor's reconciler drops it and
 * `importData` runs only on a full scene load; without this the runtime keeps stale refs.
 * It takes the App so an editor world and a play world in one process are driven separately.
 */
import type { App } from '../app/app';
import { TilemapRuntimeState } from './tilemapPlugin';

export const TilemapLiveSync = {
    /** Push a layer's refs so the next sync re-resolves; a no-op without a tilemap runtime. */
    setLayerTilesets(app: App, entity: number, refs: readonly string[]): void {
        if (!app.hasResource(TilemapRuntimeState)) return;
        app.getResource(TilemapRuntimeState).setLayerTilesets(entity, refs);
    },
};
