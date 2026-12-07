// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    rock.ts
 * @brief   A rock in one step: a block broken along flat cuts, chipped, bedded in layers, worn and set in the ground.
 *
 * @details A sphere pushed about by noise is a potato. What makes a stone read as one is that it broke: it has flat faces where it
 *          came away along a joint, and edges between them that weather has since taken the corner off. So a rock here is a
 *          distance from its middle in every direction, and that distance is the nearest of the cuts made through it, joined
 *          softly where `wear` has rounded them; over that go the scoops left where flakes came off, the steps of its bedding
 *          and the grain of the stone, each a share of that distance. Every direction has one distance, so the surface never
 *          folds through itself, and a coarser rock is the same rock read in fewer directions: `detail` 3 is the stone a normal
 *          map is baked from, 2 the stone, 1 and 0 the same one from further off, all the same size.
 */
import { gradientNoise, refine } from './displace';
import { hash3 } from './hash';
import { cross, dot, normalize, type Face, type PolyMesh, type Vec3 } from './polyMesh';
import { triangulateFace } from './triangulate';

export const ROCK_KINDS = ['boulder', 'slab', 'pebble', 'shard', 'column', 'crag'] as const;
export type RockKind = typeof ROCK_KINDS[number];

export interface RockParams {
    /** How large: one number is its longest side and the kind gives its build, three are its width, height and depth. */
    size: number | Vec3;
    /** What stone it is, which sets everything below that is not given. Default boulder. */
    kind?: RockKind;
    /** How many flat faces it broke along, 0..64. */
    cuts?: number;
    /** The share of those cuts that follow the stone's three joints, 0..1: 1 breaks it into blocks, 0 every which way. */
    blocky?: number;
    /** How far weather has rounded its edges, 0 (fresh from the quarry) to 1 (a river stone). */
    wear?: number;
    /** How strongly its bedding shows as steps, 0..1, in `layers` beds from foot to top, tilted `tilt` degrees. */
    strata?: number;
    layers?: number;
    tilt?: number;
    /** How deep the scoops are where flakes came off, 0..1, each about `chipSize` of the rock across (default by kind). */
    chips?: number;
    chipSize?: number;
    /** How uneven it is in the large, 0..1: the lumps a block has that its cuts do not explain. */
    lumps?: number;
    /** The grain of the stone, 0..1: what is left on a face between its chips. Only at `detail` 2 and 3. */
    rough?: number;
    /** How much of its underside is cut away level, 0..1, for a stone that sits and does not balance. */
    flat?: number;
    /** The share of its height under y 0, 0..0.9: a stone that has been there a while is part buried. Default by kind. */
    sink?: number;
    /** 3 the stone a `decimate` and a `normalBake` start from, 2 (default) the stone, 1 coarser, 0 for far off. */
    detail?: number;
    seed?: number;
    /** Linear [r, g, b]. `tones` 0..1 is how far its beds and its hollows differ from it. */
    color?: readonly number[];
    tones?: number;
    /** How far moss has taken what faces the sky, 0 (none, the default) to 1, in `mossColor`. Those faces are tagged `moss`. */
    moss?: number;
    mossColor?: readonly number[];
    at?: Vec3;
    tag?: string;
}

interface Habit {
    /** Width, height and depth, the longest 1. */
    build: Vec3;
    cuts: number;
    blocky: number;
    wear: number;
    strata: number;
    layers: number;
    tilt: number;
    chips: number;
    chipSize: number;
    lumps: number;
    rough: number;
    flat: number;
    sink: number;
    /** How far a cut may reach in, as a share of the way to the middle: [shallowest, deepest]. */
    depth: readonly [number, number];
    /** Sides stood round the upright axis in place of cuts at large: a column's. */
    sides?: number;
    says: string;
}

