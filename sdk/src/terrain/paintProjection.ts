// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Dirty } from './sculpt';
import type { Splat } from './source';

export const gridFraction = (i: number, count: number): number => count === 1 ? 0.5 : i / (count - 1);
export const gridFootprint = (i: number, count: number): number => Math.min(1, Math.max(0, i / Math.max(count - 1, 1)));

/** The output samples whose linear filter can read a changed fine sample. */
export function filteredSamples(first: number, last: number, count: number, samples: number): [number, number] | null {
    if (count === 1) {
        const centre = (samples - 1) / 2;
        return centre >= first - 1 && centre <= last + 1 ? [0, 0] : null;
    }
    const lo = Math.max(Math.ceil((first - 1) * (count - 1) / (samples - 1)), 0);
    const hi = Math.min(Math.floor((last + 1) * (count - 1) / (samples - 1)), count - 1);
    return lo <= hi ? [lo, hi] : null;
}

interface PaintChange {
    width: number;
    height: number;
    previous: Uint8Array;
    next: ArrayLike<number>;
    hit: Dirty;
}

interface PaintPlacement { x: number; z: number; cellsX: number; cellsZ: number }

/** Applies only the interpolated brush delta, leaving the authored map's resolution and unpainted detail intact. */
export function projectPaintChange(target: Splat, change: PaintChange, place: PaintPlacement, keep: (span: Dirty) => void): Dirty | null {
    const { width, height, previous, next, hit } = change;
    const { x, z, cellsX, cellsZ } = place;
    const cols = filteredSamples(hit.i0 - x, hit.i1 - x, target.width, cellsX + 1);
    const rows = filteredSamples(hit.j0 - z, hit.j1 - z, target.height, cellsZ + 1);
    if (!cols || !rows) return null;
    const span = { i0: cols[0], i1: cols[1], j0: rows[0], j1: rows[1] };
    let changed = false;
    for (let j = span.j0; j <= span.j1; j++) for (let i = span.i0; i <= span.i1; i++) {
        const px = x + gridFraction(i, target.width) * cellsX, pz = z + gridFraction(j, target.height) * cellsZ;
        if (px < 0 || px > width - 1 || pz < 0 || pz > height - 1) continue;
        const i0 = Math.floor(px), j0 = Math.floor(pz), fx = px - i0, fz = pz - j0;
        const i1 = Math.min(i0 + 1, width - 1), j1 = Math.min(j0 + 1, height - 1);
        const left = (j0 * width + i0) * 4, right = (j0 * width + i1) * 4;
        const back = (j1 * width + i0) * 4, front = (j1 * width + i1) * 4;
        const to = (j * target.width + i) * 4;
        for (let c = 0; c < 4; c++) {
            const top = (next[left + c]! - previous[left + c]!) * (1 - fx) + (next[right + c]! - previous[right + c]!) * fx;
            const bottom = (next[back + c]! - previous[back + c]!) * (1 - fx) + (next[front + c]! - previous[front + c]!) * fx;
            const value = Math.min(255, Math.max(0, Math.round(target.pixels[to + c]! + top * (1 - fz) + bottom * fz)));
            if (value === target.pixels[to + c]) continue;
            if (!changed) keep(span);
            changed = true;
            target.pixels[to + c] = value;
        }
    }
    return changed ? span : null;
}
