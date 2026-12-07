// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    tree.ts
 * @brief   A tree in one step: a trunk that leans and forks into limbs, and a crown of leaf clumps on them.
 *
 * @details A tree written part by part is a trunk and a balloon: nobody writes forty limbs and clumps by hand, and what makes a tree
 *          read as one is that its crown hangs on its limbs. So the limbs are grown here (from the trunk, round it, rising and
 *          thinning, twigs off them) and a clump of leaves is put where each ends, and the whole is skinned as one body by the organic
 *          step, bark and leaves tagged and painted. The same numbers grow the same tree, and `detail` grows it three ways: 2 the tree
 *          itself, 1 without its twigs and coarser, 0 a stem and its crown's outline in a few dozen triangles, for a forest a
 *          kilometre off. A plant placed in thousands wants all three.
 */
import { organic, type OrganicPart } from './organic';
import { repeating, scattered } from './tiling';
import { append, paint } from './modelOps';
import { stain } from './stain';
import type { Face, PolyMesh, Vec3 } from './polyMesh';
import { BARK_AT, BARK_INSET, SOLID, SOLID_AT, TUFT, dice, reads } from './treeLayout';
import { SPECIES, TREE_LEAVES, TREE_SPECIES, growBranching, leafLiesAlong, type TreeLeaf, type TreeLevel, type TreeSpecies } from './treeGrowth';

export const TREE_SHAPES = ['round', 'tall', 'flat', 'bush', 'cone'] as const;
export type TreeShape = typeof TREE_SHAPES[number];
export const TREE_BARKS = ['furrowed', 'banded', 'smooth'] as const;
export type TreeBark = typeof TREE_BARKS[number];

export interface TreeParams {
    /** From the ground to the top of the crown, in the model's units. */
    height: number;
    /** round: an oak, a crown as wide as it is tall. tall: a poplar or a birch. flat: an umbrella on long level limbs. bush: a crown that sits on the ground. cone: a conifer, in tiers. */
    shape?: TreeShape;
    /**
     * A known tree, grown level by level as it branches (treeGrowth.ts): its limbs, the branches off them and the twigs off those,
     * each by a rule of its own. In place of `shape`.
     */
    species?: TreeSpecies;
    /** The rules themselves, the first for what leaves the trunk: a species' own where it is given too, a tree of the caller's where not. */
    levels?: readonly TreeLevel[];
    /** With `species` or `levels`: where the trunk gives way to its limbs, how much girth it loses on the way, how wide it stands at its foot. */
    fork?: number;
    taper?: number;
    flare?: number;
    /** What a leaf card shows: a cluster (tuft, round, lobed) or what lies along a twig (needle, frond, spray; with `species` or `levels`). */
    leafShape?: TreeLeaf;
    /** How thick the trunk is, times what its height would have. */
    trunk?: number;
    /** How far the top stands off the foot, as a share of the height. */
    lean?: number;
    /** How many limbs leave the trunk (a conifer's tiers). */
    limbs?: number;
    /** How far the limbs reach, times what the shape would have. */
    spread?: number;
    /** How large the clumps of leaves are, times what the shape would have. */
    crown?: number;
    /** 2 the tree, 1 coarser and without twigs, 0 a stem and the outline of its crown. */
    detail?: number;
    /**
     * cards (default): the crown is leaves, flat cards of a sprig cut out by its picture's alpha, set over each clump and shaded by where
     * they sit in it. solid: one smooth body, a crown of clay, for a toy or for what is only ever seen far off. A tree at detail 0 is solid.
     */
    leaves?: 'cards' | 'solid' | 'none';
    seed?: number;
    /** What the bark is: furrowed (default; an oak, a pine), banded (a birch, a cherry: pale, with dark marks round it) or smooth. */
    barkStyle?: TreeBark;
    /** Linear colours. */
    bark?: readonly number[];
    leaf?: readonly number[];
    at?: Vec3;
}

interface Habit { top: number; limbs: number; rise: number; reach: number; flat: number; clump: number; girth: number }

const HABITS: Record<Exclude<TreeShape, 'cone'>, Habit> = {
    round: { top: 0.56, limbs: 5, rise: 34, reach: 0.30, flat: 0.78, clump: 0.19, girth: 0.040 },
    tall: { top: 0.70, limbs: 4, rise: 56, reach: 0.17, flat: 1.25, clump: 0.14, girth: 0.030 },
    flat: { top: 0.62, limbs: 6, rise: 14, reach: 0.40, flat: 0.48, clump: 0.17, girth: 0.042 },
    bush: { top: 0.22, limbs: 5, rise: 22, reach: 0.46, flat: 0.72, clump: 0.36, girth: 0.030 },
};

const BARK = [0.26, 0.17, 0.10], LEAF = [0.16, 0.36, 0.10];

/** The parts of a tree: its wood as chains, its leaves as clumps. */
export function treeParts(p: TreeParams): OrganicPart[] {
    const grown = growTree(p);
    return [...grown.wood, ...grown.crown];
}

interface Clump { at: Vec3; radii: Vec3 }

/** A tree grown: its wood, its crown as bodies of leaf, and where each clump of leaves hangs. */
function growTree(p: TreeParams): { wood: OrganicPart[]; crown: OrganicPart[]; clumps: Clump[] } {
    const all = growParts(p);
    return { wood: all.parts.filter((part) => part.tag === 'bark'), crown: all.parts.filter((part) => part.tag === 'leaf'), clumps: all.clumps };
}

