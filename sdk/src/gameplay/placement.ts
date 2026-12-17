// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    placement.ts
 * @brief   Grid snapping and clearance checks for a build mode dragging a footprint over the ground.
 *
 * Pure functions, no system. Probes are passed in, so a game without physics or a tilemap passes only what it has
 * and this module imports neither.
 */
import type { Entity } from '../types';

/** `originX`/`originY` is the corner of cell (0, 0). */
export interface PlacementGrid {
    cellWidth: number;
    cellHeight: number;
    originX?: number;
    originY?: number;
}

export interface GridCell {
    col: number;
    row: number;
}

export interface PlacementRect {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

export function gridCellAt(grid: PlacementGrid, x: number, y: number): GridCell {
    return {
        col: Math.floor((x - (grid.originX ?? 0)) / grid.cellWidth),
        row: Math.floor((y - (grid.originY ?? 0)) / grid.cellHeight),
    };
}

export function gridCellCentre(grid: PlacementGrid, col: number, row: number): { x: number; y: number } {
    return {
        x: (grid.originX ?? 0) + (col + 0.5) * grid.cellWidth,
        y: (grid.originY ?? 0) + (row + 0.5) * grid.cellHeight,
    };
}

/** Snaps to the middle of the containing cell (`'centre'`) or the nearest cell corner (`'corner'`). */
export function snapToGrid(grid: PlacementGrid, x: number, y: number, mode: 'centre' | 'corner' = 'centre'): { x: number; y: number; col: number; row: number } {
    if (mode === 'corner') {
        const col = Math.round((x - (grid.originX ?? 0)) / grid.cellWidth);
        const row = Math.round((y - (grid.originY ?? 0)) / grid.cellHeight);
        return { x: (grid.originX ?? 0) + col * grid.cellWidth, y: (grid.originY ?? 0) + row * grid.cellHeight, col, row };
    }
    const cell = gridCellAt(grid, x, y);
    const centre = gridCellCentre(grid, cell.col, cell.row);
    return { x: centre.x, y: centre.y, ...cell };
}

export interface SnappedFootprint {
    /** World-space middle of the footprint. */
    x: number;
    y: number;
    /** The lowest cell covered. */
    col: number;
    row: number;
    cols: number;
    rows: number;
    rect: PlacementRect;
}

/**
 * Snaps a `cols` by `rows` footprint by its middle: per axis, an odd count centres on a cell and an even one on a
 * corner, so it covers whole cells with the pointer in its middle.
 */
export function snapFootprint(grid: PlacementGrid, x: number, y: number, cols: number, rows: number): SnappedFootprint {
    const c = Math.max(Math.round(cols), 1), r = Math.max(Math.round(rows), 1);
    const gx = (x - (grid.originX ?? 0)) / grid.cellWidth, gy = (y - (grid.originY ?? 0)) / grid.cellHeight;
    // Snapping the middle to whole or half cells is snapping the lowest cell to whole cells.
    const col = Math.round(gx - c / 2), row = Math.round(gy - r / 2);
    const minX = (grid.originX ?? 0) + col * grid.cellWidth, minY = (grid.originY ?? 0) + row * grid.cellHeight;
    const maxX = minX + c * grid.cellWidth, maxY = minY + r * grid.cellHeight;
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, col, row, cols: c, rows: r, rect: { minX, minY, maxX, maxY } };
}

/** Each probe is optional; a missing probe blocks nothing. */
export interface PlacementProbes {
    physics?: { overlapAABB(min: { x: number; y: number }, max: { x: number; y: number }, maskBits?: number): Entity[] };
    /** Collision layers for the physics query; all by default. */
    mask?: number;
    /** Usually the tilemap's solidity test; a solid tile under any sampled point blocks. */
    solidAt?(x: number, y: number): boolean;
    /**
     * World-unit spacing of `solidAt` samples, default a quarter of the smaller cell side. A solid tile narrower than
     * this can slip between samples.
     */
    solidStep?: number;
    /** The game's own occupancy (an existing building, a forbidden zone). */
    blocked?(col: number, row: number): boolean;
    /** Entities that do not block, such as the piece being placed. */
    ignore?: ReadonlySet<Entity>;
}

export interface PlacementCheck {
    clear: boolean;
    blockers: Entity[];
    /** Cells `solidAt` or `blocked` reported taken. */
    blockedCells: GridCell[];
}

/**
 * The physics probe is asked once with the rectangle inset slightly, so a wall touching only the edge does not
 * block; `solidAt` is sampled on a lattice over each cell; `blocked` is asked of every cell.
 */
export function checkPlacement(grid: PlacementGrid, footprint: SnappedFootprint, probes: PlacementProbes = {}): PlacementCheck {
    const blockedCells: GridCell[] = [];
    const inset = Math.min(grid.cellWidth, grid.cellHeight) * 0.02;
    const step = Math.max(probes.solidStep ?? Math.min(grid.cellWidth, grid.cellHeight) / 4, 1e-3);
    for (let r = 0; r < footprint.rows; r++) {
        for (let c = 0; c < footprint.cols; c++) {
            const col = footprint.col + c, row = footprint.row + r;
            let blocked = probes.blocked?.(col, row) === true;
            if (!blocked && probes.solidAt) {
                const x0 = (grid.originX ?? 0) + col * grid.cellWidth, y0 = (grid.originY ?? 0) + row * grid.cellHeight;
                const nx = Math.max(Math.ceil(grid.cellWidth / step), 1), ny = Math.max(Math.ceil(grid.cellHeight / step), 1);
                search: for (let j = 0; j < ny; j++) {
                    for (let i = 0; i < nx; i++) {
                        if (probes.solidAt((x0 + (i + 0.5) * grid.cellWidth / nx), (y0 + (j + 0.5) * grid.cellHeight / ny))) { blocked = true; break search; }
                    }
                }
            }
            if (blocked) blockedCells.push({ col, row });
        }
    }
    let blockers: Entity[] = [];
    if (probes.physics) {
        const r = footprint.rect;
        const hit = probes.physics.overlapAABB({ x: r.minX + inset, y: r.minY + inset }, { x: r.maxX - inset, y: r.maxY - inset }, probes.mask);
        blockers = hit.filter((entity) => !probes.ignore?.has(entity));
    }
    return { clear: blockers.length === 0 && blockedCells.length === 0, blockers, blockedCells };
}
