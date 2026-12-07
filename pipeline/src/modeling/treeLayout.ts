// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  treeLayout.ts — where things lie in a tree's picture, and the dice a tree is grown by.
 *
 *        One picture serves a whole tree: its bark along the top, a block of solid white beside it, and under them the square its
 *        leaf cards show. Whatever grows a tree and whatever draws its picture read the same places from here.
 */

/**
 * Shares of the picture's side: the bark [x, y, wide, high] and a block of solid white along its top, and under them the square
 * [x, y, side] a leaf card shows, clear of every edge: a picture is read round its edges.
 */
export const BARK_AT = [0, 0, 0.68, 0.14] as const, SOLID = [0.72, 0, 0.28, 0.14] as const, TUFT = [0.14, 0.22, 0.72] as const;
/** A place in the picture, x from its left and y from its top as it is drawn, as the UV that reads it: a mesh's v runs up from the picture's foot. */
export const reads = (x: number, y: number): readonly [number, number] => [x, 1 - y];
export const SOLID_AT = reads(SOLID[0] + SOLID[2] / 2, SOLID[1] + SOLID[3] / 2);
/** How far inside the bark's block a face reads, so no corner takes the picture beside it. */
export const BARK_INSET = 0.012;

/** Up and back between 0 and 1, once a unit: a picture laid this way meets itself at every turn, whatever its edges are. */
export const fold = (x: number): number => 1 - Math.abs(2 * (x - Math.floor(x)) - 1);

export function dice(seed: number): () => number {
    let s = (Math.imul(seed | 0, 2654435761) ^ 0x9e3779b9) >>> 0;
    return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