function growParts(p: TreeParams): { parts: OrganicPart[]; clumps: Clump[] } {
    const h = p.height, shape = p.shape ?? 'round', detail = p.detail ?? 2, r = dice(p.seed ?? 1);
    const parts: OrganicPart[] = [];
    if (shape === 'cone') {
        const girth = h * 0.022 * (p.trunk ?? 1), wide = h * 0.19 * (p.spread ?? 1), tiers = detail === 0 ? 2 : Math.max(3, Math.round(p.limbs ?? 5));
        const lx = (p.lean ?? 0) * h;
        parts.push({ shape: 'chain', tag: 'bark', points: [[0, -h * 0.05, 0, girth * 1.4], [lx * 0.5, h * 0.5, 0, girth * 0.8], [lx, h * 0.97, 0, girth * 0.25]] });
        const coneClumps: Clump[] = [];
        if (detail === 0) {
            // From far off a conifer is a spire: a broad lower half and a narrow upper one.
            parts.push({ shape: 'ellipsoid', tag: 'leaf', at: [lx * 0.45, h * 0.44, 0], radii: [wide * 0.92 * (p.crown ?? 1), h * 0.26, wide * 0.92 * (p.crown ?? 1)] });
            parts.push({ shape: 'ellipsoid', tag: 'leaf', at: [lx * 0.75, h * 0.74, 0], radii: [wide * 0.5 * (p.crown ?? 1), h * 0.24, wide * 0.5 * (p.crown ?? 1)] });
            return { parts, clumps: [] };
        }
        for (let t = 0; t < tiers; t++) {
            const u = tiers > 1 ? t / (tiers - 1) : 0, y = h * (0.2 + 0.68 * u), w = wide * (1 - 0.8 * u) * (0.9 + 0.2 * r()) * (p.crown ?? 1);
            const x = lx * (0.2 + 0.68 * u), skirt = h * 0.74 / tiers;
            // A tier is a skirt that droops: wide and thin below, a narrower lift above it.
            parts.push({ shape: 'ellipsoid', tag: 'leaf', at: [x, y, 0], radii: [w, skirt * 0.36, w] });
            parts.push({ shape: 'ellipsoid', tag: 'leaf', at: [x, y + skirt * 0.42, 0], radii: [w * 0.62, skirt * 0.62, w * 0.62] });
            coneClumps.push({ at: [x, y + skirt * 0.2, 0], radii: [w, skirt * 0.7, w] });
        }
        return { parts, clumps: coneClumps };
    }
    const habit = HABITS[shape];
    const girth = h * habit.girth * (p.trunk ?? 1), top = habit.top * h;
    const lean = (p.lean ?? 0.03) * h, turn = r() * Math.PI * 2, lx = Math.cos(turn) * lean, lz = Math.sin(turn) * lean;
    // The trunk: thick at the foot (and under the ground, so it stands in a slope), bending a little on its way up.
    const along = (t: number): Vec3 => [lx * t * t + Math.sin(t * 3 + turn) * girth * 0.5, top * t, lz * t * t + Math.cos(t * 2.3 + turn) * girth * 0.5];
    const stem: number[][] = [[0, -h * 0.07, 0, girth * 1.5]];
    for (const [t, thick] of [[0.12, 1.1], [0.45, 0.85], [0.8, 0.66], [1, 0.5]] as const) stem.push([...along(t), girth * thick]);
    parts.push({ shape: 'chain', tag: 'bark', points: detail === 0 ? [stem[0]!, stem[stem.length - 1]!] : stem });
    const count = Math.max(2, Math.round(p.limbs ?? habit.limbs)), clump = habit.clump * h * (p.crown ?? 1);
    const clumps: Clump[] = [];
    const leaves = (at: Vec3, size: number): void => {
        const c = clump * size * (0.85 + 0.4 * r());
        clumps.push({ at, radii: [c * (0.9 + 0.25 * r()), c * habit.flat, c * (0.9 + 0.25 * r())] });
    };
    for (let i = 0; i < count; i++) {
        // Round the trunk by the golden angle, so no two limbs stand over each other, each from a little higher than the last.
        const a = turn + i * 2.39996 + (r() - 0.5) * 0.5, t = 0.6 + 0.4 * (i / (count - 1)), from = along(t);
        const rise = (habit.rise + (r() - 0.5) * 22) * Math.PI / 180, len = habit.reach * h * (p.spread ?? 1) * (0.8 + 0.4 * r());
        const dx = Math.cos(a) * Math.cos(rise), dy = Math.sin(rise), dz = Math.sin(a) * Math.cos(rise);
        const mid: Vec3 = [from[0] + dx * len * 0.55, from[1] + dy * len * 0.55 + len * 0.06, from[2] + dz * len * 0.55];
        const end: Vec3 = [from[0] + dx * len, from[1] + dy * len + len * 0.2, from[2] + dz * len];
        if (detail > 0) parts.push({ shape: 'chain', tag: 'bark', points: [[...from, girth * 0.46], [...mid, girth * 0.3], [...end, girth * 0.16]] });
        leaves(end, 1);
        if (detail > 1) {
            // A twig off the limb's middle, to one side, with a smaller clump of its own: what fills a crown between its limbs.
            const b = a + (r() < 0.5 ? 1 : -1) * (0.7 + 0.5 * r()), tl = len * (0.45 + 0.2 * r());
            const tip: Vec3 = [mid[0] + Math.cos(b) * tl * 0.8, mid[1] + tl * 0.5, mid[2] + Math.sin(b) * tl * 0.8];
            parts.push({ shape: 'chain', tag: 'bark', points: [[...mid, girth * 0.24], [...tip, girth * 0.12]] });
            leaves(tip, 0.72);
        }
    }
    // The leader: the crown's top stands over the trunk.
    const crest = along(1);
    leaves([crest[0], crest[1] + clump * habit.flat * 0.7, crest[2]], shape === 'tall' ? 1.05 : 1.2);
    if (shape === 'tall') for (const t of [0.72, 0.86]) { const at = along(t); leaves([at[0] + (r() - 0.5) * clump, at[1], at[2] + (r() - 0.5) * clump], 0.95); }
    if (detail === 0) {
        // From far off a crown is its outline: one body as large as all its clumps together, and its top.
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const c of clumps) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, c.at[k]! - c.radii[k]! * 0.9); hi[k] = Math.max(hi[k]!, c.at[k]! + c.radii[k]! * 0.9); }
        parts.push({ shape: 'ellipsoid', tag: 'leaf', at: [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2], radii: [(hi[0]! - lo[0]!) / 2, (hi[1]! - lo[1]!) / 2, (hi[2]! - lo[2]!) / 2] });
    } else {
        for (const c of clumps) parts.push({ shape: 'ellipsoid', tag: 'leaf', at: c.at, radii: c.radii, rotate: [(r() - 0.5) * 24, r() * 360, (r() - 0.5) * 24] });
    }
    return { parts, clumps };
}