/** What each kind is, in the numbers a caller may give instead. */
export const ROCK_HABITS: Record<RockKind, Habit> = {
    boulder: { build: [1, 0.72, 0.86], cuts: 14, blocky: 0.35, wear: 0.3, strata: 0, layers: 6, tilt: 10, chips: 0.5, chipSize: 0.3, lumps: 0.5, rough: 0.5, flat: 0.35, sink: 0.12, depth: [0.62, 0.95], says: 'a block as broad as it is tall, broken on a dozen faces and half worn' },
    slab: { build: [1, 0.3, 0.74], cuts: 12, blocky: 0.9, wear: 0.25, strata: 0.9, layers: 5, tilt: 4, chips: 0.35, chipSize: 0.22, lumps: 0.25, rough: 0.45, flat: 0.5, sink: 0.1, depth: [0.7, 0.96], says: 'a flat bed of sandstone, square at its ends, its layers showing along its sides' },
    pebble: { build: [1, 0.55, 0.78], cuts: 5, blocky: 0, wear: 1, strata: 0, layers: 4, tilt: 0, chips: 0, chipSize: 0.3, lumps: 0.3, rough: 0.06, flat: 0.1, sink: 0.08, depth: [0.8, 0.98], says: 'a river stone, every edge gone' },
    shard: { build: [1, 0.2, 0.5], cuts: 9, blocky: 0.2, wear: 0.05, strata: 0.45, layers: 7, tilt: 0, chips: 0.6, chipSize: 0.24, lumps: 0.15, rough: 0.35, flat: 0, sink: 0.05, depth: [0.45, 0.9], says: 'a thin sharp flake of slate or flint' },
    column: { build: [0.42, 1, 0.42], cuts: 3, blocky: 1, wear: 0.15, strata: 0.2, layers: 5, tilt: 0, chips: 0.3, chipSize: 0.2, lumps: 0.12, rough: 0.4, flat: 1, sink: 0.04, depth: [0.72, 0.95], sides: 6, says: 'a six-sided column of basalt, broken off across its top' },
    crag: { build: [0.7, 1, 0.62], cuts: 22, blocky: 0.6, wear: 0.12, strata: 0.5, layers: 9, tilt: 14, chips: 0.6, chipSize: 0.2, lumps: 0.6, rough: 0.55, flat: 0.8, sink: 0.06, depth: [0.5, 0.95], says: 'an outcrop standing taller than it is wide, bedded and much broken' },
};

export const describeRock = (kind: RockKind): string => ROCK_HABITS[kind].says;

const GREY: readonly number[] = [0.34, 0.325, 0.3];
const MOSS: readonly number[] = [0.11, 0.17, 0.045];
/** The longest edge by `detail`, the rock's longest side being 2: about 270, 1000, 7000 and 60000 triangles on a boulder. */
const LONGEST = [0.56, 0.28, 0.1, 0.035] as const;
const MAX_ROCK_TRIANGLES = 160000;
/** What the size is measured on, whatever the detail: a rock keeps its size as it coarsens. */
const MEASURED = 3;

/** A ball of triangles, each split of the last holding its points where they were. */
function ball(splits: number): { points: Vec3[]; triangles: [number, number, number][] } {
    const t = (1 + Math.sqrt(5)) / 2;
    const points: Vec3[] = ([[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]] as Vec3[]).map(normalize);
    let triangles: [number, number, number][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    for (let s = 0; s < splits; s++) {
        // A key is made with the count before this pass adds to it, so the same edge reads the same from both its triangles.
        const middle = new Map<number, number>(), count = points.length;
        const mid = (a: number, b: number): number => {
            const key = a < b ? a * count + b : b * count + a;
            let m = middle.get(key);
            if (m === undefined) {
                m = points.length;
                points.push(normalize([points[a]![0] + points[b]![0], points[a]![1] + points[b]![1], points[a]![2] + points[b]![2]]));
                middle.set(key, m);
            }
            return m;
        };
        const next: [number, number, number][] = [];
        for (const [a, b, c] of triangles) {
            const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
            next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
        }
        triangles = next;
    }
    return { points, triangles };
}

/** What is left of a closed convex body, as loops of points, with everything further than @p d along @p n taken off and the cut closed. */
function cutAway(loops: Vec3[][], n: Vec3, d: number): Vec3[][] {
    const kept: Vec3[][] = [], rim: Vec3[] = [];
    for (const loop of loops) {
        const next: Vec3[] = [];
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
            const da = dot(n, a) - d, db = dot(n, b) - d;
            if (da <= 0) next.push(a);
            if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
                const t = da / (da - db), at: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
                next.push(at);
                rim.push(at);
            } else if (da === 0) rim.push(a);
        }
        if (next.length >= 3) kept.push(next);
    }
    if (rim.length < 3) return kept;
    // The cut is closed by one face through the points it made, in order round the way it faces.
    const mid: Vec3 = [0, 0, 0].map((_, k) => rim.reduce((sum, q) => sum + q[k]!, 0) / rim.length) as unknown as Vec3;
    const u = normalize(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), v = cross(n, u);
    const round = rim.map((q) => ({ q, a: Math.atan2(dot([q[0] - mid[0], q[1] - mid[1], q[2] - mid[2]], v), dot([q[0] - mid[0], q[1] - mid[1], q[2] - mid[2]], u)) })).sort((x, y) => x.a - y.a);
    const cap: Vec3[] = [];
    for (const { q } of round) {
        const last = cap[cap.length - 1];
        if (!last || Math.hypot(q[0] - last[0], q[1] - last[1], q[2] - last[2]) > 1e-7) cap.push(q);
    }
    if (cap.length >= 3) kept.push(cap);
    return kept;
}

