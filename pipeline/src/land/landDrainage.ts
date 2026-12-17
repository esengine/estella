// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  landDrainage.ts — where a land's water goes, and what the water does to it.
 *
 * Rain that falls on a slope runs to the lowest ground beside it, and so on down until it leaves the land: every sample has one
 * sample it drains to, and the samples joined that way are trees whose trunks are the rivers. How much ground drains through a
 * sample is how much water passes it. A stream cuts faster the more water it carries and the steeper it falls, so a step in its
 * bed travels upstream, fast in a trunk and slowly in a rill: that is what turns a lump of noise into valleys that branch, with
 * ridges standing between them. The sides of what it cuts fall in until they are no steeper than loose rock lies.
 *
 * All of it is arithmetic over a square grid of heights in world units, row 0 the least z, the same every time for the same seed.
 * Grids larger than {@link WORK_SIDE} a side are worked on at that size and what changed is laid back over the whole.
 */

/** The most samples a side the water is worked out over: a drainage is a shape of the whole land, not of its finest sample. */
export const WORK_SIDE = 1025;

const DX = [1, 1, 0, -1, -1, -1, 0, 1], DZ = [0, 1, 1, 1, 0, -1, -1, -1];

function hash(a: number, b: number, seed: number): number {
    let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

/** A grid of heights at `side` samples a side, from one at `n`: each sample the mean of the ground it stands for. */
export function shrinkGrid(h: Float32Array, n: number, side: number): Float32Array {
    if (side === n) return Float32Array.from(h);
    const f = (n - 1) / (side - 1), half = Math.floor(f / 2), out = new Float32Array(side * side);
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
        const ci = i * f, cj = j * f;
        let sum = 0, count = 0;
        for (let b = Math.max(cj - half, 0); b <= Math.min(cj + half, n - 1); b++) for (let a = Math.max(ci - half, 0); a <= Math.min(ci + half, n - 1); a++) { sum += h[b * n + a]!; count++; }
        out[j * side + i] = sum / count;
    }
    return out;
}

/** A grid at `side` samples a side read at `n`, between its samples. */
export function growGrid(v: Float32Array, side: number, n: number): Float32Array {
    if (side === n) return Float32Array.from(v);
    const f = (side - 1) / (n - 1), out = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
        const y = Math.min(j * f, side - 1.001), b = Math.floor(y), t = y - b;
        for (let i = 0; i < n; i++) {
            const x = Math.min(i * f, side - 1.001), a = Math.floor(x), s = x - a, k = b * side + a;
            const top = v[k]! + (v[k + 1]! - v[k]!) * s, bottom = v[k + side]! + (v[k + side + 1]! - v[k + side]!) * s;
            out[j * n + i] = top + (bottom - top) * t;
        }
    }
    return out;
}

/** The side a grid of `n` is worked at: `n` halved until it is no more than {@link WORK_SIDE}. */
export function workSide(n: number, most = WORK_SIDE): number {
    let side = n;
    while (side > most && (side - 1) % 2 === 0) side = (side - 1) / 2 + 1;
    return side;
}

/**
 * The order water leaves a land in: from where it can leave (the edge, ground under the sea) the lowest ground not yet reached is
 * taken next, each sample remembering the neighbour it was reached from. A hollow is reached over its lowest rim and drains over it;
 * level ground is crossed a little differently for every `seed`. Returns `order` (first reached to last), `rank` (each sample's
 * place in it), `out` (its way out, -1 where the water has left) and `level` (the height water stands at: the ground, or a rim).
 */
export function floodOrder(h: Float32Array, n: number, sea: number, seed = 1): { order: Int32Array; rank: Int32Array; out: Int32Array; level: Float64Array } {
    const total = n * n;
    let low = Infinity, high = -Infinity;
    for (const v of h) { if (v < low) low = v; if (v > high) high = v; }
    // What a level stretch is taken to rise by from one sample to the next: far under anything a height can show.
    const rise = Math.max(high - low, 1) * 1e-7;
    const level = new Float64Array(total), out = new Int32Array(total).fill(-1), rank = new Int32Array(total), order = new Int32Array(total);
    const seen = new Uint8Array(total), heap = new Int32Array(total), keys = new Float64Array(total), turn = new Int32Array(total);
    let size = 0, turns = 0;
    // Of two samples at one level the one found first goes first: across the flat of a filled hollow the water then takes the
    // shortest way to the rim, where any other order would send it wandering. A sample's level and its turn are kept in the heap
    // beside it, so sifting reads three arrays in step and never the grid.
    const push = (c: number): void => {
        const key = level[c]!, mine = turns++;
        let at = size++;
        while (at > 0) {
            const up = (at - 1) >> 1, other = keys[up]!;
            if (other < key || (other === key && turn[up]! < mine)) break;
            heap[at] = heap[up]!; keys[at] = other; turn[at] = turn[up]!; at = up;
        }
        heap[at] = c; keys[at] = key; turn[at] = mine;
    };
    const pop = (): number => {
        const top = heap[0]!;
        size--;
        const last = heap[size]!, key = keys[size]!, mine = turn[size]!;
        let at = 0;
        for (;;) {
            let child = at * 2 + 1;
            if (child >= size) break;
            let low = keys[child]!, first = turn[child]!;
            if (child + 1 < size) {
                const other = keys[child + 1]!, next = turn[child + 1]!;
                if (other < low || (other === low && next < first)) { child++; low = other; first = next; }
            }
            if (key < low || (key === low && mine < first)) break;
            heap[at] = heap[child]!; keys[at] = low; turn[at] = first; at = child;
        }
        heap[at] = last; keys[at] = key; turn[at] = mine;
        return top;
    };
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const c = j * n + i;
        if (i === 0 || j === 0 || i === n - 1 || j === n - 1 || h[c]! < sea) { level[c] = h[c]!; seen[c] = 1; push(c); }
    }
    let count = 0;
    while (size > 0) {
        const c = pop(), i = c % n, j = (c - i) / n;
        rank[c] = count; order[count++] = c;
        for (let d = 0; d < 8; d++) {
            const a = i + DX[d]!, b = j + DZ[d]!;
            if (a < 0 || b < 0 || a >= n || b >= n) continue;
            const nb = b * n + a;
            if (seen[nb]) continue;
            seen[nb] = 1;
            level[nb] = Math.max(h[nb]!, level[c]! + rise * (0.25 + hash(a, b, seed)));
            out[nb] = c;
            push(nb);
        }
    }
    return { order, rank, out, level };
}