export function tree(mesh: PolyMesh, p: TreeParams): PolyMesh {
    if (!(p.height > 0)) throw new Error(`height ${p.height} must be above 0: the top of the crown, in the model's units`);
    if (p.shape !== undefined && !TREE_SHAPES.includes(p.shape)) throw new Error(`shape ${JSON.stringify(p.shape)} must be one of ${TREE_SHAPES.join(', ')}`);
    const detail = p.detail ?? 2;
    if (![0, 1, 2].includes(detail)) throw new Error('detail is 2 (the tree), 1 (coarser, no twigs) or 0 (a stem and the outline of its crown, for far off)');
    if (p.barkStyle !== undefined && !TREE_BARKS.includes(p.barkStyle)) throw new Error(`barkStyle ${JSON.stringify(p.barkStyle)} must be one of ${TREE_BARKS.join(', ')}`);
    if (p.leaves !== undefined && p.leaves !== 'cards' && p.leaves !== 'solid' && p.leaves !== 'none') throw new Error('leaves is cards (cut out by a picture), solid (one smooth body) or none (a bare tree, with `species` or `levels`)');
    for (const key of ['trunk', 'spread', 'crown'] as const) if (p[key] !== undefined && !(p[key]! > 0)) throw new Error(`${key} ${p[key]} must be above 0`);
    if (p.species !== undefined && !TREE_SPECIES.includes(p.species)) throw new Error(`species ${JSON.stringify(p.species)} must be one of ${TREE_SPECIES.join(', ')}; any other tree is \`levels\` of its own`);
    if (p.leafShape !== undefined && !TREE_LEAVES.includes(p.leafShape)) throw new Error(`leafShape ${JSON.stringify(p.leafShape)} must be one of ${TREE_LEAVES.join(', ')}`);
    const branching = p.species !== undefined || p.levels !== undefined;
    if (branching) {
        if (p.shape !== undefined) throw new Error('`shape` is the outline of a quick tree and `species` or `levels` how a tree branches: give one');
        if (p.fork !== undefined && !(p.fork > 0 && p.fork <= 1)) throw new Error(`fork ${p.fork} is a share of the height, above 0 and up to 1`);
        return growBranching(mesh, p);
    }
    for (const key of ['fork', 'taper', 'flare'] as const) if (p[key] !== undefined) throw new Error(`${key} goes with \`species\` or \`levels\``);
    if (p.leaves === 'none') throw new Error('a bare tree is grown by its branches: give `species` or `levels` with leaves none');
    if (p.leafShape !== undefined && leafLiesAlong(p.leafShape)) throw new Error(`a ${p.leafShape} lies along a twig, and a tree by \`shape\` has clumps and no twigs for it: give \`species\` or \`levels\``);
    const h = p.height, bark = p.bark ?? BARK, leaf = p.leaf ?? LEAF;
    const cards = detail > 0 && (p.leaves ?? 'cards') === 'cards';
    const resolution = detail === 2 ? 112 : detail === 1 ? 60 : 24;
    const grown = growTree(p);
    const parts = cards ? grown.wood : [...grown.wood, ...grown.crown];
    // Wood thinner than a cell of the skin's grid would vanish from it: a twig is drawn no thinner than the grid can hold.
    let lo = Infinity, hi = -Infinity;
    for (const part of parts) for (const q of part.points ?? []) for (let k = 0; k < 3; k++) { lo = Math.min(lo, q[k]! - q[3]!); hi = Math.max(hi, q[k]! + q[3]!); }
    for (const part of parts) if (part.shape === 'ellipsoid') for (let k = 0; k < 3; k++) { lo = Math.min(lo, part.at![k]! - part.radii![k]!); hi = Math.max(hi, part.at![k]! + part.radii![k]!); }
    const least = Math.max(hi - lo, h * (cards ? 0.6 : 1)) / resolution * 0.95;
    const held = parts.map((part) => part.points ? { ...part, points: part.points.map((q) => [q[0]!, q[1]!, q[2]!, Math.max(q[3]!, least)]) }
        : part.radii ? { ...part, radii: [Math.max(part.radii[0]!, least), Math.max(part.radii[1]!, least), Math.max(part.radii[2]!, least)] as Vec3 } : part);
    let out = organic(mesh, {
        parts: held,
        resolution,
        blend: h * (detail === 0 ? 0.035 : 0.024),
        ...(detail > 0 && !cards ? { noise: { amplitude: h * 0.012, scale: h * 0.12, octaves: 2, seed: p.seed ?? 1 } } : {}),
        ...(p.at ? { at: p.at } : {}),
    });
    out = paint(out, { faces: 'bark', color: bark });
    // A crown is lit from above and deep underneath: what makes it read as clumps, and not as one balloon.
    const lit = [Math.min(leaf[0]! * 2.3 + 0.03, 1), Math.min(leaf[1]! * 1.65, 1), leaf[2]! * 1.3], deep = [leaf[0]! * 0.42, leaf[1]! * 0.55, leaf[2]! * 0.75];
    if (!cards) {
        out = paint(out, { faces: 'leaf', color: leaf });
        out = stain(out, { faces: 'leaf', color: lit, facing: [0, 1, 0], threshold: 0.2, softness: 0.6, amount: 0.75 });
        out = stain(out, { faces: 'leaf', color: deep, facing: [0, -1, 0], threshold: 0.1, softness: 0.5, amount: 0.7 });
        if (detail > 0) out = stain(out, { faces: 'leaf', color: deep, where: 'cavity', amount: 0.4 });
        // A solid crown reads the white of a tree's picture, should it be drawn with one: a far tree shares its material with the near ones.
        out = { ...out, faces: out.faces.map((f) => (f.tag === 'bark' ? f : { ...f, cornerUvs: f.v.map(() => SOLID_AT) })) };
        return barked(out, held, p.at ?? [0, 0, 0], h);
    }
    out = barked(out, held, p.at ?? [0, 0, 0], h);
    // The leaves: a few large tufts over each clump, facing out of it and overlapping, lighter toward its top and deeper under it
    // and inside. A crown painted this way is masses with a leafy edge, as it is seen from where a game stands, and not a count of leaves.
    const r = dice((p.seed ?? 1) * 7 + 3), off = p.at ?? [0, 0, 0];
    const perClump = detail === 2 ? 10 : 5;
    // A card is lit as the crown it is part of, not as the flat thing it is: from the way out of its clump and out of the whole crown.
    const sum = [0, 0, 0];
    for (const clump of grown.clumps) for (let k = 0; k < 3; k++) sum[k]! += (off[k]! + clump.at[k]!) / (grown.clumps.length || 1);
    const heart: Vec3 = [sum[0]!, sum[1]!, sum[2]!];
    for (const clump of grown.clumps) {
        const size = Math.max(clump.radii[0], clump.radii[2]) * (detail === 2 ? 1.5 : 1.8);
        for (let c = 0; c < perClump; c++) {
            // Ways out of the clump spread evenly round it (a golden turn apart), more of them up than down: the underside of a
            // crown is seen least and shades itself, and tufts thrown at random leave one side bare.
            const y = Math.min(-0.35 + 1.3 * ((c + 0.5) / perClump) + (r() - 0.5) * 0.2, 1), a = c * 2.39996 + r() * 0.6, flat = Math.sqrt(Math.max(1 - y * y, 0));
            const d: Vec3 = [Math.cos(a) * flat, y, Math.sin(a) * flat];
            const inside = c % 5 === 4 ? 0.2 : 0.55;
            const mid: Vec3 = [off[0]! + clump.at[0] + d[0] * clump.radii[0] * inside, off[1]! + clump.at[1] + d[1] * clump.radii[1] * inside, off[2]! + clump.at[2] + d[2] * clump.radii[2] * inside];
            // The tuft faces out of the clump, tipped a little its own way and turned about that at random.
            const tip: Vec3 = [d[0] + (r() - 0.5) * 0.5, d[1] + (r() - 0.5) * 0.5, d[2] + (r() - 0.5) * 0.5];
            const tl = Math.hypot(tip[0], tip[1], tip[2]) || 1;
            const n: Vec3 = [tip[0] / tl, tip[1] / tl, tip[2] / tl];
            const pick: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
            const side: Vec3 = [n[1] * pick[2] - n[2] * pick[1], n[2] * pick[0] - n[0] * pick[2], n[0] * pick[1] - n[1] * pick[0]];
            const sl = Math.hypot(side[0], side[1], side[2]) || 1, roll = r() * Math.PI * 2;
            const u: Vec3 = [side[0] / sl, side[1] / sl, side[2] / sl];
            const w: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
            const cu = Math.cos(roll), su = Math.sin(roll);
            const U: Vec3 = [u[0] * cu + w[0] * su, u[1] * cu + w[1] * su, u[2] * cu + w[2] * su];
            const V: Vec3 = [w[0] * cu - u[0] * su, w[1] * cu - u[1] * su, w[2] * cu - u[2] * su];
            const s = size * (0.85 + 0.3 * r()) / 2;
            const out3 = (q: Vec3): Vec3 => {
                const a2: Vec3 = [q[0] - off[0]! - clump.at[0], q[1] - off[1]! - clump.at[1], q[2] - off[2]! - clump.at[2]], b2: Vec3 = [q[0] - heart[0], q[1] - heart[1], q[2] - heart[2]];
                const la = Math.hypot(a2[0], a2[1], a2[2]) || 1, lb = Math.hypot(b2[0], b2[1], b2[2]) || 1;
                const s2: Vec3 = [a2[0] / la + b2[0] / lb, a2[1] / la + b2[1] / lb + 0.25, a2[2] / la + b2[2] / lb], ls = Math.hypot(s2[0], s2[1], s2[2]) || 1;
                return [s2[0] / ls, s2[1] / ls, s2[2] / ls];
            };
            const corner = (a1: number, b1: number): Vec3 => [mid[0] + U[0] * a1 * s + V[0] * b1 * s, mid[1] + U[1] * a1 * s + V[1] * b1 * s, mid[2] + U[2] * a1 * s + V[2] * b1 * s];
            const up = inside > 0.5 ? d[1] : d[1] * 0.3 - 0.35, tone = up >= 0 ? lit : deep, by = Math.min(Math.abs(up) * 0.5, 0.5), vary = 0.94 + 0.12 * r();
            const color = [0, 1, 2].map((k) => Math.min((leaf[k]! + (tone[k]! - leaf[k]!) * by) * vary, 1));
            const before = out.faces.length;
            const quad = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], lit4 = quad.map(out3);
            out = append(out, quad, [[0, 1, 2, 3]], { tag: 'leaf', color });
            const flip = r() < 0.5;
            const uv = [reads(TUFT[0], TUFT[1]), reads(TUFT[0] + TUFT[2], TUFT[1]), reads(TUFT[0] + TUFT[2], TUFT[1] + TUFT[2]), reads(TUFT[0], TUFT[1] + TUFT[2])];
            out = { ...out, faces: out.faces.map((f, i) => (i === before ? { ...f, cornerUvs: flip ? [uv[1]!, uv[0]!, uv[3]!, uv[2]!] : uv, cornerNormals: lit4 } : f)) };
        }
    }
    return out;
}