/** Loops of points as a mesh whose faces share their vertices, which is what lets an edge be split once for both its faces. */
function welded(loops: Vec3[][]): PolyMesh {
    const positions: Vec3[] = [], seen = new Map<string, number>(), faces: Face[] = [];
    const indexOf = (q: Vec3): number => {
        const key = `${Math.round(q[0] * 1e6)},${Math.round(q[1] * 1e6)},${Math.round(q[2] * 1e6)}`;
        let i = seen.get(key);
        if (i === undefined) { i = positions.length; positions.push(q); seen.set(key, i); }
        return i;
    };
    for (const loop of loops) {
        const v: number[] = [];
        for (const q of loop) { const i = indexOf(q); if (v[v.length - 1] !== i && v[0] !== i) v.push(i); }
        if (v.length === 3) faces.push({ v, tag: '' });
        if (v.length <= 3) continue;
        // A face of many sides is cut from its middle: cut from a corner it is slivers, and a sliver takes the light any way it likes.
        const mid = positions.length;
        positions.push([0, 1, 2].map((k) => v.reduce((sum, i) => sum + positions[i]![k]!, 0) / v.length) as unknown as Vec3);
        for (let i = 0; i < v.length; i++) faces.push({ v: [v[i]!, v[(i + 1) % v.length]!, mid], tag: '' });
    }
    return { positions, faces };
}

const share = (name: string, v: number | undefined, most = 1): void => {
    if (v !== undefined && !(v >= 0 && v <= most)) throw new Error(`${name} ${v} must be 0..${most}`);
};

/** A hash in 0..1, by a whole number and the seed. */
const dice = (i: number, k: number, seed: number): number => hash3(i, k, 7, seed) * 0.5 + 0.5;

/** A way at random, even over the ball. */
function anyWay(i: number, seed: number): Vec3 {
    const y = dice(i, 1, seed) * 2 - 1, a = dice(i, 2, seed) * Math.PI * 2, r = Math.sqrt(Math.max(0, 1 - y * y));
    return [r * Math.cos(a), y, r * Math.sin(a)];
}

/** @p way turned up to @p degrees off, by the dice of @p i. */
function nudged(way: Vec3, degrees: number, i: number, seed: number): Vec3 {
    const off = anyWay(i + 500, seed), by = Math.tan((degrees * Math.PI) / 180) * dice(i, 3, seed);
    return normalize([way[0] + off[0] * by, way[1] + off[1] * by, way[2] + off[2] * by]);
}

interface Shape {
    /** Where the surface is along a way out of the middle, with the rock's build and before it is sized: the point, and what it is there. */
    at(way: Vec3, fine: boolean, held?: number): { point: Vec3; hollow: number; bed: number };
    /** The block as its cuts leave it, flat faces round the middle and before any wear: what the mesh is laid over, so its edges are the rock's. */
    block(): PolyMesh;
    cuts: number;
}

