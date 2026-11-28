// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { AssetLoader, LoadContext, TilemapResult, RegistryAssetLoader } from '../AssetLoader';
import type { RegistryEra } from '../registryAssets';
import {
    packCollectionGrid, parseTmjWithExternals,
    type TiledCollectionTile, type TiledMapData, type TiledTilesetData,
} from '../../tilemap/tiledLoader';
import type { LoadedTilemapTileset, PublishedTilemap } from '../../tilemap/tilesetCache';
import { atlasCells } from '../../tilemap/tilesetResolve';
import { log } from '../../util/logger';
import { parseTiledMapDocument } from '../../tilemap/tiledData';

// Trade a few blank cells for fewer texture uploads and slots in the render table.
const COLLECTION_PAGE_GAP = 16;
const MAX_COLLECTION_PAGES = 16;

function collectionPages(tiles: readonly TiledCollectionTile[]): TiledCollectionTile[][] {
    if (!tiles.length) return [];
    const ordered = [...tiles].sort((a, b) => a.id - b.id);
    const gaps: { index: number; size: number }[] = [];
    for (let i = 1; i < ordered.length; i++) {
        const size = ordered[i].id - ordered[i - 1].id - 1;
        if (size >= COLLECTION_PAGE_GAP) gaps.push({ index: i, size });
    }
    // Split the largest gaps first when a collection has more gaps than pages.
    const splits = gaps.sort((a, b) => b.size - a.size).slice(0, MAX_COLLECTION_PAGES - 1)
        .map(gap => gap.index).sort((a, b) => a - b);
    let start = 0;
    return [...splits, ordered.length].map(end => {
        const page = ordered.slice(start, end);
        start = end;
        return page;
    });
}

export class TilemapAssetLoader implements AssetLoader<TilemapResult> {
    readonly type = 'tilemap';
    readonly bindsTextures = true;
    readonly extensions = ['.tmj', '.tmx'];

    readonly registry: RegistryAssetLoader<TilemapResult> = {
        prepare: (path, ctx) => this.prepare_(path, ctx),
    };

    private async prepare_(path: string, ctx: LoadContext): Promise<RegistryEra<TilemapResult>> {
        const buildPath = ctx.catalog.getBuildPath(path);
        const document = ctx.sourceAddressOf?.(path) ?? path;
        const json = parseTiledMapDocument(await ctx.loadText(buildPath), document);
        // External .tsj tilesets resolve relative to the map, through the same
        // text channel as the map itself.
        // An external `.tsj` is not something this map holds — no runtime object
        // — but folding it in decides what the map IS, so a change to it has to
        // reach this map. That is a source acquisition.
        const readSource = ctx.readSource;
        if (!readSource) {
            throw new Error(
                `[tilemap] "${path}": this asset provider cannot read a dependency, so an `
                + 'external .tsj could be folded in with nothing recording that the map '
                + 'depends on it — load it through the app Assets channel.');
        }
        const mapData = await parseTmjWithExternals(json, readSource, {
            document,
            sourceAddressOf: ctx.sourceAddressOf,
            isKnownPath: candidate => ctx.assetTypeOf?.(candidate) !== undefined,
        });
        if (!mapData) {
            throw new Error(`Failed to parse tilemap: ${path}`);
        }

        const tilesets: LoadedTilemapTileset[] = [];
        for (const ts of mapData.tilesets) {
            // A collection becomes one or more normal grid atlases without rewriting the map's GIDs.
            if (ts.collectionTiles?.length) {
                const nextFirst = mapData.tilesets.reduce((next, other) =>
                    other.firstGid > ts.firstGid ? Math.min(next, other.firstGid) : next, Infinity);
                tilesets.push(...await this.foldCollection_(path, ts, mapData, ctx, nextFirst - ts.firstGid));
                continue;
            }
            let textureHandle = 0;
            let atlasSize: LoadedTilemapTileset['atlasSize'];
            try {
                const lease = await ctx.acquireTexture(ts.image, true, 'imported');
                textureHandle = lease.value.handle;
                atlasSize = { width: lease.value.fullWidth ?? lease.value.width, height: lease.value.fullHeight ?? lease.value.height };
            } catch (e) {
                // Loud, with the fix: a dead tileset texture makes every tile that
                // uses it invisible (the renderer drops handle-0 slots), while the
                // map's collision still generates — an invisible-but-solid level is
                // the single most confusing failure this loader can produce.
                log.error('tilemap',
                    `"${path}": tileset "${ts.name}" image failed to load `
                    + `("${ts.image}") — its tiles will NOT render `
                    + '(collision still generates). Check that the image exists at that '
                    + 'path and is imported into the project.', e);
            }
            const tileCount = ts.tileCount > 0 ? ts.tileCount : undefined;
            const margin = ts.margin ?? 0, spacing = ts.spacing ?? 0;
            const rows = tileCount !== undefined && ts.columns > 0 ? Math.ceil(tileCount / ts.columns)
                : atlasSize ? atlasCells(atlasSize.height, margin, mapData.tileHeight, spacing) : 1;
            tilesets.push({
                textureHandle, columns: ts.columns, rows, firstId: ts.firstGid,
                ...(tileCount !== undefined ? { tileCount } : {}), margin, spacing, atlasSize,
            });
        }

        const published: PublishedTilemap = { source: {
            tileWidth: mapData.tileWidth,
            tileHeight: mapData.tileHeight,
            // Carry every parsed field the runtime cache/plugin consume — the loader
            // previously dropped orientation/animations/properties/collision, so isometric
            // asset-loaded maps rendered flat, tile animations never ran, and tilemaps had
            // no physics collision (the B2-1 gap).
            orientation: mapData.orientation,
            hexSideLength: mapData.hexSideLength,
            staggerAxis: mapData.staggerAxis,
            staggerIndex: mapData.staggerIndex,
            layers: mapData.layers,
            tilesets,
            collisionTileIds: mapData.collisionTileIds,
            tileShapes: mapData.tileShapes,
            tileAnimations: mapData.tileAnimations,
            tileProperties: mapData.tileProperties,
            objectGroups: mapData.objectGroups,
        } };

        return { published, value: { sourceId: path } };
    }

