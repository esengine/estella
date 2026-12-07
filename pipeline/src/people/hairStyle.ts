// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  hairStyle.ts — a head of hair dressed lock by lock: strands rooted on the person's own scalp, each lock told where
 *        it goes.
 *
 *        Hair grown from a few numbers falls as hair falls, which is one style. A dressed head is said in parts: this
 *        hair is drawn back to a knot, that falls down the back, these two hang in front of the ears. A lock takes the
 *        roots in its part of the scalp and sends them one of three ways: `to` a point, lying over the head as hair pulled
 *        tight does; along `guides`, as a fall or a tress; or round a `coil`, which is a knot.
 *
 *        Roots are on the template's scalp faces, so the hairline is the same faces on every person and follows the head
 *        it is on. What comes out is curves as a groom holds them (sdk groomFormat), in metres, in the body's own space.
 */
import type { BaseMesh } from './makehumanData';

type Vec3 = readonly [number, number, number];
/** Colours as a picture stores them (sRGB), 0..1. */
type Rgb = readonly [number, number, number];

export interface HairEllipsoid {
    center: Vec3;
    radii: Vec3;
}

export interface HairLock {
    name?: string;
    /** Which of the scalp's roots are this lock's: those inside this box, in the body's space. Absent, all of them. */
    within?: { min?: readonly (number | null)[]; max?: readonly (number | null)[] };
    strands: number;
    /** Points along a strand. Default 16. */
    points?: number;
    /** Drawn tight over the head to this point. */
    to?: Vec3;
    /** Lines the lock follows, each from by the scalp to its end. A strand follows the two that start nearest its root. */
    guides?: readonly (readonly Vec3[])[];
    /** Wound round a ring: the knot hair is drawn `to`. These strands have no roots of their own. */
    coil?: { center: Vec3; /** The ring's radius, and the roll of hair's own. */ radius: number; thickness: number; /** The way through the ring. Default up. */ axis?: Vec3; turns?: number };
    /** Along `guides`: how far the strands close onto their line by the end, 0..1. Default 0.5. */
    gather?: number;
    /** How far off the scalp the hair lies, in metres. Default 0.004. */
    lift?: number;
    /** Each strand's own stray by its tip, in metres. Default 0.002. */
    stray?: number;
    /**
     * A strand's width at its root and tip, in millimetres. Default 0.6 and 0.3: several hairs wide, as a drawn strand stands for
     * several. A hair's own width is under a pixel in a portrait, and strands that thin draw as grains, not as hair.
     */
    width?: { root?: number; tip?: number };
    color?: { root?: Rgb; tip?: Rgb; jitter?: number };
}

export interface HairStyle {
    locks: readonly HairLock[];
    /** What the hair lies outside of besides the head: shoulders, a back, a collar. */
    collide?: readonly HairEllipsoid[];
    seed?: number;
}

/** Curves as a groom's file holds them: structurally sdk `GroomCurves`, without the import. */
export interface StyledCurves {
    groups: { name: string; strands: StyledSet; guides: StyledSet }[];
}
interface StyledSet { counts: Uint16Array; positions: Float32Array; radii: Float32Array; colors?: Uint8Array; clumpIds?: Uint32Array }