function shapeOf(p: RockParams, habit: Habit, build: Vec3): Shape {
    const seed = p.seed ?? 1;
    const wear = p.wear ?? habit.wear, blocky = p.blocky ?? habit.blocky;
    const strata = p.strata ?? habit.strata, layers = p.layers ?? habit.layers, tilt = p.tilt ?? habit.tilt;
    const chips = p.chips ?? habit.chips, chipSize = p.chipSize ?? habit.chipSize;
    const lumps = p.lumps ?? habit.lumps, rough = p.rough ?? habit.rough, flat = p.flat ?? habit.flat;
    const count = Math.round(p.cuts ?? habit.cuts);

    // The stone's joints: three ways at right angles, the first its bedding, leaning `tilt` off upright.
    const bedding = nudged([0, 1, 0], tilt, 900, seed);
    const turn = dice(901, 4, seed) * Math.PI;
    const level = normalize(cross(bedding, [Math.sin(turn), 0, Math.cos(turn)]));
    const joints: Vec3[] = [bedding, level, normalize(cross(bedding, level))];

    // Each cut is a flat face a way out of the middle; the ball the rock is cut from is the one at distance 1.
    const planes: { n: Vec3; d: number }[] = [];
    const [near, far] = habit.depth;
    if (habit.sides) {
        for (let s = 0; s < habit.sides; s++) {
            const a = ((s + dice(s, 5, seed) * 0.25) / habit.sides) * Math.PI * 2;
            planes.push({ n: [Math.cos(a), 0, Math.sin(a)], d: 0.74 + dice(s, 6, seed) * 0.1 });
        }
        planes.push({ n: nudged([0, 1, 0], 16, 77, seed), d: 0.86 });
    }
    for (let i = 0; i < count; i++) {
        const along = dice(i, 8, seed) < blocky;
        const joint = joints[Math.floor(dice(i, 9, seed) * 2.999)]!;
        const side = dice(i, 10, seed) < 0.5 ? -1 : 1;
        let n = along ? nudged([joint[0] * side, joint[1] * side, joint[2] * side], 7, i, seed) : anyWay(i, seed);
        // A column's own cuts are across it, its sides being its joints already.
        if (habit.sides) n = nudged([0, 1, 0], 24, i, seed);
        planes.push({ n, d: near + (far - near) * dice(i, 11, seed) });
    }
    // The cut it sits on: level, and the deeper the flatter it is asked to be.
    if (flat > 0) planes.push({ n: [0, -1, 0], d: 0.97 - flat * 0.5 });

    // How softly two faces meet. A sharp rock joins them over a hundredth of its size and a worn one over a fifth.
    const hard = 6 + 110 * (1 - wear) ** 2;
    // Without cuts round it a column would be a ball: its sides are let run past the ball they were cut from.
    const round = habit.sides ? 0.45 : 1;
    const thick = 2 / Math.max(1, layers);

    const surface = (way: Vec3): number => {
        // In the ball's own space, before the build flattens it: a cut is nearer the further the way leans to it.
        let sum = Math.exp(hard * (round - 1));
        for (const plane of planes) {
            const lean = dot(plane.n, way);
            if (lean > 0) sum += Math.exp(hard * (lean / plane.d - 1));
        }
        return 1 / (1 + Math.log(sum) / hard);
    };

    const scoop = (x: number, y: number, z: number): number => {
        const [qx, qy, qz] = [x / chipSize, y / chipSize, z / chipSize];
        const [ix, iy, iz] = [Math.floor(qx), Math.floor(qy), Math.floor(qz)];
        let least = Infinity;
        for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const [cx, cy, cz] = [ix + dx, iy + dy, iz + dz];
            const [fx, fy, fz] = [qx - cx - 0.5 - hash3(cx, cy, cz, seed + 11) * 0.4, qy - cy - 0.5 - hash3(cx, cy, cz, seed + 12) * 0.4, qz - cz - 0.5 - hash3(cx, cy, cz, seed + 13) * 0.4];
            // A flake leaves a shallow dish, tipped its own way, and where two dishes meet they leave an edge standing.
            const dish = fx * fx + fy * fy + fz * fz + 0.7 * (fx * hash3(cx, cy, cz, seed + 14) + fy * hash3(cx, cy, cz, seed + 15) + fz * hash3(cx, cy, cz, seed + 16)) + 0.25 * hash3(cx, cy, cz, seed + 17);
            if (dish < least) least = dish;
        }
        return least;
    };

    return {
        cuts: planes.length,
        block() {
            // An icosahedron stood round the ball the rock is cut from, then every cut taken off it.
            const start = ball(0), out = 1.3 / round;
            let loops: Vec3[][] = start.triangles.map((t) => t.map((i) => [start.points[i]![0] * out, start.points[i]![1] * out, start.points[i]![2] * out] as Vec3));
            for (const plane of planes) loops = cutAway(loops, plane.n, plane.d);
            return welded(loops);
        },
        at(way, fine, held = 1) {
            const r = surface(way);
            const [x, y, z] = [way[0] * r * build[0], way[1] * r * build[1], way[2] * r * build[2]];
            let out = 0, hollow = 0, bed = 0;
            if (lumps > 0) out += lumps * 0.11 * (gradientNoise(x * 1.4 + 3.3, y * 1.4, z * 1.4, seed + 21) + 0.5 * gradientNoise(x * 2.9, y * 2.9 + 1.7, z * 2.9, seed + 22));
            if (strata > 0) {
                // Beds are told apart along the bedding, their faces wandering a little, and each stands in or out as it weathers.
                const s = (x * bedding[0] + y * bedding[1] + z * bedding[2]) / thick + 0.35 * gradientNoise(x * 1.1, y * 1.1, z * 1.1, seed + 31);
                const i = Math.floor(s), f = s - i;
                const here = hash3(i, 3, 5, seed + 32), above = hash3(i + 1, 3, 5, seed + 32);
                const t = Math.max(0, Math.min(1, (f - 0.82) / 0.18)), step = t * t * (3 - 2 * t);
                bed = here + (above - here) * step;
                out += strata * 0.05 * bed;
            }
            if (chips > 0) {
                // Flakes come off in patches and leave the rest of a face as it broke; and a mesh too coarse to hold a dish is not given one.
                const patch = Math.max(0, Math.min(1, (gradientNoise(x * 1.7 + 6.1, y * 1.7, z * 1.7 + 2.3, seed + 18) + 0.35) / 0.5));
                const dish = scoop(x, y, z) - 0.25;
                out += chips * 0.27 * dish * patch * held;
                hollow = Math.max(0, -dish) * patch * held;
            }
            if (fine && rough > 0) {
                // Grain, and the thin creases weather opens along it: where the noise crosses nothing, the stone has parted a little.
                const grain = gradientNoise(x * 6, y * 6, z * 6, seed + 41) + 0.5 * gradientNoise(x * 13, y * 13, z * 13, seed + 42);
                const crease = Math.max(0, 1 - Math.abs(gradientNoise(x * 3.1 + 1.9, y * 3.1, z * 3.1, seed + 43)) * 3.5);
                out += rough * (0.016 * grain - 0.022 * crease * crease);
                hollow += Math.max(0, -grain) * 0.1 + crease * 0.2;
            }
            const k = 1 + out;
            return { point: [x * k, y * k, z * k], hollow, bed };
        },
    };
}

