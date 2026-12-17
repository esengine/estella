// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    collisionPalette.ts
 * @brief   Built-in collision palette: brushes a TilemapLayer paints instead of an `.estileset`.
 *
 * A collision layer is an ordinary TilemapLayer whose tileset ref is
 * {@link COLLISION_PALETTE_REF}; this palette is its {@link TilesetModel} with no render
 * slots, so the usual paint, merge and collider paths handle it and nothing draws.
 */
import { BUILTIN_REF_PREFIX } from '../asset/documentRef';
import type { ResolvedTileCollision, TilesetModel } from './tilesetResolve';

/** Tileset ref that makes a TilemapLayer a collision layer; resolved in code, never an asset.
 *  A per-layer physics material rides as a query string: `builtin:collision?friction=0.1`. */
export const COLLISION_PALETTE_REF = `${BUILTIN_REF_PREFIX}collision`;

/** A collision layer's whole-layer physics material (absent = engine default). */
export interface CollisionMaterial {
    friction?: number;
    restitution?: number;
    density?: number;
}

function isCollisionRef(r: string): boolean {
    return r === COLLISION_PALETTE_REF || r.startsWith(COLLISION_PALETTE_REF + '?');
}

export function isCollisionPaletteRef(refs: readonly string[]): boolean {
    return refs.some(isCollisionRef);
}

export function parseCollisionMaterial(refs: readonly string[]): CollisionMaterial {
    const ref = refs.find(isCollisionRef) ?? '';
    const q = ref.indexOf('?');
    if (q < 0) return {};
    const out: CollisionMaterial = {};
    for (const pair of ref.slice(q + 1).split('&')) {
        const eq = pair.indexOf('=');
        if (eq < 0) continue;
        const key = pair.slice(0, eq);
        const val = Number(pair.slice(eq + 1));
        if (!Number.isFinite(val)) continue;
        if (key === 'friction') out.friction = val;
        else if (key === 'restitution') out.restitution = val;
        else if (key === 'density') out.density = val;
    }
    return out;
}

export function collisionRefWithMaterial(material: CollisionMaterial): string {
    const parts: string[] = [];
    if (material.friction !== undefined) parts.push(`friction=${material.friction}`);
    if (material.restitution !== undefined) parts.push(`restitution=${material.restitution}`);
    if (material.density !== undefined) parts.push(`density=${material.density}`);
    return parts.length > 0 ? `${COLLISION_PALETTE_REF}?${parts.join('&')}` : COLLISION_PALETTE_REF;
}

/**
 * One collision brush. `id` is the tile id saved in chunk blobs, so ids are a serialization
 * contract: only append brushes, never renumber or repurpose one. `key` names the editor's
 * label and icon.
 */
export interface CollisionBrush {
    id: number;
    key: string;
    collision: ResolvedTileCollision;
}

// Points are tile-normalized [0,1], y down, as `resolveTilesetModel` produces them.
// The ramp and half polygons match the editor's `.estileset` slope presets.
export const COLLISION_BRUSHES: CollisionBrush[] = [
    { id: 1, key: 'solid', collision: { shape: { type: 'box' } } },
    { id: 2, key: 'rampR', collision: { shape: { type: 'polygon', points: [[0, 1], [1, 1], [1, 0]] } } },
    { id: 3, key: 'rampL', collision: { shape: { type: 'polygon', points: [[0, 0], [0, 1], [1, 1]] } } },
    { id: 4, key: 'halfBottom', collision: { shape: { type: 'polygon', points: [[0, 0.5], [1, 0.5], [1, 1], [0, 1]] } } },
    { id: 5, key: 'halfTop', collision: { shape: { type: 'polygon', points: [[0, 0], [1, 0], [1, 0.5], [0, 0.5]] } } },
    { id: 6, key: 'halfLeft', collision: { shape: { type: 'polygon', points: [[0, 0], [0.5, 0], [0.5, 1], [0, 1]] } } },
    { id: 7, key: 'halfRight', collision: { shape: { type: 'polygon', points: [[0.5, 0], [1, 0], [1, 1], [0.5, 1]] } } },
    // Normal is world y-up; flips reorient it.
    { id: 8, key: 'oneWay', collision: { shape: { type: 'box' }, oneWay: { nx: 0, ny: 1 } } },
    { id: 9, key: 'sensor', collision: { shape: { type: 'box' }, sensor: true } },
];

// Must match `isPlainBox` in tilesetResolve: only plain boxes join the greedy merge.
function isPlainBox(c: ResolvedTileCollision): boolean {
    return c.shape.type === 'box' && !c.oneWay && !c.sensor
        && c.density === undefined && c.friction === undefined && c.restitution === undefined;
}

/** The collision palette as a {@link TilesetModel}, with empty `slots` so nothing draws. */
export function buildCollisionPaletteModel(material?: CollisionMaterial): TilesetModel {
    // A material makes even the solid box non-plain, so it leaves the greedy merge and
    // spawns one collider per cell.
    const mat = material && (material.friction !== undefined || material.restitution !== undefined
        || material.density !== undefined) ? material : undefined;
    const collidableTileIds: number[] = [];
    const tileShapes = new Map<number, ResolvedTileCollision>();
    for (const b of COLLISION_BRUSHES) {
        const rc: ResolvedTileCollision = mat ? { ...b.collision, ...mat } : b.collision;
        if (isPlainBox(rc)) collidableTileIds.push(b.id);
        else tileShapes.set(b.id, rc);
    }
    collidableTileIds.sort((a, b) => a - b);
    return { slots: [], animations: new Map(), collidableTileIds, tileShapes };
}