/**
 * The sample each sample drains to. Of the neighbours water may run to (those reached before it), it takes the steepest way down;
 * with a `seed` it takes each by chance, a steeper one far more often, so water on an even slope does not run in ruled lines along
 * the grid. Where no neighbour is lower (a hollow's floor), it follows the way out the flood found.
 */
export function drainTo(h: Float32Array, n: number, cellX: number, cellZ: number, flood: ReturnType<typeof floodOrder>, seed?: number): Int32Array {
    const to = new Int32Array(n * n);
    const runs = DX.map((dx, d) => Math.hypot(dx * cellX, DZ[d]! * cellZ));
    const weights = new Float64Array(8), which = new Int32Array(8);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const c = j * n + i, way = flood.out[c]!;
        to[c] = way;
        if (way < 0) continue;
        let found = 0, sum = 0, best = 0, bestAt = -1;
        for (let d = 0; d < 8; d++) {
            const a = i + DX[d]!, b = j + DZ[d]!;
            if (a < 0 || b < 0 || a >= n || b >= n) continue;
            const nb = b * n + a;
            if (flood.rank[nb]! >= flood.rank[c]!) continue;
            const slope = (h[c]! - h[nb]!) / runs[d]!;
            if (slope <= 0) continue;
            if (slope > best) { best = slope; bestAt = nb; }
            const w = slope * slope * slope * slope;
            weights[found] = w; which[found++] = nb; sum += w;
        }
        if (bestAt < 0) continue;
        if (seed === undefined) { to[c] = bestAt; continue; }
        let pick = hash(i, j, seed) * sum;
        to[c] = which[found - 1]!;
        for (let k = 0; k < found; k++) {
            pick -= weights[k]!;
            if (pick <= 0) { to[c] = which[k]!; break; }
        }
    }
    return to;
}

/**
 * How many samples' rain passes through each sample, its own among it: the last reached first, each giving what it gathered to the
 * ground below it. A sample shares its water among every lower neighbour, the steeper the more, so across an even slope water
 * spreads as a sheet and is not drawn into lines along the grid, and where the ground folds it runs together into a bed.
 */
export function gatherWater(h: Float32Array, n: number, cellX: number, cellZ: number, flood: ReturnType<typeof floodOrder>): Float32Array {
    const gathered = new Float32Array(n * n).fill(1);
    const runs = DX.map((dx, d) => Math.hypot(dx * cellX, DZ[d]! * cellZ));
    const weights = new Float64Array(8), which = new Int32Array(8);
    for (let at = flood.order.length - 1; at >= 0; at--) {
        const c = flood.order[at]!, way = flood.out[c]!;
        if (way < 0) continue;
        const i = c % n, j = (c - i) / n;
        let found = 0, sum = 0;
        for (let d = 0; d < 8; d++) {
            const a = i + DX[d]!, b = j + DZ[d]!;
            if (a < 0 || b < 0 || a >= n || b >= n) continue;
            const nb = b * n + a;
            if (flood.rank[nb]! >= at) continue;
            const slope = (h[c]! - h[nb]!) / runs[d]!;
            if (slope <= 0) continue;
            const w = slope * slope * slope;
            weights[found] = w; which[found++] = nb; sum += w;
        }
        if (found === 0) { gathered[way] = gathered[way]! + gathered[c]!; continue; }
        const share = gathered[c]! / sum;
        for (let k = 0; k < found; k++) { const nb = which[k]!; gathered[nb] = gathered[nb]! + weights[k]! * share; }
    }
    return gathered;
}

/**
 * Holds every sample of `H` no higher than its slope lets it stand over the ground beside it: `keep` is the most each may rise
 * over a unit of run, whichever way the fall lies. One pass over the grid from the corner (`fromX`, `fromZ`); passes from all four
 * corners in turn bring a cliff down to an even face, a cone round a pit and not a pyramid along the grid. Samples in `fixed` stay.
 */
function settleSlopes(H: Float32Array, side: number, cx: number, cz: number, keep: Float32Array, fixed: Int32Array, fromX: 1 | -1, fromZ: 1 | -1): void {
    const ix = 1 / (cx * cx), iz = 1 / (cz * cz), far = Infinity;
    for (let b = 0; b < side; b++) {
        const j = fromZ === 1 ? b : side - 1 - b;
        for (let a = 0; a < side; a++) {
            const i = fromX === 1 ? a : side - 1 - a, c = j * side + i;
            if (fixed[c]! < 0) continue;
            const x = Math.min(i > 0 ? H[c - 1]! : far, i < side - 1 ? H[c + 1]! : far), z = Math.min(j > 0 ? H[c - side]! : far, j < side - 1 ? H[c + side]! : far);
            const s = keep[c]!;
            // Standing on the lower neighbour alone, or on both where the fall lies between them.
            let most = Math.min(x + s * cx, z + s * cz);
            const qa = ix + iz, qb = x * ix + z * iz, qc = x * x * ix + z * z * iz - s * s, inside = qb * qb - qa * qc;
            if (inside >= 0) { const both = (qb + Math.sqrt(inside)) / qa; if (both >= Math.max(x, z)) most = both; }
            if (H[c]! > most) H[c] = most;
        }
    }
}