/** Refuses what a rock cannot be made from, in the words a caller can act on. */
export function checkRock(p: RockParams): void {
    const sized = typeof p.size === 'number' ? [p.size, p.size, p.size] : p.size;
    if (!Array.isArray(sized) || sized.length !== 3 || !sized.every((v) => v > 0)) throw new Error(`size ${JSON.stringify(p.size)} must be above 0: its longest side, or [width, height, depth]`);
    if (p.kind !== undefined && !ROCK_KINDS.includes(p.kind)) throw new Error(`kind ${JSON.stringify(p.kind)} must be one of ${ROCK_KINDS.join(', ')}`);
    if (![0, 1, 2, 3].includes(p.detail ?? 2)) throw new Error('detail is 3 (the stone a normal map is baked from), 2 (the stone), 1 (coarser) or 0 (for far off)');
    if (p.cuts !== undefined && !(Number.isInteger(p.cuts) && p.cuts >= 0 && p.cuts <= 64)) throw new Error(`cuts ${p.cuts} must be a whole number, 0..64`);
    for (const key of ['blocky', 'wear', 'strata', 'chips', 'lumps', 'rough', 'flat', 'tones', 'moss'] as const) share(key, p[key]);
    share('sink', p.sink, 0.9);
    share('tilt', p.tilt, 60);
    if (p.layers !== undefined && !(p.layers >= 1 && p.layers <= 64)) throw new Error(`layers ${p.layers} must be 1..64: the beds from foot to top`);
    if (p.chipSize !== undefined && !(p.chipSize >= 0.05 && p.chipSize <= 1)) throw new Error(`chipSize ${p.chipSize} is a share of the rock's size, 0.05..1`);
    for (const key of ['color', 'mossColor'] as const) {
        const c = p[key];
        if (c !== undefined && (c.length !== 3 || c.some((v) => v < 0 || v > 1))) throw new Error(`${key} ${JSON.stringify(c)} must be linear [r, g, b], each 0..1`);
    }
}

