// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    treeGrowth.ts
 * @brief   A tree grown level by level: a trunk, branches off it, branches off those, and leaves on whichever levels bear them.
 *
 * @details What tells an oak from a spruce from a willow is not the outline of its crown but how it branches: how many leave a
 *          stem and where along it, at what angle, how long against their parent, whether they sag or lift, whether they stand in
 *          rings. So a kind of tree is a list of `levels`, each the rule for the branches that leave the level before it, and a
 *          `species` is such a list with the numbers of a known tree, any of which a caller may give anew.
 *
 *          The wood is tubes (rings carried along each stem), so a twig costs a dozen triangles and takes the bark along and round
 *          itself. Leaves are cards cut out by the tree's picture: a tuft set on a twig, or, for needles, fronds and sprays, a band
 *          that lies along it. The tree is grown whole whatever `detail` asks, and detail only decides what of it is drawn, so
 *          the three levels of one tree stand in the same places and one fades into the next.
 */
import { add, cross, dot, length, normalize, scale, sub, type Face, type PolyMesh, type Vec3 } from './polyMesh';
import { BARK_AT, BARK_INSET, BARK_STEP, SOLID_AT, TUFT, dice, reads } from './treeLayout';

export const TREE_SPECIES = ['oak', 'maple', 'birch', 'poplar', 'willow', 'acacia', 'spruce', 'pine', 'palm', 'shrub', 'fern'] as const;
export type TreeSpecies = typeof TREE_SPECIES[number];
/** What a leaf card shows. tuft, round and lobed are clusters set on a twig; needle, frond and spray lie along it from its foot. */
export const TREE_LEAVES = ['tuft', 'round', 'lobed', 'needle', 'frond', 'spray'] as const;
export type TreeLeaf = typeof TREE_LEAVES[number];
export const leafLiesAlong = (shape: TreeLeaf): boolean => shape === 'needle' || shape === 'frond' || shape === 'spray';

/** The rule for the branches that leave the level before: the first level leaves the trunk. A pair runs from `from` to `to`. */
export interface TreeLevel {
    /** How many leave each parent; a short parent carries fewer. */
    count?: number;
    /** The stretch of the parent they leave, as shares of its length. */
    from?: number;
    to?: number;
    /** Degrees off the way the parent runs: 90 stands square to it. */
    angle?: number | readonly number[];
    /** As a share of the tree's height for the first level, and of the parent's length after it. */
    length?: number | readonly number[];
    /** How thick where it leaves, as a share of the parent there. */
    thickness?: number;
    /** Degrees it sags over its length; negative lifts toward the light. */
    droop?: number;
    /** Degrees it wanders: 0 is a straight rod, 20 a gnarled limb. */
    wander?: number;
    /** How many stand in one ring round the parent: a conifer's tiers. 1 winds them round it one by one. */
    whorl?: number;
    /** 0..1, the share that leave to the sides of a parent that does not stand upright: a spruce bough is a flat spray. */
    flat?: number;
    /** Leaf cards each one carries. Where no level says, the last level carries them. */
    leaves?: number;
}

export interface BranchingParams {
    height: number;
    species?: TreeSpecies;
    levels?: readonly TreeLevel[];
    /** The share of the height where the trunk gives way to its limbs: 1 is a leader to the top. Between 0.2 and 0.8 the trunk goes on above it as a thinner leader, which bears branches as a limb does. */
    fork?: number;
    /** The share of its girth a trunk has lost by its top. */
    taper?: number;
    /** How much wider the trunk stands at its foot. */
    flare?: number;
    leafShape?: TreeLeaf;
    /** Times the species' own girth (1 its own). */
    trunk?: number;
    /** How far the top stands off the foot, as a share of the height (default 0.03). */
    lean?: number;
    limbs?: number;
    /** Times the species' own reach of the first level (1 its own). */
    spread?: number;
    /** Times the species' own leaf card (1 its own). */
    crown?: number;
    detail?: number;
    leaves?: 'cards' | 'solid' | 'none';
    seed?: number;
    bark?: readonly number[];
    leaf?: readonly number[];
    at?: Vec3;
}

export interface TreeHabit {
    fork: number;
    taper: number;
    /** The trunk's radius at breast height and a leaf card's side, as shares of the height. */
    girth: number;
    leafSize: number;
    leafShape: TreeLeaf;
    levels: readonly TreeLevel[];
    barkStyle?: 'furrowed' | 'banded' | 'smooth';
    bark?: readonly number[];
    leaf?: readonly number[];
}

