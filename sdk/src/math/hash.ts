// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hash.ts
 * @brief   FNV-1a and mulberry32. Cooked assets and saved seeds depend on their exact bits.
 */

export const FNV_OFFSET = 0x811c9dc5;

/** One FNV-1a round: folds a 32-bit word into the hash. */
export function fnv1aStep(hash: number, word: number): number {
    return Math.imul(hash ^ word, 0x01000193) >>> 0;
}

/** The FNV-1a hash of a string's UTF-16 code units, unsigned. */
export function fnv1a(text: string, basis: number = FNV_OFFSET): number {
    let h = basis >>> 0;
    for (let i = 0; i < text.length; i++) h = fnv1aStep(h, text.charCodeAt(i));
    return h;
}

/** The state after `state`, for a caller that keeps it itself. */
export function mulberry32Next(state: number): number {
    return (state + 0x6d2b79f5) | 0;
}

/** The number in [0, 1) that a mulberry32 state stands for. */
export function mulberry32At(state: number): number {
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** A stream of numbers in [0, 1): the same seed gives the same sequence on every host. */
export function mulberry32(seed: number): () => number {
    let state = seed | 0;
    return () => {
        state = mulberry32Next(state);
        return mulberry32At(state);
    };
}

/** Spreads neighbouring seeds apart before they start a stream. */
export function scrambleSeed(seed: number): number {
    return (seed * 2654435761 + 0x9e3779b9) >>> 0;
}