/**
 * Lays the bark over the wood: each place on it reads the picture by how far along its limb it is and how far round it, so the grain
 * runs up a trunk and out along a branch. @p wood is the chains the skin was drawn from, @p off where the tree stands.
 */
function barked(mesh: PolyMesh, wood: readonly OrganicPart[], off: readonly number[], h: number): PolyMesh {
    const limbs: { a: Vec3; b: Vec3; from: number; side: Vec3; over: Vec3 }[] = [];
    for (const part of wood) {
        let run = 0;
        const pts = part.points ?? [];
        for (let i = 0; i + 1 < pts.length; i++) {
            const a: Vec3 = [pts[i]![0]! + off[0]!, pts[i]![1]! + off[1]!, pts[i]![2]! + off[2]!], b: Vec3 = [pts[i + 1]![0]! + off[0]!, pts[i + 1]![1]! + off[1]!, pts[i + 1]![2]! + off[2]!];
            const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(d[0], d[1], d[2]);
            if (len < 1e-6) continue;
            const ax: Vec3 = [d[0] / len, d[1] / len, d[2] / len], pick: Vec3 = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
            const s: Vec3 = [ax[1] * pick[2] - ax[2] * pick[1], ax[2] * pick[0] - ax[0] * pick[2], ax[0] * pick[1] - ax[1] * pick[0]], sl = Math.hypot(s[0], s[1], s[2]);
            const side: Vec3 = [s[0] / sl, s[1] / sl, s[2] / sl];
            limbs.push({ a, b, from: run, side, over: [ax[1] * side[2] - ax[2] * side[1], ax[2] * side[0] - ax[0] * side[2], ax[0] * side[1] - ax[1] * side[0]] });
            run += len;
        }
    }
    if (limbs.length === 0) return mesh;
    // The picture's width to a fifth of the tree's height along a limb, running on past the picture's side where it comes round
    // again, and its band three times round: the way a tree grown by its branches reads the same bark (treeGrowth.ts). A face is laid by
    // the limb its middle is nearest, all its corners by that one limb, so no face is drawn out between two limbs' measures; and
    // every corner is kept in the one crossing of the band its middle is in, so no face reaches across the band's edge.
    const along = h * 0.2, inset = BARK_INSET, ROUND = 3;
    const measure = (q: Vec3, limb: typeof limbs[number]): { run: number; turn: number; far: number } => {
        const d: Vec3 = [limb.b[0] - limb.a[0], limb.b[1] - limb.a[1], limb.b[2] - limb.a[2]], len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        const s = Math.min(Math.max(((q[0] - limb.a[0]) * d[0] + (q[1] - limb.a[1]) * d[1] + (q[2] - limb.a[2]) * d[2]) / len2, 0), 1);
        const o: Vec3 = [q[0] - limb.a[0] - d[0] * s, q[1] - limb.a[1] - d[1] * s, q[2] - limb.a[2] - d[2] * s];
        return {
            run: limb.from + Math.sqrt(len2) * s,
            turn: Math.atan2(o[0] * limb.over[0] + o[1] * limb.over[1] + o[2] * limb.over[2], o[0] * limb.side[0] + o[1] * limb.side[1] + o[2] * limb.side[2]) / (Math.PI * 2),
            far: o[0] * o[0] + o[1] * o[1] + o[2] * o[2],
        };
    };
    const laid = (f: Face): Face => {
        const mid: Vec3 = [0, 1, 2].map((k) => f.v.reduce((sum, v) => sum + mesh.positions[v]![k]!, 0) / f.v.length) as unknown as Vec3;
        let limb = limbs[0]!, here = measure(mid, limb);
        for (const other of limbs) {
            const m = measure(mid, other);
            if (m.far < here.far) { limb = other; here = m; }
        }
        const crossing = Math.floor(here.turn * ROUND);
        return {
            ...f,
            cornerUvs: f.v.map((v) => {
                const m = measure(mesh.positions[v]!, limb);
                // The same way round as the face's middle: a corner just past where the turn starts again is beside it, not a turn away.
                const turn = m.turn - here.turn > 0.5 ? m.turn - 1 : m.turn - here.turn < -0.5 ? m.turn + 1 : m.turn;
                return reads(m.run / along, BARK_AT[1] + inset + Math.min(Math.max(turn * ROUND - crossing, 0), 1) * (BARK_AT[3] - inset * 2));
            }),
        };
    };
    return { ...mesh, faces: mesh.faces.map((f) => (f.tag === 'bark' ? laid(f) : f)) };
}