/** A tree given `levels` and no species starts from these. */
const PLAIN: TreeHabit = { fork: 0.5, taper: 0.5, girth: 0.03, leafSize: 0.12, leafShape: 'tuft', levels: [] };

export const SPECIES: Record<TreeSpecies, TreeHabit> = {
    oak: {
        fork: 0.42, taper: 0.4, girth: 0.036, leafSize: 0.2, leafShape: 'lobed',
        levels: [
            { count: 6, from: 0.55, to: 1, angle: [75, 30], length: 0.45, droop: 12, wander: 14 },
            { count: 5, from: 0.3, to: 0.95, angle: 50, length: 0.55, wander: 16, leaves: 2 },
            { count: 4, from: 0.25, to: 1, angle: 45, length: 0.5, wander: 12, leaves: 3 },
        ],
    },
    maple: {
        fork: 0.32, taper: 0.35, girth: 0.032, leafSize: 0.19, leafShape: 'lobed', leaf: [0.2, 0.36, 0.08],
        levels: [
            { count: 7, from: 0.5, to: 1, angle: [60, 22], length: 0.5, droop: -8, wander: 10 },
            { count: 5, from: 0.3, to: 0.95, angle: 42, length: 0.5, wander: 12, leaves: 2 },
            { count: 4, from: 0.3, to: 1, angle: 40, length: 0.5, leaves: 3 },
        ],
    },
    birch: {
        fork: 0.92, taper: 0.85, girth: 0.022, leafSize: 0.15, leafShape: 'round', barkStyle: 'banded', bark: [0.8, 0.78, 0.72], leaf: [0.24, 0.42, 0.1],
        levels: [
            { count: 14, from: 0.3, to: 0.98, angle: [62, 30], length: [0.3, 0.1], droop: 20, wander: 8 },
            { count: 5, from: 0.3, to: 1, angle: 40, length: 0.5, droop: 70, wander: 6, leaves: 3 },
        ],
    },
    poplar: {
        fork: 1, taper: 0.9, girth: 0.026, leafSize: 0.13, leafShape: 'round', bark: [0.42, 0.4, 0.34],
        levels: [
            { count: 24, from: 0.14, to: 0.97, angle: [26, 16], length: [0.3, 0.1], droop: -10, wander: 5 },
            { count: 4, from: 0.3, to: 1, angle: 28, length: 0.45, leaves: 3 },
        ],
    },
    willow: {
        fork: 0.36, taper: 0.35, girth: 0.04, leafSize: 0.07, leafShape: 'spray', leaf: [0.3, 0.44, 0.12],
        levels: [
            { count: 6, from: 0.6, to: 1, angle: [62, 25], length: 0.4, droop: 25, wander: 12 },
            { count: 5, from: 0.3, to: 1, angle: 55, length: 0.5, droop: 40, wander: 10 },
            { count: 6, from: 0.2, to: 1, angle: 70, length: 1.1, droop: 200, wander: 4, thickness: 0.4, leaves: 1 },
        ],
    },
    acacia: {
        fork: 0.5, taper: 0.4, girth: 0.03, leafSize: 0.17, leafShape: 'tuft', leaf: [0.22, 0.34, 0.1],
        levels: [
            { count: 5, from: 0.75, to: 1, angle: [70, 45], length: 0.5, droop: 30, wander: 14 },
            { count: 5, from: 0.4, to: 1, angle: 55, length: 0.55, droop: 30, wander: 12, flat: 0.7 },
            { count: 4, from: 0.3, to: 1, angle: 50, length: 0.4, flat: 0.8, leaves: 3 },
        ],
    },
    spruce: {
        fork: 1, taper: 0.92, girth: 0.024, leafSize: 0.11, leafShape: 'needle', leaf: [0.06, 0.18, 0.1],
        levels: [
            { count: 60, whorl: 5, from: 0.14, to: 0.98, angle: [105, 55], length: [0.2, 0.025], droop: 22, wander: 4, leaves: 2 },
            { count: 6, from: 0.15, to: 0.95, angle: 55, length: 0.45, flat: 1, droop: 20, thickness: 0.4, leaves: 1 },
        ],
    },
    pine: {
        fork: 1, taper: 0.8, girth: 0.028, leafSize: 0.14, leafShape: 'needle', bark: [0.34, 0.2, 0.12], leaf: [0.09, 0.22, 0.1],
        levels: [
            { count: 18, whorl: 4, from: 0.45, to: 0.98, angle: [88, 45], length: [0.26, 0.1], droop: -18, wander: 10 },
            { count: 5, from: 0.45, to: 1, angle: 50, length: 0.42, droop: -20, wander: 8, leaves: 2 },
        ],
    },
    palm: {
        fork: 0.86, taper: 0.25, girth: 0.024, leafSize: 0.2, leafShape: 'frond', barkStyle: 'smooth', bark: [0.4, 0.34, 0.26], leaf: [0.14, 0.34, 0.08],
        levels: [
            { count: 16, from: 0.96, to: 1, angle: [110, 20], length: 0.4, droop: 80, wander: 3, thickness: 0.3, leaves: 1 },
        ],
    },
    shrub: {
        fork: 0.1, taper: 0.3, girth: 0.02, leafSize: 0.28, leafShape: 'tuft',
        levels: [
            { count: 7, from: 0.4, to: 1, angle: [75, 20], length: 0.7, wander: 14 },
            { count: 4, from: 0.3, to: 1, angle: 45, length: 0.45, wander: 10, leaves: 3 },
        ],
    },
    fern: {
        fork: 0.05, taper: 0.2, girth: 0.02, leafSize: 0.3, leafShape: 'frond', leaf: [0.12, 0.34, 0.08],
        levels: [
            { count: 12, from: 0.3, to: 1, angle: [85, 12], length: 1, droop: 75, wander: 4, thickness: 0.5, leaves: 1 },
        ],
    },
};

