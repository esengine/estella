// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    rockGrain.ts
 * @brief   The picture a rock is given with it: the grain of its stone, grey and repeating, laid over it from three sides.
 *
 * @details A rock's mesh holds its cuts and its chips and no more: stood beside, a face of it is a smooth grey. What stone has
 *          there is grain, and grain is the same all over, so it is one small picture repeated (a material's `detail`), which
 *          needs no uv and has no seam. This draws that picture for a kind of stone: speckle where it is crystalline, hairline
 *          cracks where it is brittle, laminations where it is bedded, which run level on every upright face because the
 *          picture's rows are the world's height there. Its middle grey changes nothing, so the rock keeps its paint.
 */
import { hash3 } from './hash';
import { OUTCROP_HABITS, type OutcropForm } from './outcrop';
import { ROCK_HABITS, ROCK_KINDS, type RockKind } from './rock';

export interface RockGrain {
    kind: RockKind;
    seed: number;
    /** How far its beds show as laminations, 0..1. */
    bedded: number;
    /** How far water has run down it and left its marks, 0..1: a face that stands in the weather. */
    streaks: number;
    /** Scene units one repeat of the picture covers. */
    size: number;
    /** How much it varies the colour and tilts the light: a material's `detail.strength` and `detail.bump`. */
    strength: number;
    bump: number;
}

/** Pixels along a side of the picture. */
export const ROCK_GRAIN_SIZE = 512;
/**
 * How the picture is to be imported: as numbers, and repeating. Said outright, as what a picture does past its edge when nothing
 * says is not the same on every backend, and a grain that stops at its edge is drawn out into stripes from there on.
 */
export const ROCK_GRAIN_IMPORT = { sRGB: false, wrapMode: 'repeat' } as const;

/** What each kind's stone is made of: how coarse its grain, how speckled, how cracked, how laminated. */
const STONE: Record<RockKind, { grain: number; speckle: number; cracks: number; beds: number }> = {
    boulder: { grain: 1, speckle: 0.8, cracks: 0.5, beds: 0 },
    slab: { grain: 0.8, speckle: 0.2, cracks: 0.2, beds: 1 },
    pebble: { grain: 0.4, speckle: 0.6, cracks: 0, beds: 0 },
    shard: { grain: 0.6, speckle: 0, cracks: 0.5, beds: 0.9 },
    column: { grain: 0.7, speckle: 0.6, cracks: 0.8, beds: 0 },
    crag: { grain: 1, speckle: 0.4, cracks: 0.8, beds: 0.45 },
};

/** The grain a `rock` step's stone has, on a model @p longest across. */
export function rockGrainOf(step: Record<string, unknown>, longest: number): RockGrain {
    const form = step.form as OutcropForm | undefined;
    const named = ROCK_KINDS.includes(step.kind as RockKind) ? step.kind as RockKind : undefined;
    const kind = named ?? (form && OUTCROP_HABITS[form] ? OUTCROP_HABITS[form].kind : 'boulder');
    const rough = typeof step.rough === 'number' ? step.rough : ROCK_HABITS[kind].rough;
    const tones = typeof step.tones === 'number' ? step.tones : 0.5;
    // A wall is all beds; elsewhere a caller who asked for strata asked for stone that has them.
    const streaks = form === 'wall' ? 0.8 : form === 'arch' || form === 'overhang' || form === 'stack' || kind === 'crag' || kind === 'column' ? 0.5 : 0;
    const bedded = form === 'wall' ? Math.max(0.8, STONE[kind].beds) : Math.max(STONE[kind].beds, typeof step.strata === 'number' ? step.strata : 0);
    // Laminations are drawn more than they are cut: tilted as hard as grain is, they read as courses of brick.
    return { kind, seed: typeof step.seed === 'number' ? step.seed : 1, bedded, streaks, size: longest * 0.4, strength: 0.3 + 0.4 * tones, bump: (0.3 + rough) * (1 - 0.4 * bedded) };
}

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const wrap = (i: number, n: number): number => ((i % n) + n) % n;

/** Gradient noise that comes round again after @p px by @p py cells: what lets a picture of it repeat with no seam. */
function repeating(x: number, y: number, px: number, py: number, seed: number): number {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const corner = (dx: number, dy: number): number => {
        const a = hash3(wrap(ix + dx, px), wrap(iy + dy, py), 3, seed) * Math.PI;
        return Math.cos(a) * (fx - dx) + Math.sin(a) * (fy - dy);
    };
    const u = fade(fx), v = fade(fy);
    const low = corner(0, 0) + (corner(1, 0) - corner(0, 0)) * u, high = corner(0, 1) + (corner(1, 1) - corner(0, 1)) * u;
    return (low + (high - low) * v) * 1.5;
}

/** The nearest and second-nearest of points scattered one to a cell, coming round after @p period cells, and a number for the nearest. */
function scattered(x: number, y: number, period: number, seed: number): { f1: number; f2: number; which: number } {
    const ix = Math.floor(x), iy = Math.floor(y);
    let f1 = Infinity, f2 = Infinity, which = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const cx = wrap(ix + dx, period), cy = wrap(iy + dy, period);
        const d = Math.hypot(ix + dx + 0.5 + hash3(cx, cy, 1, seed) * 0.45 - x, iy + dy + 0.5 + hash3(cx, cy, 2, seed) * 0.45 - y);
        if (d < f1) { f2 = f1; f1 = d; which = hash3(cx, cy, 5, seed); } else if (d < f2) f2 = d;
    }
    return { f1, f2, which };
}