/** How snow falls on a land and comes to rest. */
export interface SnowParams {
    /** The height snow lies above, and the rise over which it comes to its full depth. */
    above: number;
    fade: number;
    /** How deep it falls on level ground. */
    depth: number;
    /** The steepest it rests, in degrees: on steeper ground it slides to what holds it. */
    slide: number;
}

/** How many times the ground is smoothed to tell a rib from a hollow for the wind. */
const WIND_PASSES = 12;
/** How many times sliding snow is handed on downhill, and how many times it is then evened by the wind. */
const SLIDE_PASSES = 160;
const DRIFT_PASSES = 2;

/**
 * How deep snow lies on each sample of `h`, world units: fallen above the snow line, slid off what is too steep to hold it and
 * gathered in the gullies and at the feet of faces below. `where`, 0 to 1 a sample, says how much of the fall each gets.
 */
export function landSnow(h: Float32Array, n: number, cellX: number, cellZ: number, p: SnowParams, where?: (i: number, j: number) => number): Float32Array {
    const side = workSide(n), f = (n - 1) / (side - 1), ground = shrinkGrid(h, n, side), cx = cellX * f, cz = cellZ * f;
    const H = Float32Array.from(ground), even = smoothed(ground, side, WIND_PASSES);
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
        const c = j * side + i, t = Math.min(Math.max((ground[c]! - p.above) / Math.max(p.fade, 1e-6), 0), 1);
        // The wind strips what stands out from the ground about it and drops it in what lies under.
        const lie = Math.min(Math.max(1 + (even[c]! - ground[c]!) / Math.max(p.depth * 0.3, 1e-6), 0), 2);
        H[c] = H[c]! + p.depth * t * t * (3 - 2 * t) * lie * (where ? where(Math.round(i * f), Math.round(j * f)) : 1);
    }
    spreadFresh(H, ground, side, cx, cz, Math.tan((Math.min(Math.max(p.slide, 5), 80) * Math.PI) / 180), SLIDE_PASSES);
    const deep = new Float32Array(H.length);
    for (let k = 0; k < H.length; k++) deep[k] = Math.max(H[k]! - ground[k]!, 0);
    return growGrid(smoothed(deep, side, DRIFT_PASSES), side, n);
}

/** What {@link wearLand} wears the ground with. */
export interface WearParams {
    /** How long the water has worked, 0 to 1 and beyond: at 1 a river that drains the whole land has cut back along its whole length. */
    amount: number;
    /** The steepest the sides of what is cut may stand, in degrees; ground that was steeper to begin with keeps its own slope. */
    repose: number;
    seed: number;
    /** 0 to 1: how far the hollows that hold water silt up toward level flats. Default 1; 0 leaves them the basins they were. */
    silt?: number;
    /** 0 to 1: how far a stream wears its banks back, the more water the further, so a river's valley has a floor. Default 0.5; 0 leaves every valley a V. */
    floor?: number;
    /**
     * 0 to 1: the share of what was cut that is let down again where the water slows: valleys get filled floors, a stream leaving
     * the mountains builds a fan, and what reaches a plain spreads over it. Default 0: all that is cut leaves the land.
     */
    deposit?: number;
    /** Beds of harder and softer rock the water cuts through: none when absent, and the rock is one stuff. */
    strata?: Strata;
    /** The height of the sea, where there is one: ground under it is left as it is, and is where water leaves. */
    sea?: number;
}

/** Rock laid in beds, flat or dipping: what a sample is made of goes by its height, so cutting down through it meets each bed in turn. */
export interface Strata {
    /** A bed's height, world units. */
    thickness: number;
    /** 0 to 1: how far hard beds differ from soft. Default 0.6. */
    contrast?: number;
    /** How far the beds rise per unit along x and z. */
    tilt?: readonly [number, number];
}

/** How hard the rock is at height `y` over (`x`, `z`), 0 soft to 1 hard: a bed is one hardness, changing over its last fifth. */
export function rockHardness(strata: Strata, x: number, z: number, y: number, seed: number): number {
    // Beds are never flat: they wave gently, a few bed heights across.
    const u = x / (strata.thickness * 8), w = z / (strata.thickness * 8), a = Math.floor(u), b = Math.floor(w), fu = u - a, fw = w - b;
    const su = fu * fu * (3 - 2 * fu), sw = fw * fw * (3 - 2 * fw);
    const near = hash(a, b, seed + 911) * (1 - su) + hash(a + 1, b, seed + 911) * su, far = hash(a, b + 1, seed + 911) * (1 - su) + hash(a + 1, b + 1, seed + 911) * su;
    const bend = (near * (1 - sw) + far * sw - 0.5) * 0.3;
    const at = (y - (strata.tilt?.[0] ?? 0) * x - (strata.tilt?.[1] ?? 0) * z) / Math.max(strata.thickness, 1e-6) + bend;
    const bed = Math.floor(at), t = Math.min(Math.max((at - bed - 0.8) / 0.2, 0), 1);
    // Hard and soft by turns, unevenly: two soft beds together would read as one thick one.
    const of = (b: number): number => ((b & 1) === 0 ? 0.65 : 0) + hash(b, 0, seed + 517) * 0.35;
    return of(bed) + (of(bed + 1) - of(bed)) * t * t * (3 - 2 * t);
}

