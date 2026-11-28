// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { ResolvedTileset, ResolvedTileCollision } from './tilesetResolve';
import type { TiledObjectGroupData, TiledLayerData, TiledChunkData } from './tiledLoader';
import type { AssetsData } from '../asset/AssetPlugin';

/** A layer as its map was parsed, whole: what it draws with is part of what it is. */
export type LoadedTilemapLayer = TiledLayerData;
export type LoadedTilemapChunk = TiledChunkData;

export interface LoadedTilemapTileset {
    textureHandle: number;
    columns: number;
    /** Rows occupied by the declared tiles or inferred from the atlas. */
    rows: number;
    /** Number of IDs reserved by this atlas or image-collection page, when known. */
    tileCount?: number;
    /** Occupied local IDs on a sparse image-collection page. Dense pages omit it. */
    imageTileIds?: ReadonlySet<number>;
    /** Full imported atlas dimensions, before any texture streaming. */
    atlasSize?: { width: number; height: number };
    firstId: number;   // global tile-id at which this tileset begins (Tiled firstgid)
    /** Atlas border before the first tile, and gap between tiles (px, Tiled). */
    margin: number;
    spacing: number;
}

/** Whether a tile ID addresses a tile in a dense range or sparse image collection. */
export function tiledLocalIdExists(id: number, count?: number, imageTileIds?: ReadonlySet<number>): boolean {
    return Number.isInteger(id) && id >= 0 && (count === undefined || id < count)
        && (imageTileIds === undefined || imageTileIds.has(id));
}

export interface LoadedTilemapSource {
    tileWidth: number;
    tileHeight: number;
    orientation?: string;
    /** Hexagonal maps: Tiled's hexsidelength / staggeraxis / staggerindex. */
    hexSideLength?: number;
    staggerAxis?: string;
    staggerIndex?: string;
    layers: LoadedTilemapLayer[];
    tilesets: LoadedTilemapTileset[];
    tileAnimations?: Map<number, { tileId: number; duration: number }[]>;
    tileProperties?: Map<number, Map<string, string>>;
    /** Tile ids flagged collidable (a `collision=true` tile property). Drives runtime collider generation. */
    collisionTileIds?: number[];
    /** Rich per-tile collision (Tiled collision editor / modifier properties) — see TiledMapData.tileShapes. */
    tileShapes?: Map<number, ResolvedTileCollision>;
    /**
     * Tiled object layers — spawn/marker data queryable by gameplay through the
     * app's Assets; groups marked per `isCollisionObjectGroup` also spawn static
     * colliders in play mode.
     */
    objectGroups?: TiledObjectGroupData[];
}



/** One era of a `.tmj` as its realm publishes it. */
export interface PublishedTilemap {
    source: LoadedTilemapSource;
}

/** One era of a `.estileset` as its realm publishes it. */
export interface PublishedTileset {
    resolved: ResolvedTileset;
}

/**
 * The map `ref` names in this realm — object groups, tile properties, collision
 * ids, the parsed layers.
 *
 * Takes the Assets to ask: a map belongs to the realm that loaded it, and an
 * editor world beside a play world is two of them.
 */
export function tilemapSource(
    assets: AssetsData | null | undefined, ref: string,
): LoadedTilemapSource | undefined {
    return assets?.resolveRegistryAsset<PublishedTilemap>('tilemap', ref)?.source;
}

/** The tileset `ref` names in this realm: the parsed asset plus its atlas. */
export function resolvedTileset(
    assets: AssetsData | null | undefined, ref: string,
): ResolvedTileset | undefined {
    return assets?.resolveRegistryAsset<PublishedTileset>('tileset', ref)?.resolved;
}
