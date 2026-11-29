// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { CHUNK_SIZE, type DecodedChunk } from './chunkCodec';

/**
 * Native chunk readback capability.
 * @experimental
 */
export interface ChunkReadCore {
  tilemap_readChunkIndex?(entity: number, rowsPtr: number, capacity: number): number;
  tilemap_readChunkTiles?(entity: number, x: number, y: number, tilesPtr: number, capacity: number): boolean;
  _malloc?(bytes: number): number;
  _free?(ptr: number): void;
  HEAPU8?: Uint8Array;
}
/**
 * Owned cells and their native edit revision.
 * @experimental
 */
export type CollisionChunkSnapshot = DecodedChunk & { revision: number };
const EMPTY_TILES = new Uint16Array(0);
const TILE_COUNT = CHUNK_SIZE ** 2;
const TILE_BYTES = TILE_COUNT * Uint16Array.BYTES_PER_ELEMENT;
const LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

function copyChunkTiles(heap: ArrayBufferLike, ptr: number): Uint16Array {
  if (LITTLE_ENDIAN && ptr % Uint16Array.BYTES_PER_ELEMENT === 0) {
    const cells = new Uint16Array(heap, ptr, TILE_COUNT);
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== 0) return cells.slice();
    }
    return EMPTY_TILES;
  }
  // Keep the same little-endian format for hosts without an aligned view.
  const input = new DataView(heap, ptr, TILE_BYTES);
  const tiles = new Uint16Array(TILE_COUNT);
  let occupied = false;
  for (let i = 0; i < tiles.length; i++) {
    const cell = input.getUint16(i * Uint16Array.BYTES_PER_ELEMENT, true);
    tiles[i] = cell;
    if (cell !== 0) occupied = true;
  }
  return occupied ? tiles : EMPTY_TILES;
}

/** Copies changed chunks while retaining independent JS arrays for unchanged ones.
 * Empty chunks share a zero-length marker and do not reach geometry. Temporary
 * buffers belong to this call, so no retired core is kept alive.
 * @experimental
 */
export function readCollisionChunks(core: ChunkReadCore | null, entity: number,
    previous: ReadonlyMap<string, CollisionChunkSnapshot> | null): Map<string, CollisionChunkSnapshot> | null {
  if (!core?.tilemap_readChunkIndex || !core.tilemap_readChunkTiles || !core._malloc || !core._free || !core.HEAPU8) return null;
  const count = core.tilemap_readChunkIndex(entity, 0, 0);
  if (!Number.isSafeInteger(count) || count < 0) return null;
  if (count === 0) return new Map();
  const indexBytes = count * 12;
  const ptr = core._malloc(indexBytes + TILE_BYTES);
  if (!ptr) return null;
  try {
    if (core.tilemap_readChunkIndex(entity, ptr, count) !== count) return null;
    // Chunk reads may grow memory and detach this view; own the index first.
    const index = new Uint8Array(core.HEAPU8.buffer, ptr, indexBytes).slice();
    const rows = new DataView(index.buffer);
    const tilesPtr = ptr + indexBytes;
    const next = new Map<string, CollisionChunkSnapshot>();
    for (let offset = 0; offset < indexBytes; offset += 12) {
      const x = rows.getInt32(offset, true);
      const y = rows.getInt32(offset + 4, true);
      const revision = rows.getUint32(offset + 8, true);
      const key = `${x},${y}`, old = previous?.get(key);
      if (old?.revision === revision) { next.set(key, old); continue; }
      if (!core.tilemap_readChunkTiles(entity, x, y, tilesPtr, TILE_COUNT)) return null;
      const tiles = copyChunkTiles(core.HEAPU8.buffer, tilesPtr);
      next.set(key, { x, y, tiles, revision });
    }
    return next;
  } finally { core._free(ptr); }
}