/** The steepest a face of hard rock stands, rise over run: about 80 degrees. */
const STEEPEST = 5.7;
/** How fast a stream's cutting grows with the water in it: the trunk outruns its branches, and a rill hardly moves. */
const WATER_POWER = 0.45;
/** How many times the water is sent down the land as it changes under it. */
const WEAR_ROUNDS = 16;
/** The rounds more a land larger than the coarse grid is given on a finer one: enough to narrow a bed to its own width. */
const SHARPEN_ROUNDS = 3;
/** The most samples a side the valleys are first found over. */
const COARSE_SIDE = 513;
/**
 * The fall (rise over run) a river that drains the whole land keeps: a bed is never cut flatter than this, and a smaller stream
 * keeps more, by as much as its cutting is slower. Why a valley's long profile is a curve, steep at its head and easing to its mouth.
 */
const TRUNK_FALL = 0.008;
/** The share of a hollow's depth that silts up each round, for a land worn a whole age: standing water drops what the streams bring it. */
const SILT = 0.3;
/** The share of the whole land's water at which a bed wears its banks back as fast as it can; a stream of a hundredth of that, a tenth as fast. */
const FLOOR_WATER = 0.02;
/** How far, each round, a slope with no stream on it moves toward the mean of the ground beside it: soil creeps, and crests round off. */
const CREEP = 0.12;
/**
 * The fall (rise over run) at which a stream carries just what an average sample of its catchment sheds in a round; steeper it
 * carries more, flatter less. About 7 degrees. Measured against the round's own cutting, so it reads the same at any size.
 */
const CARRY_FALL = 0.12;
/** The fall (rise over run) fresh sediment comes to rest at; steeper than this it runs on to the lower ground. About 3 degrees. */
const FAN_FALL = 0.05;
/** How many times fresh sediment is handed on downhill in a round. */
const SPREAD_PASSES = 24;
/** The share of what a stream cannot carry that it drops at each sample it crosses, and not all at the first. */
const SETTLES = 0.3;
/** How many times the ground is smoothed before a stream's fall is read off it. */
const REACH_PASSES = 8;
/** How many times the ground is smoothed where sediment buries it, and the depth that buries it, in samples' widths. */
const SETTLE_PASSES = 12;
const BURIED = 0.4;
/** How many batches the sediment is let down in. */
const LOAD_STEPS = 24;

/**
 * Lets down what the water cut (`before` less `H`) in {@link LOAD_STEPS} batches, each sent downhill over the ground as the ones
 * before left it: where a batch builds the ground up the next finds another way, and a stream leaving its valley builds a cone
 * and not a wall.
 */
function layLoad(H: Float32Array, before: Float32Array, side: number, cx: number, cz: number, sea: number, seed: number, drop: number): void {
    const load = new Float32Array(H.length), cut = Float32Array.from(H);
    for (let k = 0; k < H.length; k++) load[k] = Math.max(before[k]! - H[k]!, 0) * drop / LOAD_STEPS;
    for (let step = 0; step < LOAD_STEPS; step++) carryLoad(H, load, side, cx, cz, floodOrder(H, side, sea, seed * 131 + 4096 + step));
    // A batch lands in lumps the next has not filled, and a thin layer shows every rib of what it lies on: where sediment is
    // laid the ground is eased, the more wholly the deeper it lies over {@link BURIED} of a sample's width. Cut ground is left.
    const even = smoothed(H, side, SETTLE_PASSES), deep = BURIED * Math.min(cx, cz);
    const laid = new Float32Array(H.length);
    for (let k = 0; k < H.length; k++) laid[k] = Math.max(H[k]! - cut[k]!, 0);
    const cover = smoothed(laid, side, SETTLE_PASSES);
    for (let k = 0; k < H.length; k++) H[k] = H[k]! + (even[k]! - H[k]!) * Math.min(cover[k]! / deep, 1);
}

/** `v` (side by side samples) with each sample inside the edge moved toward the four beside it, `passes` times. */
function smoothed(v: Float32Array, side: number, passes: number): Float32Array {
    const out = Float32Array.from(v), next = Float32Array.from(v);
    for (let pass = 0; pass < passes; pass++) {
        for (let j = 1; j < side - 1; j++) for (let i = 1; i < side - 1; i++) {
            const c = j * side + i;
            next[c] = (out[c]! * 4 + out[c - 1]! + out[c + 1]! + out[c - side]! + out[c + side]!) / 8;
        }
        out.set(next);
    }
    return out;
}

/**
 * Sends a batch of sediment (`from`, a depth over each sample) downhill and lays down what is more than the water can move at the
 * fall it has there. The load is shared among every lower neighbour, a little more to
 * the steeper. Standing water takes it up to its surface; open ground no higher than the highest ground the load came from. What
 * is not laid anywhere leaves the land.
 */
