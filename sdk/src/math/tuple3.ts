// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tuple3.ts
 * @brief   Vector math over `[x, y, z]` tuples, the form meshes and bakes hold points in. `v3` is the `{x, y, z}` form.
 */

type In = readonly [number, number, number];
type Out = [number, number, number];

export const add = (a: In, b: In): Out => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: In, b: In): Out => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: In, s: number): Out => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: In, b: In): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: In, b: In): Out => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: In): number => Math.hypot(a[0], a[1], a[2]);

/** Unit vector, or a copy of `fallback` for one no longer than `epsilon`. */
export function normalizeOr(a: In, fallback: In, epsilon = 0): Out {
    const l = length(a);
    return l > epsilon ? [a[0] / l, a[1] / l, a[2] / l] : [fallback[0], fallback[1], fallback[2]];
}

/** Unit vector, or zero for a zero vector. */
export const normalize = (a: In): Out => normalizeOr(a, [0, 0, 0]);
