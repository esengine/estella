// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tileQuery.ts
 * @brief   Tile-collision queries by cell, without raycasting the physics world.
 *
 * The tilemap plugin installs the layer → collision-table resolver; before it runs, or for
 * a layer without collision data, queries return null/false rather than throwing.
 */
import { TilemapAPI, tilemapsForWorld } from './tilemapAPI';
import { tileIdOf, tileFlagsOf } from './tileBits';
import { oneWayNormalWorld } from './tiledLoader';
import type { ResolvedTileCollision } from './tilesetResolve';
import type { Entity } from '../types';
import type { World } from '../ecs/world';

/** A layer's resolved collision: merge-eligible plain boxes plus richer shapes. */
export interface LayerCollisionTable {
    boxIds: ReadonlySet<number>;
    shapes: ReadonlyMap<number, ResolvedTileCollision>;
}

type CollisionLookup = (layer: number) => LayerCollisionTable | null;
let lookup_: CollisionLookup | null = null;
const legacyOwner = {};
const lookups: Array<{ owner: object; fn: CollisionLookup; world?: World }> = [];
const worldLookups = new WeakMap<World, CollisionLookup>();

/** Plugin-internal: install, or clear with null, the layer → collision-table resolver. */
export function _bindTileCollisionLookup(
    fn: ((layer: number) => LayerCollisionTable | null) | null,
    owner: object = legacyOwner,
    world?: World,
): void {
    const index = lookups.findIndex(entry => entry.owner === owner);
    if (index >= 0) {
        const previous = lookups.splice(index, 1)[0];
        if (previous.world) worldLookups.delete(previous.world);
    }
    if (fn) {
        lookups.push({ owner, fn, world });
        if (world) worldLookups.set(world, fn);
    }
    lookup_ = lookups[lookups.length - 1]?.fn ?? null;
}

/** @internal A layer's collision vocabulary, or null when it has none (yet). */
export function tileCollisionTable(layer: number, world?: World): LayerCollisionTable | null {
    return (world ? worldLookups.get(world) : lookup_)?.(layer) ?? null;
}

const PLAIN_BOX: ResolvedTileCollision = { shape: { type: 'box' } };

/**
 * Apply a cell's flips to its collision the way the spawn path does, so queries agree with
 * the spawned collider. Returns a copy; the shared table entry is never mutated.
 */
function flipTileCollision(
    rc: ResolvedTileCollision, flipH: boolean, flipV: boolean, flipD: boolean,
): ResolvedTileCollision {
    // Points are [0,1], y down; mirrors polygonLocalVerts.
    const flipPt = (sx: number, syDown: number): [number, number] => {
        let s = sx;
        let t = 1 - syDown; // to y-up
        if (flipV) t = 1 - t;
        if (flipH) s = 1 - s;
        if (flipD) { const tmp = s; s = t; t = tmp; }
        return [s, 1 - t]; // back to y-down
    };
    let shape = rc.shape;
    if (shape.type === 'polygon') {
        shape = { type: 'polygon', points: shape.points.map(([x, y]) => flipPt(x, y)) };
    } else if (shape.type === 'circle') {
        const [cx, cy] = flipPt(shape.cx, shape.cy);
        shape = { type: 'circle', cx, cy, r: shape.r };
    }
    const out: ResolvedTileCollision = { ...rc, shape };
    if (rc.oneWay) {
        const n = oneWayNormalWorld(rc.oneWay.nx, rc.oneWay.ny, flipH, flipV, flipD);
        out.oneWay = { nx: n.x + 0, ny: n.y + 0 }; // +0 turns -0 into +0
    }
    return out;
}

/** The flip-applied collision of the tile at cell (x, y), or null when it has none. */
export function tileCollisionAt(layer: Entity | number, x: number, y: number, world?: World): ResolvedTileCollision | null {
    const table = tileCollisionTable(layer as number, world);
    if (!table) return null;
    const raw = (world ? tilemapsForWorld(world) : TilemapAPI).getTile(layer as Entity, x, y);
    const id = tileIdOf(raw);
    if (id === 0) return null;
    if (table.boxIds.has(id)) return PLAIN_BOX; // a box is flip-symmetric
    const rc = table.shapes.get(id);
    if (!rc) return null;
    const f = tileFlagsOf(raw);
    return (f.flipH || f.flipV || f.flipD) ? flipTileCollision(rc, f.flipH, f.flipV, f.flipD) : rc;
}

/**
 * True when the tile at cell (x, y) has non-sensor collision. One-way platforms count as
 * solid; check {@link tileCollisionAt}'s `.oneWay` to treat them specially.
 */
export function isTileSolid(layer: Entity | number, x: number, y: number, world?: World): boolean {
    const c = tileCollisionAt(layer, x, y, world);
    return c != null && !c.sensor;
}

/**
 * {@link tileCollisionAt} at a world position, through the layer's grid. `originX/originY`
 * is usually the layer's Transform position; `rotation` is its world Z angle in radians.
 */
export function tileCollisionAtWorld(
    layer: Entity | number,
    worldX: number,
    worldY: number,
    originX = 0,
    originY = 0,
    rotation = 0,
    world?: World,
): ResolvedTileCollision | null {
    const t = (world ? tilemapsForWorld(world) : TilemapAPI).worldToTile(layer as Entity, worldX, worldY, originX, originY, rotation);
    return tileCollisionAt(layer, Math.floor(t.x), Math.floor(t.y), world);
}
