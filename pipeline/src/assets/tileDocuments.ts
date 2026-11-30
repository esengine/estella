// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { parseTiledMapDocument, parseTiledTilesetDocument } from '../../../sdk/src/tilemap/tiledData';
import { mapTilesetImages } from '../../../sdk/src/tilemap/tiledRefs';
import { decodeTilesetJson } from '../../../sdk/src/tilemap/tilesetAsset';

export const TILED_MAP = /\.(?:tmj|tmx)$/i;
export type TileDocumentKind = 'tiled-map' | 'tiled-tileset' | 'native-tileset';

export function tileDocumentKind(path: string, externalTileset = false): TileDocumentKind | undefined {
  if (TILED_MAP.test(path)) return 'tiled-map';
  if (/\.estileset$/i.test(path)) return 'native-tileset';
  if (externalTileset || /\.tsj$/i.test(path)) return 'tiled-tileset';
}

/** Indexed JSON with no dedicated tile suffix can acquire a role from a Tiled map. */
export function canBeTiledExternalTileset(entry: { path: string; type: string }): boolean {
  return (entry.type === 'json' || entry.type === 'tileset') && tileDocumentKind(entry.path) === undefined;
}

export function parseTileDocument(text: string, kind: TileDocumentKind): Record<string, unknown> {
  if (kind === 'tiled-map') return parseTiledMapDocument(text);
  if (kind === 'tiled-tileset') return parseTiledTilesetDocument(text);
  return decodeTilesetJson(text) as Record<string, unknown>;
}

/** The asset index and cooker share the document fields that carry tile references. */
export function mapTileDocumentRefs(
  json: Record<string, unknown>,
  kind: TileDocumentKind,
  map: (ref: string, kind: 'tile image' | 'tileset source', first: 'document' | 'project') => string,
): Record<string, unknown> {
  const image = (ref: string) => map(ref, 'tile image', 'document');
  if (kind === 'native-tileset') {
    if (typeof json?.texture === 'string' && json.texture) return { ...json, texture: map(json.texture, 'tile image', 'project') };
  } else if (kind === 'tiled-tileset') {
    return mapTilesetImages(json, image);
  } else if (Array.isArray(json.tilesets)) {
    return { ...json, tilesets: json.tilesets.map(ts => typeof ts?.source === 'string'
      ? { ...ts, source: map(ts.source, 'tileset source', 'document') } : mapTilesetImages(ts, image)) };
  }
  return json;
}
