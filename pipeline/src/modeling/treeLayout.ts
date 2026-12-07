// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  treeLayout.ts — where things lie in a tree's picture, and the dice a tree is grown by.
 *
 *        One picture serves a whole tree: its bark in a band right across the top, a band of solid white under that, and under
 *        them the square its leaf cards show. The bark goes right across because it is laid along a stem again and again, each time
 *        the picture's whole width, and so has to meet itself from one side of the picture to the other. Whatever grows a tree and whatever draws its picture read the same places from here.
 */

/**
 * Shares of the picture's side: the bark [x, y, wide, high] and the solid white under it, each the picture's whole width, and under
 * them the square [x, y, side] a leaf card shows, clear of every edge: a picture is read round its edges.
 */
export const BARK_AT = [0, 0, 1, 0.12] as const, SOLID = [0, 0.12, 1, 0.08] as const, TUFT = [0.14, 0.22, 0.72] as const;
/**
 * Pixels along a side of the picture a tree is written with, and of the relief that goes with it. The bark is a seventh of its
 * height and is laid a sixth of the way round a trunk: at this size that is some five hundred texels to a metre along an oak's trunk,
 * and at half of it a trunk stood beside is a blur.
 */
export const TREE_PICTURE_SIZE = 1024;
/** A place in the picture, x from its left and y from its top as it is drawn, as the UV that reads it: a mesh's v runs up from the picture's foot. */
export const reads = (x: number, y: number): readonly [number, number] => [x, 1 - y];
export const SOLID_AT = reads(SOLID[0] + SOLID[2] / 2, SOLID[1] + SOLID[3] / 2);
/**
 * How far along the picture the bark is moved on each time its band is laid again round a stem, as a share of the picture's width:
 * the band's upper edge is drawn as its lower edge moved on by this, so the bark still meets itself, and the same ridge is never
 * beside itself. Three bands on, half way round a trunk, it is back in step. A stem takes the band a multiple of three times round, or once.
 */
export const BARK_STEP = 1 / 3;
/** How far inside the bark's block a face reads, so no corner takes the picture beside it. */
export const BARK_INSET = 0.012;

/** Up and back between 0 and 1, once a unit: a picture laid this way meets itself at every turn, whatever its edges are. */
export const fold = (x: number): number => 1 - Math.abs(2 * (x - Math.floor(x)) - 1);

export function dice(seed: number): () => number {
    let s = (Math.imul(seed | 0, 2654435761) ^ 0x9e3779b9) >>> 0;
    return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
