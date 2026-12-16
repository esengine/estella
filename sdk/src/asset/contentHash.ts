// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    contentHash.ts
 * @brief   XXH64 content hash behind `contentHash`, shared by the cook and the runtime integrity check.
 * @details Canonical XXH64 (`XXH64("") == 0xEF46DB3751D8E999`), so `xxhsum` tools can verify it. No deps, and no BigInt on the
 *          hashing path: every export hashes every file it ships, and a device every file it downloads, and arithmetic on
 *          BigInt made a value on the heap for each step of each eight bytes.
 */

// A 64-bit value is a high and a low unsigned half. The operations leave theirs in `out`: an array of the engine's own,
// because a half past the small-integer range put in a variable of the module is a new number on the heap.
const out = new Uint32Array(2);

// Canonical XXH64 primes, as halves.
const P1H = 0x9e3779b1, P1L = 0x85ebca87;
const P2H = 0xc2b2ae3d, P2L = 0x27d4eb4f;
const P3H = 0x165667b1, P3L = 0x9e3779f9;
const P4H = 0x85ebca77, P4L = 0xc2b2ae63;
const P5H = 0x27d4eb2f, P5L = 0x165667c5;

/** The low 64 bits of the product. */
function mul(ah: number, al: number, bh: number, bl: number): void {
    const a0 = al & 0xffff, a1 = al >>> 16, b0 = bl & 0xffff, b1 = bl >>> 16;
    const p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0;
    const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
    out[1] = ((mid << 16) | (p00 & 0xffff)) >>> 0;
    out[0] = (a1 * b1 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16) + Math.imul(ah, bl) + Math.imul(al, bh)) >>> 0;
}

function add(ah: number, al: number, bh: number, bl: number): void {
    const sum = al + bl;
    out[1] = sum >>> 0;
    out[0] = (ah + bh + (sum > 0xffffffff ? 1 : 0)) >>> 0;
}

/** `by` is 1..31. */
function rotl(h: number, l: number, by: number): void {
    out[0] = ((h << by) | (l >>> (32 - by))) >>> 0;
    out[1] = ((l << by) | (h >>> (32 - by))) >>> 0;
}

function round(ah: number, al: number, ih: number, il: number): void {
    mul(ih, il, P2H, P2L);
    add(ah, al, out[0], out[1]);
    rotl(out[0], out[1], 31);
    mul(out[0], out[1], P1H, P1L);
}

/** `h ^= round(0, v); h = h * PRIME1 + PRIME4`, from the value in `hi`/`lo`. */
function mergeRound(vh: number, vl: number): void {
    const ah = out[0], al = out[1];
    round(0, 0, vh, vl);
    mul((ah ^ out[0]) >>> 0, (al ^ out[1]) >>> 0, P1H, P1L);
    add(out[0], out[1], P4H, P4L);
}

/** Unsigned 32-bit little-endian read. `>>> 0` defeats JS's signed bit-ops. */
function readU32LE(b: Uint8Array, p: number): number {
    return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
}