/** What a species says of each level, for whoever would change one of its numbers. */
export const describeSpecies = (species: TreeSpecies): string => JSON.stringify({ fork: SPECIES[species].fork, leafShape: SPECIES[species].leafShape, levels: SPECIES[species].levels });

const BARK = [0.26, 0.17, 0.10], LEAF = [0.16, 0.36, 0.10];
/** More stems than this is a mistake in the counts, not a tree: it is refused before it is built. */
const MOST_STEMS = 6000;
const UP: Vec3 = [0, 1, 0];

/** `limb` is which limb off the trunk it belongs to (0 the trunk), `rides` how far it already swings where it leaves its parent. */
interface Stem { pts: Vec3[]; rad: number[]; len: number; level: number; share: number; limb: number; rides: number }

/** How far a place on a stem swings with its limb, 0 where the limb leaves the trunk and toward 1 at the last twig's tip. */
const swings = (stem: Stem, t: number): number => (stem.level < 0 ? 0 : Math.min(stem.rides + (1 - stem.rides) * t * 0.6, 0.98));

const pair = (v: number | readonly number[] | undefined, standing: number): readonly [number, number] =>
    (v === undefined ? [standing, standing] : typeof v === 'number' ? [v, v] : [v[0]!, v[1] ?? v[0]!]);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const rgba = (c: readonly number[]): readonly [number, number, number, number] => [c[0]!, c[1]!, c[2]!, c[3] ?? 1];

function at(stem: Stem, t: number): { point: Vec3; radius: number; way: Vec3 } {
    const f = Math.min(Math.max(t, 0), 1) * (stem.pts.length - 1), i = Math.min(Math.floor(f), stem.pts.length - 2), k = f - i;
    const a = stem.pts[i]!, b = stem.pts[i + 1]!;
    return { point: add(a, scale(sub(b, a), k)), radius: mix(stem.rad[i]!, stem.rad[i + 1]!, k), way: normalize(sub(b, a)) };
}

/** A direction square to @p way: toward the sky where the stem does not stand, so `flat` has sides to send branches to. */
function square(way: Vec3): Vec3 {
    const lifted = sub(UP, scale(way, dot(UP, way)));
    return length(lifted) > 0.05 ? normalize(lifted) : normalize(sub([1, 0, 0], scale(way, way[0])));
}