function carryLoad(H: Float32Array, from: Float32Array, side: number, cx: number, cz: number, flood: ReturnType<typeof floodOrder>): void {
    const total = side * side;
    const area = new Float64Array(total).fill(1), load = new Float64Array(total), head = new Float64Array(total).fill(-Infinity);
    let sum0 = 0;
    for (let k = 0; k < total; k++) { load[k] = from[k]!; sum0 += from[k]!; }
    const mean = sum0 / total;
    if (!(mean > 0)) return;
    const old = Float32Array.from(H);
    // The fall a stream feels is that of its reach, not of one sample: read cell by cell, what is dropped at one steepens the
    // next, which then drops nothing, and the bed comes out in rungs.
    const reach = smoothed(old, side, REACH_PASSES);
    const step = new Int32Array(8), runs = new Float64Array(8);
    for (let d = 0; d < 8; d++) { step[d] = DZ[d]! * side + DX[d]!; runs[d] = Math.hypot(DX[d]! * cx, DZ[d]! * cz); }
    const weights = new Float64Array(8), which = new Int32Array(8), rank = flood.rank;
    // The last reached first: everything that drains into a sample has arrived before it is looked at.
    for (let at = total - 1; at >= 0; at--) {
        const c = flood.order[at]!, way = flood.out[c]!;
        // A sample with a way out is never on the edge (the edge is where water leaves), so all eight are on the grid.
        if (way < 0) continue;
        let found = 0, sum = 0, fall = 0;
        for (let d = 0; d < 8; d++) {
            const nb = c + step[d]!;
            if (rank[nb]! >= at) continue;
            const over = (reach[c]! - reach[nb]!) / runs[d]!;
            if (over > fall) fall = over;
            const slope = (old[c]! - old[nb]!) / runs[d]!;
            if (slope <= 0) continue;
            weights[found] = slope; which[found++] = nb; sum += slope;
        }
        const excess = load[c]! - area[c]! * mean * (fall / CARRY_FALL);
        if (excess > 0) {
            const most = flood.level[c]! > old[c]! ? flood.level[c]! : head[c]! - FAN_FALL * Math.min(cx, cz);
            const laid = Math.min(excess * SETTLES, Math.max(most - H[c]!, 0));
            H[c] = H[c]! + laid;
            load[c] = load[c]! - laid;
        }
        if (found === 0) { which[0] = way; weights[0] = sum = 1; found = 1; }
        for (let k = 0; k < found; k++) {
            const nb = which[k]!, share = weights[k]! / sum;
            load[nb] = load[nb]! + load[c]! * share;
            area[nb] = area[nb]! + area[c]! * share;
            head[nb] = Math.max(head[nb]!, H[c]!);
        }
    }
    spreadFresh(H, old, side, cx, cz);
}

/**
 * Hands loose stuff laid on the ground (what `H` stands above `old`: fresh sediment, snow) on downhill while it lies steeper than
 * `fall`: a stream's mouth gets a cone and not a wall along its bed. Nothing is made or lost, and the old ground is never dug.
 */
function spreadFresh(H: Float32Array, old: Float32Array, side: number, cx: number, cz: number, fall = FAN_FALL, passes = SPREAD_PASSES): void {
    const fresh = new Float32Array(H.length);
    for (let k = 0; k < H.length; k++) fresh[k] = Math.max(H[k]! - old[k]!, 0);
    const step = new Int32Array(8), drops = new Float64Array(8);
    for (let d = 0; d < 8; d++) { step[d] = DZ[d]! * side + DX[d]!; drops[d] = fall * Math.hypot(DX[d]! * cx, DZ[d]! * cz); }
    const excess = new Float64Array(8), which = new Int32Array(8);
    for (let pass = 0; pass < passes; pass++) {
        for (let j = 1; j < side - 1; j++) for (let i = 1; i < side - 1; i++) {
            const c = j * side + i;
            if (!(fresh[c]! > 0)) continue;
            let found = 0, sum = 0, most = 0;
            const here = H[c]!;
            for (let d = 0; d < 8; d++) {
                const nb = c + step[d]!;
                const over = here - H[nb]! - drops[d]!;
                if (over <= 0) continue;
                excess[found] = over; which[found++] = nb; sum += over;
                if (over > most) most = over;
            }
            if (found === 0) continue;
            const moved = Math.min(fresh[c]!, most / 2);
            H[c] = H[c]! - moved;
            fresh[c] = fresh[c]! - moved;
            for (let k = 0; k < found; k++) {
                const nb = which[k]!, share = moved * excess[k]! / sum;
                H[nb] = H[nb]! + share;
                fresh[nb] = fresh[nb]! + share;
            }
        }
    }
}

/**
 * The ground after running water has worked on it: `h` (n by n, world units) with valleys cut where its water gathers, each a
 * branch of the one it runs into, their sides fallen back to `repose`, their crests rounded and the hollows that held water silted
 * toward level. The land's edge and what lies under
 * the sea stay where they are. Returns a new grid.
 */
export function wearLand(h: Float32Array, n: number, cellX: number, cellZ: number, p: WearParams): Float32Array {
    const amount = Math.max(p.amount, 0);
    if (!(amount > 0) || n < 3) return Float32Array.from(h);
    const sea = p.sea ?? -Infinity, repose = Math.tan((Math.min(Math.max(p.repose, 5), 89) * Math.PI) / 180);
    const silt = SILT * Math.min(Math.max(p.silt ?? 1, 0), 1) * Math.min(amount, 1);
    const floor = Math.min(Math.max(p.floor ?? 0.5, 0), 1) * Math.min(amount, 1);
    const drop = Math.min(Math.max(p.deposit ?? 0, 0), 1);
    // In each round a step in a bed that drains the whole land travels this far upstream.
    const reach = (amount * Math.max(cellX, cellZ) * (n - 1)) / WEAR_ROUNDS;
    // The valleys are found on a coarse grid, where a round is cheap and a drainage is the same shape, then sharpened on a finer one.
    const coarse = workSide(n, COARSE_SIDE), fine = workSide(n);
    const first = shrinkGrid(h, n, coarse), H = Float32Array.from(first);
    wearRounds(H, first, coarse, (cellX * (n - 1)) / (coarse - 1), (cellZ * (n - 1)) / (coarse - 1), sea, repose, reach, silt, floor, drop, p.seed, 0, WEAR_ROUNDS, p.strata);
    if (coarse === n) return H;
    // A larger land takes what was cut, not what was left: its own fine ground stays on the slopes between.
    const cutOf = (worn: Float32Array, from: Float32Array, side: number, to: number): Float32Array => {
        const cut = new Float32Array(worn.length);
        for (let k = 0; k < cut.length; k++) cut[k] = worn[k]! - from[k]!;
        return growGrid(cut, side, to);
    };
    const start = fine === n ? h : shrinkGrid(h, n, fine), laid = cutOf(H, first, coarse, fine), F = new Float32Array(fine * fine);
    for (let k = 0; k < F.length; k++) F[k] = start[k]! + laid[k]!;
    // What the water carried was let down on the coarse grid and came over with the cut: laid again here it would lie twice.
    wearRounds(F, start, fine, (cellX * (n - 1)) / (fine - 1), (cellZ * (n - 1)) / (fine - 1), sea, repose, reach, silt, floor, 0, p.seed, WEAR_ROUNDS, SHARPEN_ROUNDS, p.strata);
    if (fine === n) return F;
    const whole = cutOf(F, start, fine, n);
    for (let k = 0; k < whole.length; k++) whole[k] = h[k]! + whole[k]!;
    return whole;
}

