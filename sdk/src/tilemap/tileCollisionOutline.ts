// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tileCollisionOutline.ts
 * @brief   World-space outlines of a layer's tile collision, for the editor overlay.
 *
 * Mirrors the runtime spawn exactly (same box merge, same {@link tileColliderShape} and
 * one-way reorientation), so the overlay shows what Play builds. Geometry is world pixels
 * (ppu = 1), not physics units; the caller projects it to the screen.
 */
import type { Vec2 } from '../types';
import type { DecodedChunk } from './chunkCodec';
import { CHUNK_SIZE } from './chunkCodec';
import { tileIdOf, tileFlagsOf } from './tileBits';
import { collisionBoxes, collisionGrid } from './collisionBoxes';
import { tileCellCenter, type TileGridLayout, type TileGridParams } from './tileGeometry';
import { tileColliderShape, oneWayNormalWorld } from './tiledLoader';
import { collider2DOutline, shapeCenter } from '../physics/ColliderShape2D';
import type { Collider2DShape } from '../physics/ColliderShape2D';
import type { ResolvedTileCollision, TilesetModel } from './tilesetResolve';

/**
 * One tile-collision outline in world pixels. `center` lets the caller cull before
 * projecting points. `oneWay` is the unit solid-side normal (world y-up), flips applied.
 */
export interface TileCollisionPiece {
    center: Vec2;
    polylines: Vec2[][];
    circles: { c: Vec2; r: number }[];
    sensor: boolean;
    oneWay: { nx: number; ny: number } | null;
}

// No rotation: tiles carry flips, which are already baked into the shape.
function outlineAt(shape: Collider2DShape, worldCenter: Vec2): { polylines: Vec2[][]; circles: { c: Vec2; r: number }[] } {
    const center = shapeCenter(shape, worldCenter, 0, 1);
    return collider2DOutline(shape, center, 0, 1);
}

/**
 * Outlines for every collidable cell of a layer. `originX/originY` is the layer's world
 * origin (its Transform position, y-up), as the native spawn uses it.
 */
export function tileCollisionOutlines(
    chunks: DecodedChunk[],
    model: TilesetModel,
    tileW: number,
    tileH: number,
    originX: number,
    originY: number,
    layout?: TileGridLayout,
): TileCollisionPiece[] {
    return createTileCollisionOutlineReader(model, tileW, tileH, originX, originY, layout)(chunks);
}

/** Prepare the collision rules and grid once for repeated chunk previews. Recreate when the model or grid changes. @experimental */
export function createTileCollisionOutlineReader(
    model: TilesetModel,
    tileW: number,
    tileH: number,
    originX: number,
    originY: number,
    layout?: TileGridLayout,
): (chunks: readonly DecodedChunk[]) => TileCollisionPiece[] {
    const boxIds = new Set(model.collidableTileIds);
    const shapes = model.tileShapes;
    const grid = collisionGrid(tileW, tileH, layout);
    return chunks => outlineChunks(chunks, boxIds, shapes, grid, originX, originY);
}

function outlineChunks(
    chunks: readonly DecodedChunk[], boxIds: Set<number>, shapes: ReadonlyMap<number, ResolvedTileCollision>,
    grid: TileGridParams, originX: number, originY: number,
): TileCollisionPiece[] {
    const pieces: TileCollisionPiece[] = [];
    const hasBoxes = boxIds.size > 0;
    const hasShapes = shapes.size > 0;
    if (!hasBoxes && !hasShapes) return pieces;
    const { tileWidth: tileW, tileHeight: tileH } = grid;

    for (const chunk of chunks) {
        const baseX = chunk.x * CHUNK_SIZE;
        const baseY = chunk.y * CHUNK_SIZE;

        // Greedy-merge per chunk, matching generateChunkCollision.
        if (hasBoxes) {
            for (const box of collisionBoxes(chunk.tiles, CHUNK_SIZE, CHUNK_SIZE, boxIds, grid, baseX, baseY)) {
                const cx = originX + box.center.x, cy = originY + box.center.y;
                const shape: Collider2DShape = {
                    kind: 'box',
                    halfExtents: box.halfExtents,
                    offset: { x: 0, y: 0 },
                };
                const o = outlineAt(shape, { x: cx, y: cy });
                pieces.push({ center: { x: cx, y: cy }, polylines: o.polylines, circles: o.circles, sensor: false, oneWay: null });
            }
        }

        if (hasShapes) {
            for (let i = 0; i < chunk.tiles.length; i++) {
                const raw = chunk.tiles[i];
                const rc = shapes.get(tileIdOf(raw));
                if (!rc) continue;
                const gx = baseX + (i % CHUNK_SIZE);
                const gy = baseY + Math.floor(i / CHUNK_SIZE);
                const local = tileCellCenter(grid, gx, gy);
                const cellCenter = { x: originX + local.x, y: originY + local.y };
                const f = tileFlagsOf(raw);
                const shape = tileColliderShape(rc, tileW, tileH, f.flipH, f.flipV, f.flipD);
                const o = outlineAt(shape, cellCenter);
                let oneWay: { nx: number; ny: number } | null = null;
                if (rc.oneWay) {
                    const n = oneWayNormalWorld(rc.oneWay.nx, rc.oneWay.ny, f.flipH, f.flipV, f.flipD);
                    const len = Math.hypot(n.x, n.y);
                    if (len > 1e-4) oneWay = { nx: n.x / len, ny: n.y / len };
                }
                pieces.push({
                    center: shapeCenter(shape, cellCenter, 0, 1),
                    polylines: o.polylines,
                    circles: o.circles,
                    sensor: !!rc.sensor,
                    oneWay,
                });
            }
        }
    }
    return pieces;
}
