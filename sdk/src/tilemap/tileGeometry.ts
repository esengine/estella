// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tileGeometry.ts
 * @brief   Orientation-aware tile-cell geometry mirroring the native TileGrid.
 *
 * The renderer draws every tile as an axis-aligned quad; only its center moves per
 * orientation, so the editor ghost and grid overlay use these to land where the runtime draws.
 */

export { TilemapOrientation, TilemapStaggerAxis, TilemapStaggerIndex } from '../wasm/wasm.generated';
import { TilemapOrientation } from '../wasm/wasm.generated';
import type { Quat, Vec3 } from '../types';

/** The layout inputs a cell placement needs, a subset of TilemapLayer. */
export interface TileGridParams {
    /** 0 orthogonal · 1 isometric · 2 staggered · 3 hexagonal. */
    orientation: number;
    tileWidth: number;
    tileHeight: number;
    /** Hex edge along the stagger axis, capped by that tile dimension (0 → tileHeight/2). */
    hexSideLength?: number;
    /** Columns stagger instead of rows. Staggered + hex. */
    staggerAxisX?: boolean;
    /** Even (not odd) rows or columns carry the half-cell shift. Staggered + hex. */
    staggerIndexEven?: boolean;
}

export interface Vec2Like {
    x: number;
    y: number;
}

/** Whether a cell coordinate can cross the tilemap bindings without coercion. */
export function isTileCoordinate(value: number): boolean {
    return Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff;
}

/** The grid origin and planar angle used by the tile renderer. The offset is layer-local. */
export function tileWorldFrame(position: Vec3, q: Quat, offset?: Vec2Like): Vec3 & { rotation: number } {
    // Mirror TilemapRenderPlugin's projection of the full quaternion onto the XY plane.
    const rotation = Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
    const x = offset?.x ?? 0, y = offset?.y ?? 0;
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    return { x: position.x + cos * x - sin * y, y: position.y + sin * x + cos * y, z: position.z, rotation };
}

/** Convert world coordinates to the grid's local frame before passing them to the float grid. */
export function tileWorldToLocal(x: number, y: number, originX: number, originY: number, rotation: number): Vec2Like {
    const dx = x - originX, dy = y - originY;
    if (rotation === 0) return { x: dx, y: dy };
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
}

/** Layout without cell dimensions, for consumers that already receive tile width/height. */
export type TileGridLayout = Omit<TileGridParams, 'tileWidth' | 'tileHeight'>;

function hexSide(p: TileGridParams): number {
    const side = p.hexSideLength && p.hexSideLength > 0 ? p.hexSideLength : p.tileHeight * 0.5;
    return Math.min(side, p.staggerAxisX ? p.tileWidth : p.tileHeight);
}

/**
 * Cell center in layer-local pixels (y-up, origin at 0,0), matching native TileGrid.
 * Apply the layer's world rotation and position to obtain world coordinates.
 */
export function tileCellCenter(p: TileGridParams, tx: number, ty: number): Vec2Like {
    const hw = p.tileWidth * 0.5;
    const hh = p.tileHeight * 0.5;
    switch (p.orientation) {
        case TilemapOrientation.Isometric:
            return { x: (tx - ty) * hw, y: -(tx + ty) * hh };
        case TilemapOrientation.Staggered:
        case TilemapOrientation.Hexagonal: {
            const side = p.orientation === TilemapOrientation.Hexagonal ? hexSide(p) : 0;
            if (p.staggerAxisX) {
                const colW = (p.tileWidth + side) * 0.5;
                const staggered = ((tx & 1) !== 0) !== !!p.staggerIndexEven;
                return { x: tx * colW + hw, y: -(ty * p.tileHeight + (staggered ? hh : 0) + hh) };
            }
            const rowH = (p.tileHeight + side) * 0.5;
            const staggered = ((ty & 1) !== 0) !== !!p.staggerIndexEven;
            return { x: tx * p.tileWidth + (staggered ? hw : 0) + hw, y: -(ty * rowH + hh) };
        }
        default: // Orthogonal
            return { x: tx * p.tileWidth + hw, y: -(ty * p.tileHeight + hh) };
    }
}

/**
 * The cell outline as offsets around its center (y-up), the same for every cell: a rect,
 * a diamond (isometric / staggered), or a Tiled hexagon with flat edges along the stagger axis.
 */
export function tileCellOutline(p: TileGridParams): Vec2Like[] {
    const hw = p.tileWidth * 0.5;
    const hh = p.tileHeight * 0.5;
    switch (p.orientation) {
        case TilemapOrientation.Isometric:
        case TilemapOrientation.Staggered:
            return [{ x: 0, y: hh }, { x: hw, y: 0 }, { x: 0, y: -hh }, { x: -hw, y: 0 }];
        case TilemapOrientation.Hexagonal: {
            const s = hexSide(p);
            const hs = s * 0.5;
            if (p.staggerAxisX) {
                return [
                    { x: -hs, y: hh }, { x: hs, y: hh }, { x: hw, y: 0 },
                    { x: hs, y: -hh }, { x: -hs, y: -hh }, { x: -hw, y: 0 },
                ];
            }
            return [
                { x: 0, y: hh }, { x: hw, y: hs }, { x: hw, y: -hs },
                { x: 0, y: -hh }, { x: -hw, y: -hs }, { x: -hw, y: hs },
            ];
        }
        default: // Orthogonal rect: tl, tr, br, bl (y-up).
            return [{ x: -hw, y: hh }, { x: hw, y: hh }, { x: hw, y: -hh }, { x: -hw, y: -hh }];
    }
}

export function isNonOrthogonal(orientation: number): boolean {
    return orientation !== TilemapOrientation.Orthogonal && orientation !== undefined;
}

export function usesStagger(orientation: number): boolean {
    return orientation === TilemapOrientation.Staggered || orientation === TilemapOrientation.Hexagonal;
}

export function isHexOrientation(orientation: number): boolean {
    return orientation === TilemapOrientation.Hexagonal;
}