/**
 * `count` rounds of water over `H`, `silt` of a hollow's depth filled and `floor` of a river's bank worn back in each, (side by side samples, changed in place), numbered from `from` so no two rounds take the same
 * chances. `before` is the ground as it stood before any water: what says how steep each place was.
 */
function wearRounds(H: Float32Array, before: Float32Array, side: number, cx: number, cz: number, sea: number, repose: number, reach: number, silt: number, floor: number, drop: number, seed: number, from: number, count: number, strata?: Strata): void {
    const total = side * side, diagonal = Math.hypot(cx, cz);
    // The slope each sample may keep: the angle loose rock lies at, or its own if it stood steeper before the water came.
    const keep = new Float32Array(total), next = new Float32Array(total);
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
        const a = Math.max(i - 1, 0), b = Math.min(i + 1, side - 1), c = Math.max(j - 1, 0), d = Math.min(j + 1, side - 1);
        const gx = (before[j * side + b]! - before[j * side + a]!) / ((b - a) * cx), gz = (before[d * side + i]! - before[c * side + i]!) / ((d - c) * cz);
        // Rock is not one stuff: here it stands a little steeper and there it lies flatter, in patches a twelfth of the land across.
        const u = (i / (side - 1)) * 12, v = (j / (side - 1)) * 12, a0 = Math.floor(u), b0 = Math.floor(v), fu = u - a0, fv = v - b0;
        const su = fu * fu * (3 - 2 * fu), sv = fv * fv * (3 - 2 * fv);
        const top = hash(a0, b0, seed + 77) * (1 - su) + hash(a0 + 1, b0, seed + 77) * su, bottom = hash(a0, b0 + 1, seed + 77) * (1 - su) + hash(a0 + 1, b0 + 1, seed + 77) * su;
        keep[j * side + i] = Math.max(repose * (0.78 + 0.44 * (top * (1 - sv) + bottom * sv)), Math.hypot(gx, gz) * 1.25);
    }
    // With beds of rock, what a sample may keep and how fast it wears go by the bed it has been cut down to.
    const contrast = strata ? Math.min(Math.max(strata.contrast ?? 0.6, 0), 1) : 0;
    const base = strata ? Float32Array.from(keep) : keep, soft = strata ? new Float32Array(total).fill(1) : null;
    const bed = (): void => {
        if (!strata || !soft) return;
        for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
            const c = j * side + i, hard = rockHardness(strata, i * cx, j * cz, H[c]!, seed);
            soft[c] = 1 - contrast * 0.93 * hard;
            keep[c] = Math.min(base[c]! * (1 + contrast * (2.6 * hard - 0.9)), STEEPEST);
        }
    };
    for (let round = from; round < from + count; round++) {
        bed();
        const flood = floodOrder(H, side, sea, seed * 131 + round), to = drainTo(H, side, cx, cz, flood, seed * 131 + round);
        const water = gatherWater(H, side, cx, cz, flood);
        for (let at = 0; at < total; at++) {
            const c = flood.order[at]!, r = to[c]!;
            if (r < 0) continue;
            // A hollow the water stands in fills from the bottom: in the end it is a level flat with a stream across it.
            if (flood.level[c]! > H[c]!) { H[c] = H[c]! + (flood.level[c]! - H[c]!) * silt; continue; }
            if (H[c]! <= H[r]!) continue;
            const off = r - c, run = off === 1 || off === -1 ? cx : off === side || off === -side ? cz : diagonal;
            const power = (water[c]! / total) ** WATER_POWER, k = (reach * power) / run * (soft ? soft[c]! : 1);
            H[c] = Math.min(H[c]!, Math.max((H[c]! + k * H[r]!) / (1 + k), H[r]! + (TRUNK_FALL / power) * run));
        }
        // A river wears its banks back: the ground beside a bed comes down toward it, the more water in the bed the faster. The
        // ground it lowers then takes a share of the water itself, so a floor grows outward from the bed as far as the water carries it.
        if (floor > 0) for (let at = 0; at < total; at++) {
            const c = flood.order[at]!;
            if (flood.out[c]! < 0) continue;
            const rate = floor * Math.min(Math.sqrt(water[c]! / total / FLOOR_WATER), 1);
            if (rate < 0.02) continue;
            const i = c % side, j = (c - i) / side;
            for (let d = 0; d < 8; d++) {
                const a = i + DX[d]!, b = j + DZ[d]!;
                if (a < 1 || b < 1 || a >= side - 1 || b >= side - 1) continue;
                const nb = b * side + a;
                if (flood.out[nb]! >= 0 && H[nb]! > H[c]!) H[nb] = H[nb]! - (H[nb]! - H[c]!) * rate;
            }
        }
        // Soil creeps on the slopes between the streams; a bed keeps its cut.
        next.set(H);
        for (let j = 1; j < side - 1; j++) for (let i = 1; i < side - 1; i++) {
            const c = j * side + i;
            if (flood.out[c]! < 0) continue;
            const mean = (H[c - 1]! + H[c + 1]! + H[c - side]! + H[c + side]!) / 4;
            next[c] = H[c]! + (mean - H[c]!) * CREEP / (1 + water[c]! * 0.02);
        }
        H.set(next);
        // The sides fall in, until no sample stands higher over the ground beside it than its slope lets it.
        if (round % 2 === 0) { settleSlopes(H, side, cx, cz, keep, flood.out, 1, 1); settleSlopes(H, side, cx, cz, keep, flood.out, -1, -1); }
        else { settleSlopes(H, side, cx, cz, keep, flood.out, -1, 1); settleSlopes(H, side, cx, cz, keep, flood.out, 1, -1); }
    }
    // What the water carried off is let down again only now: laid between the rounds, the next round's cutting took it back.
    if (drop > 0) layLoad(H, before, side, cx, cz, sea, seed, drop);
    bed();
    // What the last round cut has had no time to fall in: it is given it, from every side.
    const last = floodOrder(H, side, sea, seed).out;
    for (let pass = 0; pass < 2; pass++) {
        settleSlopes(H, side, cx, cz, keep, last, 1, 1); settleSlopes(H, side, cx, cz, keep, last, -1, -1);
        settleSlopes(H, side, cx, cz, keep, last, -1, 1); settleSlopes(H, side, cx, cz, keep, last, 1, -1);
    }
}

