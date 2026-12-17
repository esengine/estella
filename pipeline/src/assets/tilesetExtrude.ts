// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tilesetExtrude.ts
 * @brief   Gives every tileset cell a border of its own edge pixels so filtering never bleeds.
 *
 * A tile's UV rect equals its geometry rect, so no-bleed cannot come from UVs and lives in the data.
 * Deterministic, for content-addressed staging.
 */
import { PNG } from 'pngjs';
import { atlasCells } from '../../../sdk/src/tilemap/tilesetResolve';
import { copyPaddedRgba, type RgbaImage } from './atlasPixels';

export type { RgbaImage } from './atlasPixels';

/** Where an atlas's cells are, in the source image's own pixels (Tiled's model). */
export interface TilesetGrid {
    tileWidth: number;
    tileHeight: number;
    /** Border before the first cell, on every side. */
    margin: number;
    /** Gap between adjacent cells. */
    spacing: number;
    /** Cells per row. 0 or absent → derived from the image width. */
    columns?: number;
}

export interface ExtrudedTileset extends RgbaImage {
    /** Always `extrude`. */
    margin: number;
    /** Always `2 * extrude` — one border from each of the two cells it separates. */
    spacing: number;
    extrude: number;
    columns: number;
    rows: number;
}

/**
 * One texel: `GL_LINEAR` without mipmaps reaches at most one texel out of a cell.
 * Mip n would reach 2^n, which is why the renderer reads the number off the asset.
 */
export const DEFAULT_EXTRUDE = 1;

/** Uses the SDK's `atlasCells` so the import skips exactly the cells the engine skips. */
export function gridCells(img: RgbaImage, grid: TilesetGrid): { columns: number; rows: number } {
    const wide = atlasCells(img.width, grid.margin, grid.tileWidth, grid.spacing);
    const tall = atlasCells(img.height, grid.margin, grid.tileHeight, grid.spacing);
    // An authored column count may be NARROWER than the image (a tileset that
    // uses the left part of a sheet); it may not be wider, or ids would address
    // cells with no texels. The engine clamps the same way.
    const columns = grid.columns && grid.columns > 0 ? Math.min(grid.columns, wide) : wide;
    return { columns, rows: tall };
}

/**
 * Samples each source cell at clamped coordinates (per-cell `CLAMP_TO_EDGE`), which
 * gets the corners right too. Throws on a grid with no cells rather than emitting a
 * blank tileset.
 */
export function extrudeTileset(
    img: RgbaImage,
    grid: TilesetGrid,
    extrude: number = DEFAULT_EXTRUDE,
): ExtrudedTileset {
    const e = Math.max(0, Math.floor(extrude));
    const { columns, rows } = gridCells(img, grid);
    if (columns <= 0 || rows <= 0) {
        throw new Error(
            `tileset grid describes no cells: ${img.width}x${img.height} px, `
            + `tile ${grid.tileWidth}x${grid.tileHeight}, margin ${grid.margin}, spacing ${grid.spacing}`);
    }

    const cellW = grid.tileWidth + 2 * e;
    const cellH = grid.tileHeight + 2 * e;
    const outW = columns * cellW;
    const outH = rows * cellH;
    const page = { width: outW, height: outH, rgba: new Uint8Array(outW * outH * 4) };

    for (let row = 0; row < rows; row++) {
        const srcY0 = grid.margin + row * (grid.tileHeight + grid.spacing);
        const dstY0 = row * cellH;
        for (let col = 0; col < columns; col++) {
            const srcX0 = grid.margin + col * (grid.tileWidth + grid.spacing);
            const dstX0 = col * cellW;
            copyPaddedRgba(img, { x: srcX0, y: srcY0, width: grid.tileWidth, height: grid.tileHeight },
                page, dstX0 + e, dstY0 + e, e);
        }
    }

    // margin = e, spacing = 2e is the only layout that works: every cell needs its
    // own e-px border, and two neighbours contribute one each to the gap.
    return { ...page, margin: e, spacing: 2 * e, extrude: e, columns, rows };
}

export function decodeRgbaPng(png: Uint8Array): RgbaImage {
    const decoded = PNG.sync.read(Buffer.from(png));
    return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.data) };
}