/** A rock's shape with what sizes it: where its surface is before sizing, the box that holds it there, and what each axis is multiplied by. */
function sizedRock(p: RockParams): { kind: RockKind; habit: Habit; longest: number; build: Vec3; shape: Shape; lo: number[]; hi: number[]; spans: number[]; fit: Vec3 } {
    const sized = typeof p.size === 'number' ? [p.size, p.size, p.size] : p.size;
    const kind = p.kind ?? 'boulder', habit = ROCK_HABITS[kind];
    const longest = Math.max(sized[0]!, sized[1]!, sized[2]!);
    const build: Vec3 = typeof p.size === 'number' ? habit.build : [sized[0]! / longest, sized[1]! / longest, sized[2]! / longest];
    const shape = shapeOf(p, habit, build);

    // Its size is read off the same directions at every detail, so the far rock stands where the near one did.
    const measure = ball(MEASURED).points.map((way) => shape.at(way, false).point);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const q of measure) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, q[k]!); hi[k] = Math.max(hi[k]!, q[k]!); }
    const spans = [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!];
    const one = longest / Math.max(spans[0]!, spans[1]!, spans[2]!);
    const fit: Vec3 = typeof p.size === 'number' ? [one, one, one] : [sized[0]! / spans[0]!, sized[1]! / spans[1]!, sized[2]! / spans[2]!];
    return { kind, habit, longest, build, shape, lo, hi, spans, fit };
}

/**
 * A rock as a distance: under 0 inside it, about its own middle, for a step that joins several or carves one (organic.ts). The
 * distance is measured along the way out of the middle and scaled down by how flat the rock is, so it never says a point is
 * further from the stone than it is; a field that did would let a mesher step over a slab.
 */
export function rockField(p: RockParams, cell: number): { field: (x: number, y: number, z: number) => number; reach: number; thinnest: number } {
    checkRock(p);
    const { habit, longest, build, shape, lo, hi, spans, fit } = sizedRock(p);
    const mid = [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2];
    // A cell of the grid in the rock's own measure, where its longest side is 2: what says whether a dish or the grain can be held.
    const grid = (cell / longest) * 2;
    const held = Math.max(0, Math.min(1, ((p.chipSize ?? habit.chipSize) / grid - 2.5) / 4));
    const fine = grid < 0.03;
    const least = Math.min(fit[0], fit[1], fit[2]) * (Math.min(build[0], build[1], build[2]) / Math.max(build[0], build[1], build[2])) ** 0.5;
    const size = [spans[0]! * fit[0], spans[1]! * fit[1], spans[2]! * fit[2]];
    return {
        field: (x, y, z) => {
            const [qx, qy, qz] = [x / fit[0] + mid[0]!, y / fit[1] + mid[1]!, z / fit[2] + mid[2]!];
            const far = Math.hypot(qx, qy, qz);
            if (far < 1e-9) return -least * 0.3;
            const way = normalize([qx / build[0], qy / build[1], qz / build[2]]);
            const s = shape.at(way, fine, held).point;
            return (far - Math.hypot(s[0], s[1], s[2])) * least;
        },
        reach: Math.hypot(size[0]!, size[1]!, size[2]!) / 2,
        thinnest: Math.min(size[0]!, size[1]!, size[2]!) / 2,
    };
}

/**
 * How each vertex of a stone has weathered, read off its shape: `edge` where it stands proud of what is round it (an arris, which
 * rubs pale), `cavity` where it lies below (a crack, the foot of a ledge, where two stones meet, which hold dirt and damp). Each is
 * 0..1. The fine reading is one edge of the mesh wide; the cavity is also read broadly, so a deep recess is dark across its width.
 */