/**
 * The picture a tree's leaf cards are cut out by: a tuft of leaves, solid at its heart and leaves at its rim, white (a card's own colour is the leaf's), clear round
 * it, with a solid corner the wood reads. `size` pixels a side, RGBA.
 */
export function treeLeafPicture(size = 256, bark: TreeBark = 'furrowed', shape: TreeLeaf = 'tuft'): Uint8Array {
    return drawTreePictures(size, bark, shape).rgba;
}

/**
 * The relief that goes with a tree's picture, as a normal map laid the same way: its bark's ridges and the cracks between them, and
 * each leaf folded a little along its rib and curled toward its tip, so a crown of flat cards catches the light leaf by leaf.
 */
export function treeNormalPicture(size = 256, bark: TreeBark = 'furrowed', shape: TreeLeaf = 'tuft'): Uint8Array {
    return drawTreePictures(size, bark, shape).normal;
}

function drawTreePictures(size: number, bark: TreeBark, shape: TreeLeaf): { rgba: Uint8Array; normal: Uint8Array } {
    const rgba = new Uint8Array(size * size * 4), r = dice(91), hue = dice(92);
    // Facing straight out wherever nothing says otherwise.
    const normal = new Uint8Array(size * size * 4);
    for (let k = 0; k < normal.length; k += 4) { normal[k] = 128; normal[k + 1] = 128; normal[k + 2] = 255; normal[k + 3] = 255; }
    // Every shape but the tuft is held inside the square a card shows: a leaf across its edge is a leaf cut by a straight line.
    const rim = shape === 'tuft' ? -size : Math.ceil(size * 0.025), x0 = size * TUFT[0], y0 = size * TUFT[1], x1 = x0 + size * TUFT[2], y1 = y0 + size * TUFT[2];
    const put = (x: number, y: number, tone: number, alpha: number, tint: readonly [number, number], tx: number, ty: number): void => {
        if (x < 0 || y < 0 || x >= size || y >= size) return;
        if (x < x0 + rim || y < y0 + rim || x >= x1 - rim || y >= y1 - rim) return;
        const k = (y * size + x) * 4, a = Math.round(alpha * 255);
        if (a <= rgba[k + 3]!) return;
        // Red is the leaf's tone, which is all a far card reads; green and blue turn some leaves toward yellow.
        const t = Math.min(tone, 1) * 255;
        rgba[k] = Math.round(t); rgba[k + 1] = Math.round(t * tint[0]); rgba[k + 2] = Math.round(t * tint[1]); rgba[k + 3] = a;
        // A picture's rows run down and a normal map's green runs up.
        const l = Math.hypot(tx, ty, 1);
        normal[k] = Math.round((tx / l * 0.5 + 0.5) * 255); normal[k + 1] = Math.round((-ty / l * 0.5 + 0.5) * 255); normal[k + 2] = Math.round((1 / l * 0.5 + 0.5) * 255);
    };
    // A leaf is a pointed oval lying along its own way, lighter toward its edge than along its rib.
    const span = size * TUFT[2], cx = size * TUFT[0] + span / 2, cy = size * TUFT[1] + span / 2;
    const leafAt = (ox: number, oy: number, turn: number, long: number, wide: number, shade: number): void => {
        const ca = Math.cos(turn), sa = Math.sin(turn), reach = Math.ceil(long);
        // Most leaves are the tree's green and some have begun to turn: what keeps a crown from being one flat colour.
        const turned = hue(), tint: readonly [number, number] = turned < 0.14 ? [0.97, 0.58] : turned < 0.32 ? [0.99, 0.8] : [1, 1];
        for (let y = Math.floor(oy - reach); y <= oy + reach; y++) for (let x = Math.floor(ox - reach); x <= ox + reach; x++) {
            const px = x - ox, py = y - oy, along = (px * ca + py * sa) / long, across = (-px * sa + py * ca) / wide;
            if (along < -1 || along > 1) continue;
            // A pointed oval: as wide as the way along leaves it.
            const edge = (1 - along * along) * (0.55 + 0.45 * (along < 0 ? 1 : 1 - along * 0.6));
            const inside = edge - Math.abs(across);
            if (inside <= 0) continue;
            // Where a leaf lies over the one under it its rim is in that one's shade: what parts leaf from leaf in a solid mass.
            // Folded along its rib, each half tilted to it, and curling down toward its tip; the rib itself a pale line.
            const fold = -0.45 * Math.max(-1, Math.min(1, across / Math.max(edge, 1e-6))), curl = 0.3 * along;
            const rib = Math.abs(across) * wide < Math.max(0.6, wide * 0.07) ? 1.1 : 1;
            put(x, y, shade * rib * (0.74 + 0.26 * Math.min(inside * 2.4, 1)) * (0.9 + 0.1 * (along + 1) / 2), Math.min(inside * wide * 0.6, 1), tint, fold * -sa + curl * ca, fold * ca + curl * sa);
        }
    };
    if (leafLiesAlong(shape)) {
        // What lies along a twig: a rib from the foot of the square to its top, and off it by turns needles, the leaflets of a frond
        // (longest at its middle) or the leaves of a spray, each leaning toward the tip and more so near it.
        const foot = cy + span / 2 - rim * 2, run = span - rim * 4;
        const [pairs, long, wide, lean, tipLean] = shape === 'needle' ? [40, 0.2, 0.022, 1.0, 0.5] : shape === 'frond' ? [20, 0.17, 0.028, 1.25, 0.45] : [8, 0.12, 0.036, 0.85, 0.6];
        leafAt(cx, foot - run / 2, -Math.PI / 2, run / 2, span * (shape === 'spray' ? 0.016 : 0.02), 0.62);
        for (let i = 0; i < pairs; i++) for (const side of [-1, 1]) {
            const t = (i + (side > 0 ? 0.5 : 0)) / pairs, y = foot - run * t * 0.93, a = lean + (tipLean - lean) * t;
            const swell = shape === 'needle' ? 1 - 0.5 * t : shape === 'frond' ? Math.sin(Math.PI * (0.15 + 0.8 * t)) : 1 - 0.25 * t;
            const dx = side * Math.sin(a), dy = -Math.cos(a), half = span * long * swell * (0.9 + 0.2 * r());
            leafAt(cx + dx * half, y + dy * half, Math.atan2(dy, dx), half, span * wide * (0.9 + 0.2 * r()), 0.8 + 0.2 * r());
        }
    } else if (shape === 'lobed') {
        // Fewer and larger leaves, each five lobes fanned from its foot: a maple's, an oak's, a plane's.
        for (const [count, out, long] of [[4, 0.04, 0.13], [7, 0.15, 0.14], [11, 0.27, 0.14], [14, 0.36, 0.13]] as const) {
            for (let i = 0; i < count; i++) {
                const a = (i / count) * Math.PI * 2 + r() * 0.6, d = span * out * (0.9 + 0.15 * r()), turn = a + (r() - 0.5) * 0.8, shade = (0.74 + 0.6 * out) * (0.9 + 0.1 * r());
                const fx = cx + Math.cos(a) * d - Math.cos(turn) * span * long * 0.5, fy = cy + Math.sin(a) * d - Math.sin(turn) * span * long * 0.5;
                for (const [fan, reach] of [[-1.25, 0.5], [-0.62, 0.8], [0, 1], [0.62, 0.8], [1.25, 0.5]] as const) {
                    const half = span * long * reach * 0.5;
                    leafAt(fx + Math.cos(turn + fan) * half, fy + Math.sin(turn + fan) * half, turn + fan, half, span * long * 0.17, shade);
                }
            }
        }
    } else if (shape === 'round') {
        // Small leaves nearly as wide as they are long, set a little apart: a birch's, an aspen's, with sky between them at the rim.
        for (const [count, out] of [[4, 0.03], [8, 0.1], [13, 0.19], [18, 0.28], [22, 0.36]] as const) {
            for (let i = 0; i < count; i++) {
                const a = (i / count) * Math.PI * 2 + r() * 0.5, d = span * out * (0.9 + 0.15 * r());
                leafAt(cx + Math.cos(a) * d, cy + Math.sin(a) * d, a + (r() - 0.5) * 1.2, span * 0.062 * (0.9 + 0.25 * r()), span * 0.058 * (0.9 + 0.25 * r()), (0.74 + 0.6 * out) * (0.9 + 0.1 * r()));
            }
        }
    } else {
        // A tuft: leaves lying outward round a middle in rings, the inner over the outer as scales lie, close enough to leave no sky
        // inside it. Its heart is deeper than its rim, as the middle of a mass of leaves is.
        for (const [count, out, long] of [[4, 0.03, 0.085], [8, 0.09, 0.09], [12, 0.17, 0.095], [16, 0.25, 0.095], [20, 0.33, 0.095]] as const) {
            for (let i = 0; i < count; i++) {
                const a = (i / count) * Math.PI * 2 + r() * 0.5, d = span * out * (0.9 + 0.15 * r());
                leafAt(cx + Math.cos(a) * d, cy + Math.sin(a) * d, a + (r() - 0.5) * 0.8, span * long * (0.9 + 0.25 * r()), span * 0.05 * (0.9 + 0.25 * r()), (0.74 + 0.6 * out) * (0.9 + 0.1 * r()));
            }
        }
    }
    // The white a solid crown reads, and the bark: grey, as the wood's own colour is what it tints.
    const fill = (box: readonly number[], tone: (u: number, v: number) => number, relief = 0): void => {
        const x0 = Math.round(box[0]! * size), y0 = Math.round(box[1]! * size), w = Math.round(box[2]! * size), hgt = Math.round(box[3]! * size);
        const tones = new Float32Array(w * hgt);
        for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) {
            const k = ((y0 + y) * size + x0 + x) * 4, value = Math.min(Math.max(tone((x + 0.5) / w, (y + 0.5) / hgt), 0), 1), g = Math.round(value * 255);
            tones[y * w + x] = value;
            rgba[k] = g; rgba[k + 1] = g; rgba[k + 2] = g; rgba[k + 3] = 255;
        }
        if (relief <= 0) return;
        // What is dark in bark is deep: its tone is read as a height, and the slope of that is the way each place faces. Measured
        // against the block's own size, so a larger picture is the same bark drawn finer and not a steeper one.
        const at = (x: number, y: number): number => tones[Math.max(0, Math.min(hgt - 1, y)) * w + Math.max(0, Math.min(w - 1, x))]!;
        for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) {
            const k = ((y0 + y) * size + x0 + x) * 4;
            const tx = -(at(x + 1, y) - at(x - 1, y)) * relief * hgt * 0.07, ty = -(at(x, y + 1) - at(x, y - 1)) * relief * hgt * 0.07, l = Math.hypot(tx, ty, 1);
            normal[k] = Math.round((tx / l * 0.5 + 0.5) * 255); normal[k + 1] = Math.round((-ty / l * 0.5 + 0.5) * 255); normal[k + 2] = Math.round((1 / l * 0.5 + 0.5) * 255);
        }
    };
    fill(SOLID, () => 1);
    // Bark is drawn in the measure it has on the tree: the band is laid a third of the way round a trunk and some four times as
    // far along it, so a place in it is [along, across] with the way across as the unit. It comes round both ways: everything
    // here is read from noise that repeats after the band's length and after its height, so bark laid again beside itself along a
    // stem or round it shows no join. A stem reads the band a little inside its upper and lower edges (BARK_INSET), and what lies
    // outside those is the bark carried on round, so a filtered texel at the edge takes its neighbour's and not the picture's.
    const LONG = 4, MARGIN = BARK_INSET / BARK_AT[3];
    const round = (v: number): number => (v - MARGIN) / (1 - 2 * MARGIN);
    const noise = (u: number, y: number, fx: number, fy: number, seed: number): number => repeating(u * fx, y * fy, fx, fy, seed);
    fill(BARK_AT, bark === 'smooth'
        // A skin with little on it: a slow mottle, a fine grain along the stem, and the pores it breathes by.
        ? (u, v) => {
            const y = round(v), pore = scattered(u * 24, y * 9, 24, 9, 61);
            return 0.9 + 0.045 * noise(u, y, 4, 3, 62) + 0.025 * noise(u, y, 30, 22, 63) - (pore.f1 < 0.14 && pore.which > 0.3 ? 0.18 * (1 - pore.f1 / 0.14) : 0);
        }
        : bark === 'banded'
        // Pale bark with dark marks lying round the stem, each a short dash, the hairlines where it peels round it, and a scar or two.
        ? (u, v) => {
            const y = round(v);
            let tone = 0.94 + 0.03 * noise(u, y, 40, 2, 64) + 0.02 * noise(u, y, 5, 3, 65);
            // Dashes: thin lines round the stem where one noise crosses nothing, kept only where another is high, so each is short.
            const line = Math.abs(noise(u, y, 20, 1, 68)), kept = noise(u, y, 9, 5, 69);
            if (line < 0.035 && kept > 0.3) tone = Math.min(tone, 0.3 + 0.6 * (line / 0.035));
            // Where it peels: hairlines round the stem, a few of them, darker than the skin.
            const peel = Math.abs(noise(u, y, 13, 1, 70));
            if (peel < 0.02) tone -= 0.1 * (1 - peel / 0.02);
            // A scar where a branch was: dark, lying across the stem.
            for (const [su, sv] of [[0.27, 0.3], [0.71, 0.75]] as const) {
                const dx = Math.min(Math.abs(u - su), 1 - Math.abs(u - su)) * LONG / 0.05, wrapped = Math.abs(y - sv), dy = Math.min(wrapped, 1 - wrapped) / 0.14, r = dx * dx + dy * dy;
                if (r < 1) tone = Math.min(tone, 0.24 + 0.7 * Math.sqrt(r));
            }
            return tone * (0.97 + 0.03 * noise(u, y, 60, 40, 71));
        }
        // Ridges many times longer than they are wide, each its own shade, parted by cracks that run with the stem, wander, and
        // here and there cross from one to the next; and on each ridge the fibre of the bark, running the same way.
        : (u, v) => {
            const y = round(v);
            const wander = 0.45 * noise(u, y, 3, 2, 66) + 0.2 * noise(u, y, 8, 3, 67);
            const plate = scattered(u * 4 + 0.3 * noise(u, y, 3, 6, 72), y * 7 + wander, 4, 7, 73);
            // A crack is as wide as it likes: narrow where the ridges press, open where they have drawn apart.
            const open = 0.1 + 0.1 * (0.5 + 0.5 * noise(u, y, 6, 4, 74));
            const t = Math.max(0, Math.min(1, (plate.f2 - plate.f1) / open)), up = t * t * (3 - 2 * t);
            const fibre = 0.08 * noise(u, y, 6, 50, 68) + 0.05 * noise(u, y, 20, 110, 69);
            return (0.3 + 0.56 * up) * (1 + 0.12 * plate.which) + up * fibre;
        }, bark === 'smooth' ? 0.3 : bark === 'banded' ? 0.45 : 0.6);
    return { rgba, normal };
}

/** What the picture of the tree a `tree` step grows shows: its bark, and the leaf its cards are cut out by. */
export function treeLook(step: { species?: unknown; barkStyle?: unknown; leafShape?: unknown }): { bark: TreeBark; leafShape: TreeLeaf } {
    const habit = TREE_SPECIES.includes(step.species as TreeSpecies) ? SPECIES[step.species as TreeSpecies] : undefined;
    return { bark: (step.barkStyle as TreeBark | undefined) ?? habit?.barkStyle ?? 'furrowed', leafShape: (step.leafShape as TreeLeaf | undefined) ?? habit?.leafShape ?? 'tuft' };
}
