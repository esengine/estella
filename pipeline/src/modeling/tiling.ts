// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  tiling.ts
 * @brief Noise that comes round again, for a picture laid over a surface more than once.
 *
 * Noise from a lattice whose cells wrap round has no edge to show a seam at. With a `lean`, the row past the last along y is
 * the first moved on that many cells along x, so a picture laid beside itself, moved on by the same each time, still meets
 * itself and no two neighbours show the same thing at the same place.
 */
import { hash3 } from './hash';

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const wrap = (i: number, n: number): number => ((i % n) + n) % n;

/** Gradient noise, near -1..1, that comes round again after @p px cells along x and @p py along y, moved on @p lean cells along x each time round y. */
export function repeating(x: number, y: number, px: number, py: number, seed: number, lean = 0): number {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const corner = (dx: number, dy: number): number => {
        const a = hash3(wrap(ix + dx + lean * Math.floor((iy + dy) / py), px), wrap(iy + dy, py), 3, seed) * Math.PI;
        return Math.cos(a) * (fx - dx) + Math.sin(a) * (fy - dy);
    };
    const u = fade(fx), v = fade(fy);
    const low = corner(0, 0) + (corner(1, 0) - corner(0, 0)) * u, high = corner(0, 1) + (corner(1, 1) - corner(0, 1)) * u;
    return (low + (high - low) * v) * 1.5;
}

/** The nearest and second-nearest of points scattered one to a cell, coming round after @p px by @p py cells, and a number (-1..1) for the nearest. */
export function scattered(x: number, y: number, px: number, py: number, seed: number, lean = 0): { f1: number; f2: number; which: number } {
    const ix = Math.floor(x), iy = Math.floor(y);
    let f1 = Infinity, f2 = Infinity, which = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const cx = wrap(ix + dx + lean * Math.floor((iy + dy) / py), px), cy = wrap(iy + dy, py);
        const d = Math.hypot(ix + dx + 0.5 + hash3(cx, cy, 1, seed) * 0.45 - x, iy + dy + 0.5 + hash3(cx, cy, 2, seed) * 0.45 - y);
        if (d < f1) { f2 = f1; f1 = d; which = hash3(cx, cy, 5, seed); } else if (d < f2) f2 = d;
    }
    return { f1, f2, which };
}