export function stoneWear(positions: readonly Vec3[], loops: readonly (readonly number[])[], from = 0): { edge: Float32Array; cavity: Float32Array } {
    const count = positions.length - from, sum = new Float64Array(count * 3), normal = new Float64Array(count * 3), links = new Float32Array(count), reach = new Float64Array(count);
    for (const loop of loops) {
        const [a, b, c] = [positions[loop[0]!]!, positions[loop[1]!]!, positions[loop[loop.length - 1]!]!];
        const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
        for (let i = 0; i < loop.length; i++) {
            const v = loop[i]! - from, to = positions[loop[(i + 1) % loop.length]!]!, at = positions[loop[i]!]!;
            normal[v * 3] += n[0]; normal[v * 3 + 1] += n[1]; normal[v * 3 + 2] += n[2];
            // Each edge is walked once from either end, by the two faces that share it.
            sum[v * 3] += to[0] - at[0]; sum[v * 3 + 1] += to[1] - at[1]; sum[v * 3 + 2] += to[2] - at[2];
            reach[v] += Math.hypot(to[0] - at[0], to[1] - at[1], to[2] - at[2]);
            links[v]++;
        }
    }
    // How far the middle of a vertex's neighbours lies along the way it faces, against how far off they are: above it is a hollow.
    const bend = new Float32Array(count);
    for (let v = 0; v < count; v++) {
        const l = Math.hypot(normal[v * 3]!, normal[v * 3 + 1]!, normal[v * 3 + 2]!) || 1, n = links[v] || 1;
        bend[v] = (sum[v * 3]! * normal[v * 3]! + sum[v * 3 + 1]! * normal[v * 3 + 1]! + sum[v * 3 + 2]! * normal[v * 3 + 2]!) / l / n / ((reach[v]! / n) || 1);
    }
    // The broad reading: the same number averaged over a vertex's neighbours a few times.
    let broad = bend;
    for (let pass = 0; pass < 4; pass++) {
        const next = new Float32Array(count), n = new Float32Array(count);
        for (const loop of loops) for (let i = 0; i < loop.length; i++) {
            const v = loop[i]! - from, w = loop[(i + 1) % loop.length]! - from;
            next[v] += broad[w]!; n[v]++;
        }
        for (let v = 0; v < count; v++) next[v] = n[v] ? 0.5 * broad[v]! + 0.5 * next[v]! / n[v]! : broad[v]!;
        broad = next;
    }
    const edge = new Float32Array(count), cavity = new Float32Array(count);
    for (let v = 0; v < count; v++) {
        edge[v] = Math.max(0, Math.min(1, -bend[v]! * 3.2 - 0.12));
        cavity[v] = Math.max(0, Math.min(1, Math.max(bend[v]! * 2.6 - 0.1, broad[v]! * 6 - 0.08)));
    }
    return { edge, cavity };
}

/** How a place on a stone is painted: its colour, and how far moss has it (past a half, it is moss). */
export function stoneTone(look: { color?: readonly number[]; tones?: number; moss?: number; mossColor?: readonly number[]; seed?: number }, n: Vec3, mid: Vec3, hollow = 0, bed = 0, edge = 0): { color: [number, number, number, number]; grown: number } {
    const base = look.color ?? GREY, tones = look.tones ?? 0.5, moss = look.moss ?? 0, mossColor = look.mossColor ?? MOSS, seed = look.seed ?? 1;
    // A bed is a little lighter or darker than the next, the stone is mottled, a hollow holds dirt, an arris has rubbed pale, and what
    // faces the ground is in its own shade.
    const mottle = gradientNoise(mid[0] * 4.3, mid[1] * 4.3 + 7.7, mid[2] * 4.3, seed + 52) + 0.5 * gradientNoise(mid[0] * 17, mid[1] * 17, mid[2] * 17 + 3.1, seed + 53);
    const tone = 1 + tones * (0.22 * bed + 0.2 * mottle - 1.5 * Math.min(hollow, 0.3) + 0.8 * edge - 0.12 * Math.max(0, -n[1]));
    let color: [number, number, number] = [Math.min(1, base[0]! * tone), Math.min(1, base[1]! * tone), Math.min(1, base[2]! * tone)];
    let grown = 0;
    if (moss > 0) {
        // Moss keeps to what faces up, further down the sides the more of it there is, in patches and not to a line.
        const patch = gradientNoise(mid[0] * 5 + 9.1, mid[1] * 5, mid[2] * 5, seed + 51) * 0.5;
        grown = Math.max(0, Math.min(1, (n[1] + patch - (1.05 - moss * 0.9)) / 0.18));
        color = [color[0] + (mossColor[0]! - color[0]) * grown, color[1] + (mossColor[1]! - color[1]) * grown, color[2] + (mossColor[2]! - color[2]) * grown];
    }
    return { color: [color[0], color[1], color[2], 1], grown };
}