/** The least share of a land that counts as gathered water: a slope that drains less than this reads 0. */
const LEAST_GATHER = 1 / 65536;

/**
 * How much water gathers at each sample, 0 to 1: 0 on a crest, 1 where the whole land drains through, and between them by the size
 * of the ground that drains there, each step of 0.25 sixteen times the ground of the one before. A long even slope reaches about
 * 0.4 at its foot, a gully is 0.5 and more, a river 0.7. What a layer of silt or wet earth, a line of reeds or a darker green is
 * laid by.
 */
export function landWater(h: Float32Array, n: number, cellX: number, cellZ: number, sea = -Infinity): Float32Array {
    const side = workSide(n), f = (n - 1) / (side - 1), H = shrinkGrid(h, n, side);
    const flood = floodOrder(H, side, sea), water = gatherWater(H, side, cellX * f, cellZ * f, flood);
    // Water is counted through a window a 256th of the land wide, so a bed and a slope read the same on a coarse grid and a fine
    // one: a bed's water is all in the window whatever the samples, a slope's is what the window's width catches.
    const total = side * side, span = Math.log(1 / LEAST_GATHER), out = new Float32Array(total), wide = Math.max(1, Math.round((side - 1) / 256)), back = wide >> 1;
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
        let sum = 0;
        for (let b = Math.max(j - back, 0); b <= Math.min(j - back + wide - 1, side - 1); b++) for (let a = Math.max(i - back, 0); a <= Math.min(i - back + wide - 1, side - 1); a++) sum += water[b * side + a]!;
        out[j * side + i] = Math.min(Math.max(Math.log(sum / wide / total / LEAST_GATHER) / span, 0), 1);
    }
    return growGrid(out, side, n);
}

/**
 * How far each sample lies below the ground about it (above, where negative), in world units: its height taken from the mean of
 * the ground within `across` of it. A gully, a dell and the foot of a slope are positive; a crest, a knoll and the lip of a cliff
 * are negative; an even slope is 0 however steep.
 */
export function landHollow(h: Float32Array, n: number, cellX: number, cellZ: number, across: number): Float32Array {
    const rx = Math.max(1, Math.round(across / 2 / cellX)), rz = Math.max(1, Math.round(across / 2 / cellZ));
    const rows = new Float64Array(n * n), out = new Float32Array(n * n), run = new Float64Array(n + 1);
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) run[i + 1] = run[i]! + h[j * n + i]!;
        for (let i = 0; i < n; i++) { const a = Math.max(i - rx, 0), b = Math.min(i + rx, n - 1); rows[j * n + i] = (run[b + 1]! - run[a]!) / (b - a + 1); }
    }
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) run[j + 1] = run[j]! + rows[j * n + i]!;
        for (let j = 0; j < n; j++) { const a = Math.max(j - rz, 0), b = Math.min(j + rz, n - 1); out[j * n + i] = (run[b + 1]! - run[a]!) / (b - a + 1) - h[j * n + i]!; }
    }
    return out;
}

/** One river found on a land: the samples its bed runs through from its head down, and the share of the land's water at each. */
export interface FoundRiver { cells: number[]; water: number[]; joins: number }

/**
 * The rivers a land's own water makes: every bed that gathers at least `least` of the land's water (a share, 0 to 1), the longest
 * first, no more than `most` and none shorter than `shortest` samples. A river runs from its head to where the water leaves the land, or to a river found before it:
 * `joins` is how far along that river's cells it meets it, and -1 where it reaches the edge or the sea. `side` is the grid the
 * cells are counted on: the land's own, or the smaller one a large land is worked at.
 */
