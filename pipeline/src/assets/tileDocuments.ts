// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { parseTiledMapDocument, parseTiledTilesetDocument } from '../../../sdk/src/tilemap/tiledData';
import { mapTilesetImages } from '../../../sdk/src/tilemap/tiledRefs';
import { decodeTilesetJson } from '../../../sdk/src/tilemap/tilesetAsset';

export const TILED_MAP = /\.(?:tmj|tmx)$/i;
export const TILE_DOCUMENT = /\.(?:tmj|tmx|tsj|estileset)$/i;

export function parseTileDocument(text: string, docPath: string): Record<string, unknown> {
  if (TILED_MAP.test(docPath)) return parseTiledMapDocument(text);
  if (/\.tsj$/i.test(docPath)) return parseTiledTilesetDocument(text);
  return decodeTilesetJson(text) as Record<string, unknown>;
}

/** The asset index and cooker share the document fields that carry tile references. */
export function mapTileDocumentRefs(
  json: Record<string, unknown>,
  docPath: string,
  map: (ref: string, kind: 'tile image' | 'tileset source', first: 'document' | 'project') => string,
): Record<string, unknown> {
  const image = (ref: string) => map(ref, 'tile image', 'document');
  if (docPath.toLowerCase().endsWith('.estileset')) {
    if (typeof json?.texture === 'string' && json.texture) return { ...json, texture: map(json.texture, 'tile image', 'project') };
  } else if (docPath.toLowerCase().endsWith('.tsj')) {
    return mapTilesetImages(json, image);
  } else if (Array.isArray(json.tilesets)) {
    return { ...json, tilesets: json.tilesets.map(ts => typeof ts?.source === 'string'
      ? { ...ts, source: map(ts.source, 'tileset source', 'document') } : mapTilesetImages(ts, image)) };
  }
  return json;
}