/** The rock as a mesh of triangles round the origin, sized and set in the ground, appended to @p mesh. */
export function rock(mesh: PolyMesh, p: RockParams): PolyMesh {
    checkRock(p);
    const detail = p.detail ?? 2;
    const { kind, habit, longest, build, shape, lo, hi, spans, fit } = sizedRock(p);
    const height = spans[1]! * fit[1], sink = p.sink ?? habit.sink, at = p.at ?? [0, 0, 0];
    const place = (q: Vec3): Vec3 => [
        (q[0] - (lo[0]! + hi[0]!) / 2) * fit[0] + at[0],
        (q[1] - lo[1]!) * fit[1] - sink * height + at[1],
        (q[2] - (lo[2]! + hi[2]!) / 2) * fit[2] + at[2],
    ];

    // The block is given the rock's build before it is split, so its triangles are of a size on the rock and not on the ball.
    const block = shape.block();
    const built: PolyMesh = { positions: block.positions.map((q) => [q[0] * build[0], q[1] * build[1], q[2] * build[2]]), faces: block.faces };
    const split = refine(built, new Set(built.faces.keys()), LONGEST[detail]!, MAX_ROCK_TRIANGLES).mesh;
    const points = split.positions.map((q) => normalize([q[0] / build[0], q[1] / build[1], q[2] / build[2]]));
    const triangles = split.faces.flatMap((f) => triangulateFace(split, f));
    // A dish wants a few triangles across it: where the mesh has not got them it is left shallower, down to none.
    const held = Math.max(0, Math.min(1, ((p.chipSize ?? habit.chipSize) / LONGEST[detail]! - 1.2) / 2.3));
    const read = points.map((way) => shape.at(way, detail >= 2, held));
    const positions = read.map((r) => place(r.point));

    const tag = p.tag ?? 'rock', start = mesh.positions.length;
    let mossed = 0;
    const wear = stoneWear(positions, triangles);
    const faces: Face[] = triangles.map(([a, b, c]) => {
        const [pa, pb, pc] = [positions[a]!, positions[b]!, positions[c]!];
        const n = normalize(cross([pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]]));
        // A dish the mesh is too coarse to show still holds its dirt, and a cavity of the shape holds it wherever it came from.
        const hollow = Math.max((read[a]!.hollow + read[b]!.hollow + read[c]!.hollow) / 3, 0.3 * (wear.cavity[a]! + wear.cavity[b]! + wear.cavity[c]!) / 3), bed = (read[a]!.bed + read[b]!.bed + read[c]!.bed) / 3;
        const mid: Vec3 = [(pa[0] + pb[0] + pc[0]) / 3 / longest, (pa[1] + pb[1] + pc[1]) / 3 / longest, (pa[2] + pb[2] + pc[2]) / 3 / longest];
        const { color, grown } = stoneTone(p, n, mid, hollow, bed, (wear.edge[a]! + wear.edge[b]! + wear.edge[c]!) / 3);
        if (grown > 0.5) mossed++;
        return { v: [a + start, b + start, c + start], tag: grown > 0.5 ? 'moss' : tag, color, ...(grown > 0.5 ? { roughness: 1 } : {}) };
    });

    return {
        positions: [...mesh.positions, ...positions],
        faces: [...mesh.faces, ...faces],
        notes: [`rock: ${kind} is ${habit.says}; ${shape.cuts} cuts, ${faces.length} triangles${mossed ? `, ${mossed} of them moss` : ''}, ${Math.round(sink * 100)}% of its height under y 0`],
    };
}