    /**
     * Decode each image through the platform's pixel decoder. Each atlas page uses regular
     * grid slots with its own first GID, so cells and metadata keep their IDs.
     * Uniform tiles matching the map grid only — anything else has no meaning
     * on the fixed-grid renderer yet, so it fails loud with the fix.
     */
    private async foldCollection_(
        mapPath: string, ts: TiledTilesetData, mapData: TiledMapData, ctx: LoadContext,
        endId: number,
    ): Promise<LoadedTilemapTileset[]> {
        if (!ctx.decodePixels || !ctx.createOwnedTexture) {
            throw new Error(
                `[tilemap] "${mapPath}": tileset "${ts.name}" is an image collection, but this `
                + 'asset provider cannot decode/compose pixels — load it through the app Assets channel.');
        }
        const tiles = ts.collectionTiles!;
        for (const tile of tiles) {
            if (!Number.isSafeInteger(tile.id) || tile.id < 0) {
                throw new Error(`[tilemap] "${mapPath}": collection tile "${tile.image}" has an invalid local ID.`);
            }
        }
        const pages = collectionPages(tiles.filter(tile => tile.id < endId));
        const output: LoadedTilemapTileset[] = [];
        if (pages[0]?.[0].id !== 0) {
            // Leading holes belong to this collection, not the preceding tileset.
            output.push({ firstId: ts.firstGid, columns: 0, rows: 0, textureHandle: 0, margin: 0, spacing: 0 });
        }
        for (const page of pages) {
            const first = page[0].id;
            const decodedTiles = await Promise.all(page.map(async tile => {
                const decoded = await ctx.decodePixels!(tile.image);
                if (decoded.width !== mapData.tileWidth || decoded.height !== mapData.tileHeight) {
                    throw new Error(
                        `[tilemap] "${mapPath}": collection tile "${tile.image}" is `
                        + `${decoded.width}x${decoded.height}, but the map grid is `
                        + `${mapData.tileWidth}x${mapData.tileHeight} — collection tiles must match the `
                        + 'grid (resize them, or author a grid tileset image instead).');
                }
                return { id: tile.id - first, pixels: decoded.pixels };
            }));
            const grid = packCollectionGrid(decodedTiles, mapData.tileWidth, mapData.tileHeight);
            const atlas = await ctx.createOwnedTexture(grid.width, grid.height, grid.pixels, true);
            const tileCount = page[page.length - 1].id - first + 1;
            const imageTileIds = new Set(decodedTiles.map(tile => tile.id));
            output.push({
                textureHandle: atlas.value.handle, columns: grid.columns, rows: grid.rows,
                tileCount, ...(imageTileIds.size < tileCount ? { imageTileIds } : {}),
                firstId: ts.firstGid + first, margin: 0, spacing: 0,
                atlasSize: { width: grid.width, height: grid.height },
            });
        }
        return output;
    }

}
