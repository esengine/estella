// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    navGridFromTilemap.ts
 * @brief   Build a NavGrid from tilemap walkability.
 *
 * Lives with tilemap because nav ships in every package and tilemap does not.
 */

import type { Entity, Vec2 } from '../types';
import { NavGrid } from '../ai/nav/NavGrid';
import { TilemapAPI, tilemapsForWorld } from './tilemapAPI';
import type { World } from '../ecs/world';
import { TILE_ID_MASK } from './tileBits';

export interface BuildNavGridOptions {
    width: number;
    height: number;
    /** World units per cell. */
    cellSize: number;
    /** World position of cell (0,0)'s center. */
    origin?: Vec2;
    /** Tile ids that block movement. Ignored if `isBlocked` is given. */
    blockedTileIds?: Iterable<number>;
    /** Blocking predicate over the tile id (0 = empty). Without either option, any tile blocks. */
    isBlocked?: (tileId: number) => boolean;
}

/** Build a NavGrid from a raw tile reader returning u16 cells; wasm-free for tests. */
export function navGridFromTiles(
    getTile: (x: number, y: number) => number,
    opts: BuildNavGridOptions,
): NavGrid {
    const { width, height } = opts;
    const isBlocked = resolveBlocked(opts);
    const walkable = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const tileId = getTile(x, y) & TILE_ID_MASK;
            walkable[y * width + x] = isBlocked(tileId) ? 0 : 1;
        }
    }
    return new NavGrid({ width, height, cellSize: opts.cellSize, origin: opts.origin, walkable });
}

/**
 * Build a NavGrid from a live tilemap layer. A tilemap's row 0 is its top and a NavGrid's
 * its bottom, so rows are flipped here; `origin` stays the centre of the bottom-left cell.
 */
export function navGridFromTilemapLayer(entity: Entity, opts: BuildNavGridOptions, world?: World): NavGrid {
    const tiles = world ? tilemapsForWorld(world) : TilemapAPI;
    return navGridFromTiles((x, y) => tiles.getTile(entity, x, opts.height - 1 - y), opts);
}

function resolveBlocked(opts: BuildNavGridOptions): (tileId: number) => boolean {
    if (opts.isBlocked) return opts.isBlocked;
    if (opts.blockedTileIds) {
        const set = new Set<number>(opts.blockedTileIds);
        return tileId => set.has(tileId);
    }
    return tileId => tileId !== 0;
}