export function landRivers(h: Float32Array, n: number, cellX: number, cellZ: number, sea: number, least: number, most: number, shortest = 8): { side: number; rivers: FoundRiver[] } {
    const side = workSide(n, 513), f = (n - 1) / (side - 1), H = shrinkGrid(h, n, side), total = side * side;
    const flood = floodOrder(H, side, sea), to = drainTo(H, side, cellX * f, cellZ * f, flood);
    // One way down for every sample here: a river is a line, and its water is all that runs to it.
    const water = new Float32Array(total).fill(1), fed = new Uint8Array(total);
    for (let at = total - 1; at >= 0; at--) { const c = flood.order[at]!, r = to[c]!; if (r >= 0) water[r] = water[r]! + water[c]!; }
    const bed = (c: number): boolean => water[c]! / total >= least;
    for (let c = 0; c < total; c++) if (bed(c) && to[c]! >= 0 && bed(to[c]!)) fed[to[c]!] = 1;
    // How far each head's water runs before it leaves the land: the longest is the river the others are branches of.
    const heads: { c: number; run: number }[] = [];
    for (let c = 0; c < total; c++) {
        if (!bed(c) || fed[c] || to[c]! < 0) continue;
        let run = 0;
        for (let at = c; to[at]! >= 0; at = to[at]!) run++;
        heads.push({ c, run });
    }
    heads.sort((a, b) => b.run - a.run || a.c - b.c);
    const taken = new Int32Array(total).fill(-1), rivers: FoundRiver[] = [];
    for (const head of heads) {
        if (rivers.length >= most) break;
        const cells: number[] = [], shares: number[] = [];
        let at = head.c, joins = -1;
        for (;;) {
            if (taken[at]! >= 0) { joins = taken[at]!; cells.push(at); shares.push(water[at]! / total); break; }
            cells.push(at); shares.push(water[at]! / total);
            if (to[at]! < 0) break;
            at = to[at]!;
        }
        // A branch a few samples long is a notch in its river's bank, not a river.
        if (cells.length < shortest * (side - 1) / (n - 1)) continue;
        const index = rivers.length;
        for (let k = 0; k < cells.length - (joins >= 0 ? 1 : 0); k++) taken[cells[k]!] = index;
        rivers.push({ cells, water: shares, joins });
    }
    return { side, rivers };
}

/** How far the horizon is looked for, in samples of the grid it is worked on, along each ray: out to two fifths of the land. */
const SKY_STEPS = [1, 2, 3, 5, 8, 12, 18, 27, 40, 60, 90, 135, 200];
/** The rays the horizon is looked along: sixteen round the compass, two to each of eight ways (east +x, south +z, west -x, north -z, and between). */
const SKY_RAYS = 16;
/** The ways a horizon is kept for, in the order its numbers are held: east, south-east, south, south-west, west, north-west, north, north-east. */
export const HORIZON_WAYS = 8;

/**
 * A land's horizon: how high the ground about each sample stands into the sky, as the sine of its angle, toward each of
 * {@link HORIZON_WAYS} ways. Kept on the grid it was found on (`side` samples a side): eight grids the size of a large land are half a gigabyte.
 */
export interface LandHorizon { side: number; ways: Float32Array[] }

/**
 * How high the horizon stands at each sample toward eight ways round the compass: the sine of the angle the ground that way rises
 * to (0 on open ground, 0.5 under a ridge that stands 30 degrees up), the mean of two rays a way. A sun lower than the horizon
 * toward it is hidden: the shadow a range throws across a valley, further than any shadow map reaches.
 */
export function landHorizon(h: Float32Array, n: number, cellX: number, cellZ: number): LandHorizon {
    const side = workSide(n, 513), f = (n - 1) / (side - 1), H = shrinkGrid(h, n, side), cx = cellX * f, cz = cellZ * f;
    const ways = Array.from({ length: HORIZON_WAYS }, () => new Float32Array(side * side)), each = SKY_RAYS / HORIZON_WAYS;
    const rise = new Float32Array(H.length);
    for (let r = 0; r < SKY_RAYS; r++) {
        // Compass angles are in world space. Step one cell along the dominant
        // grid axis so the other coordinate only needs a linear interpolation.
        const turn = ((r + 0.5) / SKY_RAYS) * Math.PI * 2 - Math.PI / HORIZON_WAYS;
        const dx = Math.cos(turn) / cx, dz = Math.sin(turn) / cz;
        const alongX = Math.abs(dx) >= Math.abs(dz);
        const major = alongX ? dx : dz, minor = (alongX ? dz : dx) / Math.abs(major);
        const stride = alongX ? side : 1;
        rise.fill(0);
        for (const step of SKY_STEPS) {
            if (step >= side) break;
            const along = Math.sign(major) * step, across = minor * step;
            const x = alongX ? along : across, z = alongX ? across : along;
            // Only visit origins whose ray still lies inside the height field.
            const left = Math.max(0, -Math.floor(x)), right = side - Math.max(0, Math.ceil(x));
            const top = Math.max(0, -Math.floor(z)), bottom = side - Math.max(0, Math.ceil(z));
            const offset = Math.floor(z) * side + Math.floor(x), blend = across - Math.floor(across);
            const next = offset + (blend > 0 ? stride : 0), inverseRun = Math.abs(major) / step;
            for (let j = top; j < bottom; j++) {
                const end = j * side + right;
                for (let k = j * side + left; k < end; k++) {
                    const a = H[k + offset]!;
                    const slope = (a + (H[k + next]! - a) * blend - H[k]!) * inverseRun;
                    if (slope > rise[k]!) rise[k] = slope;
                }
            }
        }
        const into = ways[Math.floor(r / each)]!;
        for (let k = 0; k < rise.length; k++) {
            const slope = rise[k]!;
            into[k] = into[k]! + slope / Math.sqrt(1 + slope * slope) / each;
        }
    }
    return { side, ways };
}

/**
 * How much of the sky each sample sees, 0 to 1: 1 on open ground and on a crest, less in a gorge, under a cliff and in the fold
 * between two hills, where the ground about it stands up into the sky. One less the mean of its horizon round the compass: what the
 * red of a Terrain's occlusion map holds. Read at `n` samples a side.
 */
export function landSky(horizon: LandHorizon, n: number): Float32Array {
    const sky = new Float32Array(horizon.side * horizon.side);
    for (let k = 0; k < sky.length; k++) { let sum = 0; for (const way of horizon.ways) sum += way[k]!; sky[k] = 1 - sum / horizon.ways.length; }
    return growGrid(sky, horizon.side, n);
}