/** Leaves the hash of `data` in `hi`/`lo`. */
function hash(data: Uint8Array, seedH: number, seedL: number): void {
    const len = data.length;
    let p = 0;

    if (len >= 32) {
        add(seedH, seedL, P1H, P1L);
        add(out[0], out[1], P2H, P2L);
        let v1h = out[0], v1l = out[1];
        add(seedH, seedL, P2H, P2L);
        let v2h = out[0], v2l = out[1];
        let v3h = seedH, v3l = seedL;
        // seed - PRIME1, as the sum of the seed and the prime's two's complement.
        add(seedH, seedL, ~P1H >>> 0, ~P1L >>> 0);
        add(out[0], out[1], 0, 1);
        let v4h = out[0], v4l = out[1];
        const limit = len - 32;
        do {
            round(v1h, v1l, readU32LE(data, p + 4), readU32LE(data, p)); v1h = out[0]; v1l = out[1]; p += 8;
            round(v2h, v2l, readU32LE(data, p + 4), readU32LE(data, p)); v2h = out[0]; v2l = out[1]; p += 8;
            round(v3h, v3l, readU32LE(data, p + 4), readU32LE(data, p)); v3h = out[0]; v3l = out[1]; p += 8;
            round(v4h, v4l, readU32LE(data, p + 4), readU32LE(data, p)); v4h = out[0]; v4l = out[1]; p += 8;
        } while (p <= limit);

        rotl(v1h, v1l, 1);
        let h = out[0], l = out[1];
        rotl(v2h, v2l, 7);
        add(h, l, out[0], out[1]); h = out[0]; l = out[1];
        rotl(v3h, v3l, 12);
        add(h, l, out[0], out[1]); h = out[0]; l = out[1];
        rotl(v4h, v4l, 18);
        add(h, l, out[0], out[1]);
        mergeRound(v1h, v1l);
        mergeRound(v2h, v2l);
        mergeRound(v3h, v3l);
        mergeRound(v4h, v4l);
    } else {
        add(seedH, seedL, P5H, P5L);
    }

    add(out[0], out[1], Math.floor(len / 0x100000000), len >>> 0);

    // Tail: 8-byte, then 4-byte, then per-byte.
    while (p + 8 <= len) {
        const h = out[0], l = out[1];
        round(0, 0, readU32LE(data, p + 4), readU32LE(data, p));
        rotl((h ^ out[0]) >>> 0, (l ^ out[1]) >>> 0, 27);
        mul(out[0], out[1], P1H, P1L);
        add(out[0], out[1], P4H, P4L);
        p += 8;
    }
    if (p + 4 <= len) {
        const h = out[0], l = out[1];
        mul(0, readU32LE(data, p), P1H, P1L);
        rotl((h ^ out[0]) >>> 0, (l ^ out[1]) >>> 0, 23);
        mul(out[0], out[1], P2H, P2L);
        add(out[0], out[1], P3H, P3L);
        p += 4;
    }
    while (p < len) {
        const h = out[0], l = out[1];
        mul(0, data[p], P5H, P5L);
        rotl((h ^ out[0]) >>> 0, (l ^ out[1]) >>> 0, 11);
        mul(out[0], out[1], P1H, P1L);
        p += 1;
    }

    // Final avalanche: h ^= h >> 33, * PRIME2, h ^= h >> 29, * PRIME3, h ^= h >> 32.
    out[1] = (out[1] ^ (out[0] >>> 1)) >>> 0;
    mul(out[0], out[1], P2H, P2L);
    out[1] = (out[1] ^ ((out[1] >>> 29) | (out[0] << 3))) >>> 0;
    out[0] = (out[0] ^ (out[0] >>> 29)) >>> 0;
    mul(out[0], out[1], P3H, P3L);
    out[1] = (out[1] ^ out[0]) >>> 0;
}

const hex32 = (v: number): string => v.toString(16).padStart(8, '0');

/** Lower-case, zero-padded 16-hex-digit XXH64 — the canonical `contentHash` string. */
export function contentHashHex(data: Uint8Array): string {
    hash(data, 0, 0);
    return hex32(out[0]) + hex32(out[1]);
}

/**
 * Canonical XXH64 of `data` as an exact unsigned 64-bit {@link bigint}.
 * Deterministic across engines; `seed` defaults to 0 (the manifest convention).
 * For a host with BigInt; {@link contentHashHex} is the same number without it.
 */
export function xxh64(data: Uint8Array, seed?: bigint): bigint {
    if (seed === undefined) {
        hash(data, 0, 0);
    } else {
        const half = BigInt(0xffffffff);
        hash(data, Number((seed >> BigInt(32)) & half), Number(seed & half));
    }
    return BigInt(`0x${hex32(out[0])}${hex32(out[1])}`);
}

/**
 * Convenience over {@link contentHashHex} that also accepts a string (hashed as
 * UTF-8). Build-time only — `TextEncoder` is a Node/browser global.
 */
export function contentHashOf(data: Uint8Array | string): string {
    return contentHashHex(typeof data === 'string' ? new TextEncoder().encode(data) : data);
}
