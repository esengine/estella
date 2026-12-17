// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  landBranch.ts — a land shaped along more than one way: what a step's ground is, kept for a later step to start from, and
 *        two grounds made one.
 *
 * A step runs over the ground the one before it left, or over the ground the step its `input` names left (none: flat ground at
 * 0, a way of its own). Everything a step may change travels with the ground, so a later step reads the branch it is on.
 */

/** What a step leaves behind: the heights and everything that was laid with them. */
export interface LandState {
    h: Float32Array;
    riverD: Float32Array | null;
    roadD: Float32Array | null;
    lakeD: Float32Array | null;
    coastD: Float32Array | null;
    shaped: Float32Array | null;
    snow: Float32Array | null;
}

/** How two grounds are made one: the higher, the lower, one laid on the other, or a share of each. */
export type CombineMode = 'max' | 'min' | 'add' | 'blend';
export const COMBINE_MODES: readonly CombineMode[] = ['max', 'min', 'add', 'blend'];

/** A copy of `s` that nothing done to `s` afterwards reaches. */
export function copyState(s: LandState): LandState {
    const copy = (v: Float32Array | null): Float32Array | null => (v ? Float32Array.from(v) : null);
    return { h: Float32Array.from(s.h), riverD: copy(s.riverD), roadD: copy(s.roadD), lakeD: copy(s.lakeD), coastD: copy(s.coastD), shaped: copy(s.shaped), snow: copy(s.snow) };
}

/**
 * Takes `other` into `into` by `mode`, at each sample as much as `share` says (0 none, 1 wholly). What was laid follows the
 * ground it came with: the water and roads of both are there, and what erosion and snow did goes with whichever ground shows.
 */
export function combineInto(into: LandState, other: LandState, mode: CombineMode, share: (k: number) => number): void {
    const n = into.h.length;
    // How much of the other's ground is the ground that results, at each sample.
    const taken = new Float32Array(n);
    for (let k = 0; k < n; k++) {
        const m = share(k);
        if (m <= 0) continue;
        const a = into.h[k]!, b = other.h[k]!;
        const to = mode === 'max' ? Math.max(a, b) : mode === 'min' ? Math.min(a, b) : mode === 'add' ? a + b : b;
        into.h[k] = a + (to - a) * m;
        taken[k] = mode === 'blend' ? m : mode === 'add' ? 0 : to === b && to !== a ? m : 0;
    }
    for (const key of ['riverD', 'roadD', 'lakeD', 'coastD'] as const) {
        const theirs = other[key];
        if (!theirs) continue;
        const mine = into[key];
        if (!mine) into[key] = Float32Array.from(theirs);
        else for (let k = 0; k < n; k++) mine[k] = Math.min(mine[k]!, theirs[k]!);
    }
    for (const key of ['shaped', 'snow'] as const) {
        if (!into[key] && !other[key]) continue;
        const mine = into[key] ?? new Float32Array(n), theirs = other[key];
        for (let k = 0; k < n; k++) {
            const b = theirs ? theirs[k]! : 0;
            // Laid on: what was done to both grounds is there in the sum.
            mine[k] = mode === 'add' ? (key === 'snow' ? Math.max(mine[k]!, b * share(k)) : mine[k]! + b * share(k)) : mine[k]! + (b - mine[k]!) * taken[k]!;
        }
        into[key] = mine;
    }
}
