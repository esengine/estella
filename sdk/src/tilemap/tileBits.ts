// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tileBits.ts
 * @brief   Per-cell tile encoding (13-bit id + 3 flip bits) and its D4 orientation algebra.
 *
 * The flags follow Tiled's convention so `.tmj` imports and authored tiles share one path.
 * The C++ `TilemapRenderPlugin` applies the same corner permutations; keep the base perms
 * below identical to it.
 */

import {
    TILE_ID_MASK, TILE_FLIP_H, TILE_FLIP_V, TILE_FLIP_D,
} from '../wasm/constants.generated';

/**
 * The cell encoding, generated from the C++ declarations. It is in the ABI layout hash, so
 * a binary and a bundle built from different values refuse each other.
 */
export { TILE_ID_MASK, TILE_FLIP_H, TILE_FLIP_V, TILE_FLIP_D };
export const TILE_FLAGS_MASK = TILE_FLIP_H | TILE_FLIP_V | TILE_FLIP_D;

/** Tiled's H / V / anti-diagonal flip bits. */
export interface TileFlags {
    flipH: boolean;
    flipV: boolean;
    flipD: boolean;
}

export const NO_FLAGS: TileFlags = { flipH: false, flipV: false, flipD: false };

/** The 1-based tile id of a raw cell (flip bits stripped); 0 = empty. */
export function tileIdOf(raw: number): number {
    return raw & TILE_ID_MASK;
}

export function tileFlagsOf(raw: number): TileFlags {
    return {
        flipH: (raw & TILE_FLIP_H) !== 0,
        flipV: (raw & TILE_FLIP_V) !== 0,
        flipD: (raw & TILE_FLIP_D) !== 0,
    };
}

/** Pack a tile id and flags into a raw cell; `id` is masked. */
export function encodeTile(id: number, flags: TileFlags = NO_FLAGS): number {
    let raw = id & TILE_ID_MASK;
    if (flags.flipH) raw |= TILE_FLIP_H;
    if (flags.flipV) raw |= TILE_FLIP_V;
    if (flags.flipD) raw |= TILE_FLIP_D;
    return raw;
}

/**
 * The four quad corners, indexed in the renderer's vertex order: 0=BL, 1=BR, 2=TR, 3=TL
 * (screen space, y-up). A "corner permutation" `p` means screen corner `i` samples the
 * atlas corner `p[i]`; identity `[0,1,2,3]` is the unflipped tile.
 */
type Perm = readonly [number, number, number, number];

const IDENT: Perm = [0, 1, 2, 3];
const P_H: Perm = [1, 0, 3, 2]; // mirror left/right  (BL↔BR, TL↔TR)
const P_V: Perm = [3, 2, 1, 0]; // mirror top/bottom  (BL↔TL, BR↔TR)
const P_D: Perm = [0, 3, 2, 1]; // anti-diagonal flip (TL↔BR), the Tiled "diagonal" bit
const P_ROT_CW: Perm = [1, 2, 3, 0]; // rotate the displayed tile 90° clockwise

/** Compose perms: `(compose(a,b))[i] = a[b[i]]` — apply `b` then `a`. */
function compose(a: Perm, b: Perm): Perm {
    return [a[b[0]], a[b[1]], a[b[2]], a[b[3]]];
}

/**
 * The atlas-corner permutation a cell's flags produce. Flags apply D first, then V, then H
 * — the order that makes (H,V,D) bijective onto the 8 D4 orientations and matches Tiled.
 */
export function orientationPerm(flags: TileFlags): Perm {
    let p: Perm = IDENT;
    if (flags.flipD) p = compose(P_D, p);
    if (flags.flipV) p = compose(P_V, p);
    if (flags.flipH) p = compose(P_H, p);
    return p;
}

const PERM_TO_FLAGS = new Map<string, TileFlags>();
for (let bits = 0; bits < 8; bits++) {
    const flags: TileFlags = {
        flipH: (bits & 1) !== 0,
        flipV: (bits & 2) !== 0,
        flipD: (bits & 4) !== 0,
    };
    PERM_TO_FLAGS.set(orientationPerm(flags).join(','), flags);
}

function flagsForPerm(p: Perm): TileFlags {
    return PERM_TO_FLAGS.get(p.join(',')) ?? NO_FLAGS;
}

// Find the old screen corner first, then the atlas corner it was sampling.
function transformFlags(screen: Perm, flags: TileFlags): TileFlags {
    return flagsForPerm(compose(orientationPerm(flags), screen));
}

export function flipFlagsH(flags: TileFlags): TileFlags {
    return transformFlags(P_H, flags);
}
export function flipFlagsV(flags: TileFlags): TileFlags {
    return transformFlags(P_V, flags);
}
export function rotateFlagsCW(flags: TileFlags): TileFlags {
    return transformFlags(P_ROT_CW, flags);
}