/** The picture, RGBA from the top, grey in every channel: 128 where the stone is as painted, lighter and darker where its grain is. */
export function rockGrainPicture(size: number, grain: Pick<RockGrain, 'kind' | 'seed' | 'bedded'> & { streaks?: number }): Uint8Array {
    const stone = STONE[grain.kind], seed = grain.seed * 7 + 100, values = new Float32Array(size * size);
    let sum = 0;
    for (let j = 0; j < size; j++) {
        for (let i = 0; i < size; i++) {
            const u = i / size, v = j / size;
            let g = 0;
            // The grain itself, five sizes of it, the finest a few pixels across and the coarsest small enough that its repeat is not seen.
            for (let o = 0, cells = 10, amp = 0.36; o < 5; o++, cells *= 2, amp *= 0.7) g += stone.grain * amp * repeating(u * cells, v * cells, cells, cells, seed + o);
            if (grain.bedded > 0) {
                // Laminations: long along the picture and thin up it, and a finer set between them.
                // Some beds are marked and most are not: a lamination drawn as strong all the way up is a course of bricks.
                const marked = 0.35 + 0.65 * Math.max(0, repeating(u * 2, v * 6, 2, 6, seed + 13) + 0.35);
                g += grain.bedded * marked * (0.34 * repeating(u * 4, v * 26, 4, 26, seed + 11) + 0.18 * repeating(u * 7, v * 70, 7, 70, seed + 12));
            }
            if ((grain.streaks ?? 0) > 0) {
                // Where water runs down a face it leaves a dark line, wider at its head and broken along its length.
                const run = repeating(u * 13 + 0.6 * repeating(u * 3, v * 3, 3, 3, seed + 41), v * 1, 13, 1, seed + 42);
                const wet = Math.max(0, run - 0.3) * (0.5 + 0.5 * repeating(u * 6, v * 5, 6, 5, seed + 43));
                g -= grain.streaks! * 1.1 * wet;
            }
            if (stone.speckle > 0) {
                // Crystals: dark flecks and a few pale ones, each its own cell.
                const fleck = scattered(u * 44, v * 44, 44, seed + 21);
                // Each its own size, and faint: flecks all alike and strong are a rash of pimples under a low sun.
                const wide = 0.16 + 0.26 * Math.abs(fleck.which);
                if (fleck.f1 < wide && Math.abs(fleck.which) > 0.35) g += stone.speckle * (fleck.which > 0.55 ? 0.3 : -0.38) * (1 - fleck.f1 / wide);
            }
            if (stone.cracks > 0) {
                // Hairline cracks along where two cells meet, and only some of those: a crack ends.
                // In bedded stone they are fewer and wander more, so they do not rule it off into blocks with its beds.
                const few = grain.bedded > 0.3 ? 3 : 5, bend = grain.bedded > 0.3 ? 0.45 : 0.2;
                const cell = scattered(u * few + bend * repeating(u * 9, v * 9, 9, 9, seed + 31), v * few + bend * repeating(u * 9, v * 9, 9, 9, seed + 32), few, seed + 33);
                const edge = cell.f2 - cell.f1, runs = repeating(u * 4, v * 4, 4, 4, seed + 34);
                if (edge < 0.03 && runs > (grain.bedded > 0.3 ? 0.05 : -0.15)) g -= stone.cracks * 0.9 * (1 - edge / 0.03) * Math.min(1, (runs + 0.15) * 4);
            }
            values[j * size + i] = g;
            sum += g;
        }
    }
    const mean = sum / values.length, rgba = new Uint8Array(size * size * 4);
    for (let n = 0; n < values.length; n++) {
        const grey = Math.max(0, Math.min(255, Math.round(128 + (values[n]! - mean) * 150)));
        rgba[n * 4] = grey; rgba[n * 4 + 1] = grey; rgba[n * 4 + 2] = grey; rgba[n * 4 + 3] = 255;
    }
    return rgba;
}
