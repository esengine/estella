// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    scalar.ts
 * @brief   Scalar math: clamp, lerp, remap, smoothstep and angles.
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function nextPowerOf2(n: number): number {
    let p = 1;
    while (p < n) p *= 2;
    return p;
}

/** The signed shortest way from `from` to `to`, in degrees. */
export function shortestAngleDelta(from: number, to: number): number {
    let delta = (to - from) % 360;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    return delta;
}

/** Clamp `x` to [min, max]. */
export function clamp(x: number, min: number, max: number): number {
    return x < min ? min : x > max ? max : x;
}

/** Clamp `x` to [0, 1]. */
export function clamp01(x: number): number {
    return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Linear interpolate a→b by t (t is not clamped). */
export function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

/** `x` less its floor, in [0, 1). */
export function fract(x: number): number {
    return x - Math.floor(x);
}

/** Hermite smoothstep of `x` from `edge0` to `edge1` (clamped, the edges in either order); equal edges are a step. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
    if (edge0 === edge1) return x < edge0 ? 0 : 1;
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
}

export const scalar = {
    clamp,
    clamp01,
    lerp,
    /** Inverse of lerp: the t for which lerp(a,b,t)===value (0 if a===b). */
    inverseLerp(a: number, b: number, value: number): number {
        return a === b ? 0 : (value - a) / (b - a);
    },
    /** Map `value` from [inMin,inMax] onto [outMin,outMax]. */
    remap(value: number, inMin: number, inMax: number, outMin: number, outMax: number): number {
        return outMin + (outMax - outMin) * (inMin === inMax ? 0 : (value - inMin) / (inMax - inMin));
    },
    deg2rad(deg: number): number { return deg * DEG2RAD; },
    rad2deg(rad: number): number { return rad * RAD2DEG; },
    /** Within `epsilon` (default 1e-6). */
    approximately(a: number, b: number, epsilon = 1e-6): boolean {
        return Math.abs(a - b) <= epsilon;
    },
    smoothstep,
    /** Euclidean modulo — result has the sign of `n` (unlike JS `%`). */
    mod(x: number, n: number): number {
        return ((x % n) + n) % n;
    },
    sign(x: number): number {
        return x > 0 ? 1 : x < 0 ? -1 : 0;
    },
} as const;