/** A repeatable stream of numbers in 0..1. */
function stream(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A line read by the share of its length, rounded through its points. */
function lineOf(points: readonly Vec3[]): (t: number) => [number, number, number] {
    if (points.length < 2) throw new Error('each of a lock\'s `guides` needs two points or more');
    const round = (u: number): [number, number, number] => {
        const place = Math.max(0, Math.min(points.length - 1 - 1e-6, u * (points.length - 1)));
        const i = Math.floor(place), w = place - i;
        const [p0, p1, p2, p3] = [points[Math.max(0, i - 1)]!, points[i]!, points[i + 1]!, points[Math.min(points.length - 1, i + 2)]!];
        const k = (a: number, b: number, c: number, e: number): number => 0.5 * (2 * b + (c - a) * w + (2 * a - 5 * b + 4 * c - e) * w * w + (3 * b - a - 3 * c + e) * w * w * w);
        return [k(p0[0], p1[0], p2[0], p3[0]), k(p0[1], p1[1], p2[1], p3[1]), k(p0[2], p1[2], p2[2], p3[2])];
    };
    const SAMPLES = 40;
    const lengths = [0];
    let last = round(0);
    for (let i = 1; i <= SAMPLES; i++) { const next = round(i / SAMPLES); lengths.push(lengths[i - 1]! + Math.hypot(next[0] - last[0], next[1] - last[1], next[2] - last[2])); last = next; }
    const total = lengths[SAMPLES]!;
    return (t) => {
        const want = Math.max(0, Math.min(1, t)) * total;
        let i = 1;
        while (i < SAMPLES && lengths[i]! < want) i++;
        const span = lengths[i]! - lengths[i - 1]!;
        return round((i - 1 + (span > 0 ? (want - lengths[i - 1]!) / span : 0)) / SAMPLES);
    };
}

/** The head as an egg round the scalp it was given: what hair pulled tight lies over. */
export function headEllipsoid(positions: Float32Array, scalp: readonly number[]): HairEllipsoid {
    let lox = Infinity, hix = -Infinity, hiy = -Infinity, loz = Infinity, hiz = -Infinity;
    for (const v of scalp) {
        lox = Math.min(lox, positions[v * 3]!); hix = Math.max(hix, positions[v * 3]!);
        hiy = Math.max(hiy, positions[v * 3 + 1]!);
        loz = Math.min(loz, positions[v * 3 + 2]!); hiz = Math.max(hiz, positions[v * 3 + 2]!);
    }
    const rz = (hiz - loz) / 2, rx = (hix - lox) / 2;
    // A head is about as tall above its middle as it is deep.
    const ry = rz * 0.98;
    return { center: [(lox + hix) / 2, hiy - ry, (loz + hiz) / 2], radii: [rx, ry, rz] };
}

/** Moves @p p out of @p e to its surface, stood off by @p lift; returns whether it moved. */
function keepOutside(p: [number, number, number], e: HairEllipsoid, lift: number): boolean {
    const x = (p[0] - e.center[0]) / (e.radii[0] + lift), y = (p[1] - e.center[1]) / (e.radii[1] + lift), z = (p[2] - e.center[2]) / (e.radii[2] + lift);
    const d = Math.hypot(x, y, z);
    if (d >= 1 || d < 1e-9) return false;
    p[0] = e.center[0] + (x / d) * (e.radii[0] + lift); p[1] = e.center[1] + (y / d) * (e.radii[1] + lift); p[2] = e.center[2] + (z / d) * (e.radii[2] + lift);
    return true;
}

const MAX_STRANDS = 400_000;

/**
 * The strands of @p style on the body @p positions gives the template. @p scalp is the template's faces hair grows from,
 * as indices into the base mesh's faces.
 */
export function styleHair(base: BaseMesh, positions: Float32Array, scalp: readonly number[], style: HairStyle): StyledCurves {
    if (scalp.length === 0) throw new Error('hair needs a scalp to grow from, and no face was given');
    const random = stream(style.seed ?? 1);
    // The scalp as triangles, to draw roots from evenly by area.
    const corners: number[] = [], areas: number[] = [];
    const used = new Set<number>();
    let total = 0;
    for (const f of scalp) {
        const face = base.faces[f];
        if (!face) throw new Error(`the template has no face ${f}`);
        for (let k = 1; k + 1 < face.v.length; k++) {
            const [a, b, c] = [face.v[0]! * 3, face.v[k]! * 3, face.v[k + 1]! * 3];
            const ux = positions[b]! - positions[a]!, uy = positions[b + 1]! - positions[a + 1]!, uz = positions[b + 2]! - positions[a + 2]!;
            const vx = positions[c]! - positions[a]!, vy = positions[c + 1]! - positions[a + 1]!, vz = positions[c + 2]! - positions[a + 2]!;
            total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
            corners.push(a, b, c); areas.push(total);
        }
        for (const v of face.v) used.add(v);
    }
    const head = headEllipsoid(positions, [...used]);
    const rootAt = (): [number, number, number] => {
        const pick = random() * total;
        let lo = 0, hi = areas.length - 1;
        while (lo < hi) { const m = (lo + hi) >> 1; if (areas[m]! < pick) lo = m + 1; else hi = m; }
        let u = random(), v = random();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        const [a, b, c] = [corners[lo * 3]!, corners[lo * 3 + 1]!, corners[lo * 3 + 2]!];
        return [0, 1, 2].map((k) => positions[a + k]! * (1 - u - v) + positions[b + k]! * u + positions[c + k]! * v) as [number, number, number];
    };
    const inBox = (p: readonly number[], box: HairLock['within']): boolean => {
        if (!box) return true;
        for (let k = 0; k < 3; k++) {
            const lo = box.min?.[k], hi = box.max?.[k];
            if (typeof lo === 'number' && p[k]! < lo) return false;
            if (typeof hi === 'number' && p[k]! > hi) return false;
        }
        return true;
    };
    const asked = style.locks.reduce((n, lock) => n + lock.strands, 0);
    if (asked > MAX_STRANDS) throw new Error(`${asked} strands is more than a head of hair is drawn with (${MAX_STRANDS})`);

    const groups: StyledCurves['groups'] = [];
    style.locks.forEach((lock, index) => {
        const label = lock.name ?? `lock ${index + 1}`;
        const ways = [lock.to, lock.guides, lock.coil].filter((w) => w !== undefined).length;
        if (ways !== 1) throw new Error(`${label}: a lock goes one way, \`to\` a point, along \`guides\` or round a \`coil\``);
        if (!Number.isInteger(lock.strands) || lock.strands < 1) throw new Error(`${label}: strands ${lock.strands} must be a whole number of 1 or more`);
        const points = lock.points ?? 16;
        if (!Number.isInteger(points) || points < 2 || points > 64) throw new Error(`${label}: points ${points} must be a whole number, 2..64`);
        const lift = lock.lift ?? 0.004, stray = lock.stray ?? 0.002, gather = lock.gather ?? 0.5;
        const rootWidth = (lock.width?.root ?? 0.6) / 2000, tipWidth = (lock.width?.tip ?? 0.3) / 2000;
        const rootColor = lock.color?.root ?? [0.3, 0.3, 0.33], tipColor = lock.color?.tip ?? [0.56, 0.56, 0.6], jitter = lock.color?.jitter ?? 0.1;
        const lines = lock.guides?.map((g) => ({ start: g[0]!, at: lineOf(g) }));

        const counts = new Uint16Array(lock.strands).fill(points);
        const out = new Float32Array(lock.strands * points * 3), radii = new Float32Array(lock.strands * points), colors = new Uint8Array(lock.strands * points * 4);
        const clumps = new Uint32Array(lock.strands);
        for (let s = 0; s < lock.strands; s++) {
            let root: [number, number, number] = [0, 0, 0];
            if (!lock.coil) {
                // A root in the lock's own part of the scalp: tried until one falls there.
                let found = false;
                for (let tries = 0; tries < 400 && !found; tries++) { root = rootAt(); found = inBox(root, lock.within); }
                if (!found) throw new Error(`${label}: none of the scalp is inside \`within\``);
            }
            const shade = 1 + (random() - 0.5) * 2 * jitter;
            const wander: Vec3 = [random() - 0.5, random() - 0.5, random() - 0.5];
            // For a coil: where round the ring this strand starts, and where round the roll.
            const [turnAt, rollAt] = [random() * Math.PI * 2, random() * Math.PI * 2];
            let near = [0, 0], weight = [1, 0];
            if (lines) {
                const far = lines.map((l) => Math.hypot(root[0] - l.start[0], root[1] - l.start[1], root[2] - l.start[2]));
                const order = far.map((_, i) => i).sort((a, b) => far[a]! - far[b]!);
                near = [order[0]!, order[Math.min(1, order.length - 1)]!];
                const [d0, d1] = [far[near[0]!]! + 1e-6, far[near[1]!]! + 1e-6];
                weight = near[0] === near[1] ? [1, 0] : [d1 / (d0 + d1), d0 / (d0 + d1)];
                clumps[s] = near[0]!;
            }
            for (let i = 0; i < points; i++) {
                const t = i / (points - 1);
                let p: [number, number, number];
                if (lock.to) {
                    // Straight toward the point, then put back on the head: the chord becomes the way over the skull.
                    p = [root[0] + (lock.to[0] - root[0]) * t, root[1] + (lock.to[1] - root[1]) * t, root[2] + (lock.to[2] - root[2]) * t];
                    keepOutside(p, head, lift * (0.4 + 2.4 * t * (1 - t) + 0.6 * t));
                } else if (lines) {
                    const [a, b] = [lines[near[0]!]!, lines[near[1]!]!];
                    const [pa, pb] = [a.at(t), b.at(t)];
                    // Each line carried from its own start to this root, less so the further along as the lock gathers.
                    const hold = 1 - gather * t;
                    p = [0, 1, 2].map((k) => (pa[k]! + (root[k]! - a.start[k]!) * hold) * weight[0]! + (pb[k]! + (root[k]! - b.start[k]!) * hold) * weight[1]!) as [number, number, number];
                    keepOutside(p, head, lift);
                } else {
                    const coil = lock.coil!;
                    const around = turnAt + t * (coil.turns ?? 1.5) * Math.PI * 2, roll = rollAt + t * 1.2;
                    const r = coil.radius + coil.thickness * Math.cos(roll) * (0.75 + 0.25 * wander[0] * 2);
                    p = [coil.center[0] + r * Math.cos(around), coil.center[1] + coil.thickness * Math.sin(roll) * 0.9, coil.center[2] + r * Math.sin(around)];
                }
                for (let k = 0; k < 3; k++) p[k] = p[k]! + wander[k]! * stray * t * 2;
                for (const body of style.collide ?? []) keepOutside(p, body, 0.004);
                const at = (s * points + i);
                out.set(p, at * 3);
                radii[at] = rootWidth + (tipWidth - rootWidth) * t;
                for (let k = 0; k < 3; k++) colors[at * 4 + k] = Math.round(Math.min(1, Math.max(0, (rootColor[k]! + (tipColor[k]! - rootColor[k]!) * t) * shade)) * 255);
                colors[at * 4 + 3] = 255;
            }
        }
        const empty = { counts: new Uint16Array(0), positions: new Float32Array(0), radii: new Float32Array(0) };
        groups.push({ name: label, strands: { counts, positions: out, radii, colors, clumpIds: clumps }, guides: empty });
    });
    return { groups };
}