export function growBranching(mesh: PolyMesh, p: BranchingParams): PolyMesh {
    const habit = p.species ? SPECIES[p.species] : PLAIN;
    const levels = (p.levels ?? habit.levels).map((level, i) => (i === 0 && p.limbs !== undefined ? { ...level, count: p.limbs } : level));
    const h = p.height, detail = p.detail ?? 2, r = dice(p.seed ?? 1);
    const shape = p.leafShape ?? habit.leafShape, along = leafLiesAlong(shape);
    const fork = Math.min(Math.max(p.fork ?? habit.fork, 0.02), 1), taper = Math.min(Math.max(p.taper ?? habit.taper, 0), 0.98);
    const girth = h * habit.girth * (p.trunk ?? 1), flare = p.flare ?? 0.3;
    const named = levels.some((level) => level.leaves !== undefined);
    const bears = (level: number): number => (level < 0 ? 0 : named ? levels[level]!.leaves ?? 0 : level === levels.length - 1 ? (along ? 1 : 3) : 0);

    // The trunk: thick at its foot (and under the ground, so it stands in a slope), bending a little on its way up.
    const lean = (p.lean ?? 0.03) * h, turn = r() * Math.PI * 2, top = fork * h, foot = -h * 0.05;
    const trunk: Stem = { pts: [], rad: [], len: top - foot, level: -1, share: 1, limb: 0, rides: 0 };
    for (let i = 0; i <= 10; i++) {
        const t = i / 10, y = foot + (top - foot) * t, u = Math.max(y, 0) / top;
        trunk.pts.push([Math.cos(turn) * lean * u * u + Math.sin(u * 3 + turn) * girth * 0.5, y, Math.sin(turn) * lean * u * u + Math.cos(u * 2.3 + turn) * girth * 0.5]);
        trunk.rad.push(girth * Math.max(1 - taper * u, 0.06) * (1 + flare * Math.exp(-Math.max(y, 0) / (h * 0.03))));
    }
    const stems: Stem[] = [trunk];

    const sprout = (parent: Stem, li: number): void => {
        const level = levels[li];
        if (!level) return;
        const count = Math.max(1, Math.round((level.count ?? 4) * (li === 0 ? 1 : parent.share)));
        const whorl = Math.max(1, Math.round(level.whorl ?? 1)), rings = Math.ceil(count / whorl);
        const from = level.from ?? 0.3, to = level.to ?? 1, angle = pair(level.angle, 45), long = pair(level.length, 0.5), most = Math.max(long[0], long[1]);
        const spin = r() * Math.PI * 2, droop = (level.droop ?? 0) * Math.PI / 180, wander = (level.wander ?? 8) * Math.PI / 180;
        const segments = li === 0 ? 6 : li === 1 ? 4 : 3;
        for (let i = 0; i < count; i++) {
            const ring = Math.floor(i / whorl);
            const u = whorl > 1 ? (rings > 1 ? ring / (rings - 1) : 0.5) : Math.min(Math.max((i + 0.5 + (r() - 0.5) * 0.6) / count, 0), 1);
            const joined = mix(from, to, u), here = at(parent, joined), a = square(here.way), b = cross(here.way, a);
            let round = whorl > 1 ? ring * 0.9 + (i % whorl) * Math.PI * 2 / whorl + (r() - 0.5) * 0.3 : spin + i * 2.39996 + (r() - 0.5) * 0.5;
            if (r() < (level.flat ?? 0)) round = (i % 2 ? 1 : -1) * Math.PI / 2 + (r() - 0.5) * 0.5;
            const off = (mix(angle[0], angle[1], u) + (r() - 0.5) * 14) * Math.PI / 180;
            const out = add(scale(a, Math.cos(round)), scale(b, Math.sin(round)));
            let way = normalize(add(scale(here.way, Math.cos(off)), scale(out, Math.sin(off))));
            const reach = mix(long[0], long[1], u), len = (li === 0 ? h * (p.spread ?? 1) : parent.len) * reach * (0.85 + 0.3 * r());
            const thick = Math.min(here.radius * (level.thickness ?? 0.6), here.radius * 0.9);
            const stem: Stem = { pts: [here.point], rad: [thick], len, level: li, share: Math.min(Math.max(reach / most, 0.25), 1), limb: li === 0 ? 1 + (i % 30) : parent.limb, rides: swings(parent, joined) };
            for (let s = 1; s <= segments; s++) {
                way = normalize([way[0] + (r() - 0.5) * wander, way[1] - droop / segments + (r() - 0.5) * wander, way[2] + (r() - 0.5) * wander]);
                stem.pts.push(add(stem.pts[s - 1]!, scale(way, len / segments)));
                stem.rad.push(thick * (1 - 0.85 * s / segments));
            }
            stems.push(stem);
            if (stems.length > MOST_STEMS) throw new Error(`the levels grow more than ${MOST_STEMS} branches: lower a count (each level's is for every branch of the one before)`);
            sprout(stem, li + 1);
        }
    };
    sprout(trunk, 0);
    // A trunk that forks below the crown's top does not stop there: it goes on as the leader, which carries the middle of the
    // crown, thinning to a point as any limb does and bearing what a limb bears. Without it the trunk ended in a stump among its
    // limbs, closed by a point. It is drawn as the same stem as the trunk, one skin and one run of bark, so there is no place
    // where one ends and the other starts. A trunk that reaches the top has thinned to a twig by then, and one that forks at the
    // ground (a bush, a fern) or carries its crown as one head (a palm) has no leader.
    if (levels.length > 0 && fork > 0.2 && fork < 0.8) {
        const end = trunk.pts.length - 1, long = pair(levels[0]!.length, 0.5), wander = (levels[0]!.wander ?? 8) * Math.PI / 180;
        const len = Math.min(h * (p.spread ?? 1) * Math.max(long[0], long[1]), (h - top) * 0.8), thick = trunk.rad[end]!, segments = 6;
        let way = normalize(sub(trunk.pts[end]!, trunk.pts[end - 1]!));
        const leader: Stem = { pts: [trunk.pts[end]!], rad: [thick], len, level: 0, share: 0.6, limb: 1 + (stems.filter((stem) => stem.level === 0).length % 30), rides: 0 };
        for (let s = 1; s <= segments; s++) {
            way = normalize([way[0] + (r() - 0.5) * wander, way[1] + (r() - 0.5) * wander * 0.3, way[2] + (r() - 0.5) * wander]);
            leader.pts.push(add(leader.pts[s - 1]!, scale(way, len / segments)));
            leader.rad.push(thick * (1 - 0.85 * s / segments));
        }
        sprout(leader, 1);
        stems[0] = { ...trunk, pts: [...trunk.pts, ...leader.pts.slice(1)], rad: [...trunk.rad, ...leader.rad.slice(1)], len: trunk.len + len };
    }

    // Wood. A far tree is its trunk; a tree at the middle distance has lost its last level, which was a few pixels of twig.
    const bare = p.leaves === 'none';
    const drawn = (stem: Stem): boolean => (detail === 2 ? true : detail === 1 ? stem.level < Math.max(levels.length - 1, 1) : stem.level < (bare ? 1 : 0));
    const sides = (stem: Stem): number => (detail === 2 ? [12, 6, 4, 3, 3] : detail === 1 ? [6, 4, 3, 3, 3] : [4, 3, 3, 3, 3])[stem.level + 1] ?? 3;
    const positions: Vec3[] = [], faces: Face[] = [];
    // What the wind is told of each vertex: its limb and how far it swings with it, and whether it flutters as a leaf does.
    const held: (readonly [number, number])[] = [];
    // The bark runs along a stem without turning back, the picture's width to a fifth of the tree's height, and on past the
    // picture's edge, where it comes round again. Round a stem it goes the same way: the band is crossed a whole number of times
    // in a turn, each crossing a whole number of faces, and it meets itself from its foot to its top as it does from side to side.
    // A place between two rings of a stem is then a place in the picture whatever the rings' spacing, and no face is the mirror of
    // its neighbour: bark that turned back on itself, as it once did, was a smear from ring to ring and the same shape twice round.
    const bark = rgba(p.bark ?? habit.bark ?? BARK), grain = h * 0.2;
    /**
     * Where a stem's face @p k of @p n lies in the band: which time round it is, and its place among the faces that cross the band
     * that time. The band goes six times round a trunk and three round anything off it, so a thinner stem's bark stays near the
     * trunk's size; each time round it is read a third of the picture further along (BARK_STEP), which comes out even only for a
     * multiple of three. So every stem takes three, or six: where its sides do not divide so, the times are not as wide as each
     * other (a stem of four sides gives them one face, two and one), and its bark is a little broader on some faces than on others,
     * which on a small branch is not seen, where a line of bark out of step was.
     */
    const across = (n: number, level: number, k: number): { time: number; step: number; of: number } => {
        const times = level < 0 && n % 6 === 0 ? 6 : 3, starts = (time: number): number => Math.round(time * n / times);
        let time = 0;
        while (starts(time + 1) <= k) time++;
        return { time, step: k - starts(time), of: starts(time + 1) - starts(time) };
    };
    const barkAt = (run: number, step: number, of: number, time: number): readonly [number, number] =>
        reads(run / grain + time * BARK_STEP, BARK_AT[1] + BARK_INSET + (step / of) * (BARK_AT[3] - BARK_INSET * 2));
    for (const stem of stems) {
        if (!drawn(stem)) continue;
        const last = stem.pts.length - 1, n = sides(stem);
        const keep = detail === 2 ? stem.pts.map((_, i) => i) : detail === 1 ? stem.pts.map((_, i) => i).filter((i) => i % 2 === 0 || i === last) : [0, last >> 1, last];
        let side = square(normalize(sub(stem.pts[1]!, stem.pts[0]!))), run = 0;
        const base = positions.length, runs: number[] = [];
        keep.forEach((i, row) => {
            const way = normalize(sub(stem.pts[Math.min(i + 1, last)]!, stem.pts[Math.max(i - 1, 0)]!));
            // Carried, not found afresh: a bend then does not twist the bark round the stem.
            side = normalize(sub(side, scale(way, dot(side, way))));
            const over = cross(way, side);
            if (row > 0) run += length(sub(stem.pts[i]!, stem.pts[keep[row - 1]!]!));
            runs.push(run);
            for (let k = 0; k < n; k++) {
                const turnBy = k / n * Math.PI * 2;
                positions.push(add(stem.pts[i]!, add(scale(side, Math.cos(turnBy) * stem.rad[i]!), scale(over, Math.sin(turnBy) * stem.rad[i]!))));
                held.push([stem.limb + swings(stem, i / last), 0]);
            }
        });
        for (let row = 0; row + 1 < keep.length; row++) for (let k = 0; k < n; k++) {
            const k1 = (k + 1) % n, a = base + row * n, b = a + n, { time, step, of } = across(n, stem.level, k);
            faces.push({ v: [a + k, a + k1, b + k1, b + k], tag: 'bark', color: bark, smooth: true, cornerUvs: [barkAt(runs[row]!, step, of, time), barkAt(runs[row]!, step + 1, of, time), barkAt(runs[row + 1]!, step + 1, of, time), barkAt(runs[row + 1]!, step, of, time)] });
        }
        // A stem ends in a point, not in a hole: the way it was going, as far again as it is thick.
        const tipRing = base + (keep.length - 1) * n, wayOut = normalize(sub(stem.pts[last]!, stem.pts[last - 1]!));
        // A trunk still thick where it ends (a palm's, under its head) is closed nearly flat: a point there is a spike.
        positions.push(add(stem.pts[last]!, scale(wayOut, stem.rad[last]! * (stem.level < 0 ? 0.4 : 1.5))));
        held.push([stem.limb + swings(stem, 1), 0]);
        for (let k = 0; k < n; k++) {
            const { time, step, of } = across(n, stem.level, k);
            faces.push({ v: [tipRing + k, tipRing + (k + 1) % n, positions.length - 1], tag: 'bark', color: bark, smooth: true, cornerUvs: [barkAt(run, step, of, time), barkAt(run, step + 1, of, time), barkAt(run + stem.rad[last]! * (stem.level < 0 ? 0.4 : 1), step + 0.5, of, time)] });
        }
    }
    const woodFaces = faces.length;

    // Leaves, grown whole whatever is drawn of them: the outline a far tree is drawn by is the outline of these.
    const size = h * habit.leafSize * (p.crown ?? 1), lr = dice((p.seed ?? 1) * 7 + 3);
    const cards: { v: Vec3[]; loops: number[][]; uvs: (readonly [number, number])[]; held: (readonly [number, number])[]; middle: Vec3; vary: number }[] = [];
    for (const stem of stems) {
        const n = bears(stem.level);
        if (n <= 0) continue;
        if (along) {
            // A band from near the stem's foot to a little past its tip, level where the stem is, rolled about it where there are several.
            const rows = stem.pts.length + 1, wide = Math.min(Math.max(size, stem.len / 3), stem.len) / 2, cup = shape === 'frond' ? 0.35 : shape === 'spray' ? 0.15 : 0;
            for (let j = 0; j < n; j++) {
                const roll = j * Math.PI / n + (lr() - 0.5) * 0.5, vary = 0.94 + 0.12 * lr();
                const first = at(stem, 0.1).way, flatWay = cross(first, UP);
                let across = length(flatWay) > 0.2 ? normalize(flatWay) : cross(first, square(first));
                across = add(scale(across, Math.cos(roll)), scale(cross(first, across), Math.sin(roll)));
                const v: Vec3[] = [], uvs: (readonly [number, number])[] = [], rides: (readonly [number, number])[] = [];
                for (let row = 0; row < rows; row++) {
                    const t = row / (rows - 1), on = at(stem, Math.min(0.1 + t * 1.02, 1));
                    const centre = t * 1.02 + 0.1 > 1 ? add(on.point, scale(on.way, stem.len * (t * 1.02 + 0.1 - 1))) : on.point;
                    across = normalize(sub(across, scale(on.way, dot(across, on.way))));
                    const under = cross(on.way, across);
                    for (const c of [-1, 0, 1]) {
                        v.push(add(add(centre, scale(across, c * wide)), scale(under, Math.abs(c) * cup * wide)));
                        uvs.push(reads(TUFT[0] + TUFT[2] * (0.004 + 0.992 * (c + 1) / 2), TUFT[1] + TUFT[2] * (0.996 - 0.992 * t)));
                        // The rib rides its twig; the leaflets either side of it flutter.
                        rides.push([stem.limb + swings(stem, Math.min(0.1 + t * 1.02, 1)), c === 0 ? 0 : 1]);
                    }
                }
                const loops: number[][] = [];
                for (let row = 0; row + 1 < rows; row++) for (let c = 0; c < 2; c++) loops.push([row * 3 + c, row * 3 + c + 1, row * 3 + c + 4, row * 3 + c + 3]);
                cards.push({ v, loops, uvs, held: rides, middle: at(stem, 0.6).point, vary });
            }
            continue;
        }
        for (let j = 0; j < n; j++) {
            // A tuft on the twig, the last at its tip, facing its own way and turned about that at random.
            const sits = n === 1 ? 1 : 0.35 + 0.65 * j / (n - 1), on = at(stem, sits), rides = [stem.limb + swings(stem, sits), 1] as const;
            const facing = normalize([on.way[0] + (lr() - 0.5) * 1.6, on.way[1] + (lr() - 0.5) * 1.6 + 0.3, on.way[2] + (lr() - 0.5) * 1.6]);
            const roll = lr() * Math.PI * 2, half = size * (0.85 + 0.3 * lr()) / 2, vary = 0.94 + 0.12 * lr(), flip = lr() < 0.5;
            const a = square(facing), b = cross(facing, a);
            const U = add(scale(a, Math.cos(roll)), scale(b, Math.sin(roll))), V = sub(scale(b, Math.cos(roll)), scale(a, Math.sin(roll)));
            const corner = (x: number, y: number): Vec3 => add(on.point, add(scale(U, x * half), scale(V, y * half)));
            const uv = [reads(TUFT[0], TUFT[1]), reads(TUFT[0] + TUFT[2], TUFT[1]), reads(TUFT[0] + TUFT[2], TUFT[1] + TUFT[2]), reads(TUFT[0], TUFT[1] + TUFT[2])];
            cards.push({ v: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], loops: [[0, 1, 2, 3]], uvs: flip ? [uv[1]!, uv[0]!, uv[3]!, uv[2]!] : uv, held: [rides, rides, rides, rides], middle: on.point, vary });
        }
    }

    const leaf = p.leaf ?? habit.leaf ?? LEAF;
    const lit = [Math.min(leaf[0]! * 2.3 + 0.03, 1), Math.min(leaf[1]! * 1.65, 1), leaf[2]! * 1.3], deep = [leaf[0]! * 0.42, leaf[1]! * 0.55, leaf[2]! * 0.75];
    const solid = !bare && cards.length > 0 && (detail === 0 || p.leaves === 'solid');
    if (solid) {
        // The crown as one body: rings round where the leaves are, as wide at each height as most of them reach.
        const bands = detail === 2 ? 9 : detail === 1 ? 7 : 5, n = detail === 2 ? 10 : detail === 1 ? 8 : 6;
        const all = cards.flatMap((c) => c.v);
        let lo = Infinity, hi = -Infinity;
        for (const q of all) { lo = Math.min(lo, q[1]); hi = Math.max(hi, q[1]); }
        const rings: { x: number; y: number; z: number; r: number }[] = [];
        for (let band = 0; band < bands; band++) {
            const y = mix(lo, hi, (band + 0.5) / bands), reachY = (hi - lo) / bands, near = all.filter((q) => Math.abs(q[1] - y) <= reachY);
            if (near.length === 0) continue;
            const x = near.reduce((s, q) => s + q[0], 0) / near.length, z = near.reduce((s, q) => s + q[2], 0) / near.length;
            const far = near.map((q) => Math.hypot(q[0] - x, q[2] - z)).sort((i, j) => i - j);
            rings.push({ x, y, z, r: Math.max(far[Math.floor(far.length * 0.75)]!, size * 0.2) });
        }
        // Rounded off above and below: a crown ends in a dome, not in a lid.
        if (rings.length > 2) { rings[0]!.r *= 0.6; rings.at(-1)!.r *= 0.6; }
        const base = positions.length;
        for (const ring of rings) for (let k = 0; k < n; k++) {
            const turnBy = k / n * Math.PI * 2;
            positions.push([ring.x + Math.cos(turnBy) * ring.r, ring.y, ring.z - Math.sin(turnBy) * ring.r]);
            held.push([0, 0]);
        }
        const under = positions.push([rings[0]!.x, lo, rings[0]!.z]) - 1, over = positions.push([rings.at(-1)!.x, hi, rings.at(-1)!.z]) - 1;
        held.push([0, 0], [0, 0]);
        // Half way to the deep green under it and half way to the lit green on top, as its cards go: a body all of the lit green glows.
        const tone = (t: number): readonly [number, number, number, number] => { const toward = t < 0.5 ? deep : lit, by = Math.abs(t - 0.5); return [mix(leaf[0]!, toward[0]!, by), mix(leaf[1]!, toward[1]!, by), mix(leaf[2]!, toward[2]!, by), 1]; };
        const body = (v: number[], t: number): Face => ({ v, tag: 'leaf', color: tone(t), smooth: true, cornerUvs: v.map(() => SOLID_AT) });
        for (let k = 0; k < n; k++) {
            const k1 = (k + 1) % n, topRing = base + (rings.length - 1) * n;
            faces.push(body([base + k1, base + k, under], 0), body([topRing + k, topRing + k1, over], 1));
            for (let ring = 0; ring + 1 < rings.length; ring++) faces.push(body([base + ring * n + k, base + ring * n + k1, base + (ring + 1) * n + k1, base + (ring + 1) * n + k], (ring + 0.5) / Math.max(rings.length - 1, 1)));
        }
    } else if (!bare) {
        // A card is lit as the crown it is part of, not as the flat thing it is: from the way out of the crown, and a little from above.
        const heart: [number, number, number] = [0, 0, 0];
        for (const c of cards) for (let k = 0; k < 3; k++) heart[k]! += c.middle[k]! / cards.length;
        // At the middle distance every other card is drawn, each a third larger: the crown keeps its mass on half the triangles.
        const swell = detail === 1 ? 1.3 : 1;
        cards.forEach((c, which) => {
            if (detail === 1 && which % 2 === 1) return;
            const base = positions.length, out = normalize(sub(c.middle, heart)), toward = out[1] >= 0 ? lit : deep, by = Math.min(Math.abs(out[1]) * 0.5, 0.5);
            const color = rgba([0, 1, 2].map((k) => Math.min(mix(leaf[k]!, toward[k]!, by) * c.vary, 1)));
            const normals = c.v.map((q) => { const o = normalize(sub(q, heart)); return normalize([o[0], o[1] + 0.3, o[2]]); });
            positions.push(...c.v.map((q) => add(c.middle, scale(sub(q, c.middle), swell))));
            held.push(...c.held);
            for (const loop of c.loops) faces.push({ v: loop.map((i) => base + i), tag: 'leaf', color, cornerUvs: loop.map((i) => c.uvs[i]!), cornerNormals: loop.map((i) => normals[i]!) });
        });
    }

    // As tall as asked: the top of what grew stands at `height`, whatever the levels made of it, and whatever of it is drawn, so a
    // tree's three details are one size.
    let highest = 0;
    for (const stem of stems) stem.pts.forEach((q, i) => { highest = Math.max(highest, q[1] + stem.rad[i]!); });
    if (!bare) for (const c of cards) for (const q of c.v) highest = Math.max(highest, q[1]);
    const fit = highest > 0 ? h / highest : 1, where = p.at ?? [0, 0, 0], first = mesh.positions.length;
    const perLevel = levels.map((_, li) => stems.filter((s) => s.level === li).length);
    return {
        positions: [...mesh.positions, ...positions.map((q): Vec3 => [q[0] * fit + where[0], q[1] * fit + where[1], q[2] * fit + where[2]])],
        // The first number is how high up the tree a vertex is, 0..1, and 2 more where it flutters; the second its limb and its swing.
        faces: [...mesh.faces, ...faces.map((f) => ({
            ...f, v: f.v.map((i) => i + first),
            cornerSway: f.v.map((i): readonly [number, number] => [Math.min(Math.max(positions[i]![1] / (highest || 1), 0), 1) + 2 * held[i]![1], held[i]![0]]),
        }))],
        notes: [`tree: a trunk and ${perLevel.join(' + ')} branches by level, ${woodFaces} faces of wood, ${solid ? 'a solid crown' : bare ? 'no leaves' : `${detail === 1 ? Math.ceil(cards.length / 2) : cards.length} leaf cards`}${p.species ? `; ${p.species} is ${describeSpecies(p.species)}` : ''}`],
    };
}
