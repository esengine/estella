// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  hairStyle.ts
 * @brief A dressed hairstyle as locks of strands rooted on the person's scalp, output as groom curves (sdk groomFormat).
 *
 * Each lock sends its part of the scalp's roots `to` a point (pulled tight over the head), along `guides` (a fall or tress),
 * or round a `coil` (a knot). Roots lie on the template's scalp faces, so the hairline follows any head. Metres, body space.
 */
import type { BaseMesh } from './makehumanData';
import { mulberry32 } from '../../../sdk/src/math/hash';

type Vec3 = readonly [number, number, number];
/** Colours as a picture stores them (sRGB), 0..1. */
type Rgb = readonly [number, number, number];

export interface HairEllipsoid {
    center: Vec3;
    radii: Vec3;
}

export interface HairLock {
    name?: string;
    /** The roots inside this body-space box; absent, all of them. */
    within?: { min?: readonly (number | null)[]; max?: readonly (number | null)[] };
    strands: number;
    /** Points along a strand. Default 16. */
    points?: number;
    /** Pulled tight over the head to this point. */
    to?: Vec3;
    /** Lines from the scalp to the lock's end; each strand follows the two starting nearest its root. */
    guides?: readonly (readonly Vec3[])[];
    /** Wound round a ring: the knot other hair is drawn `to`. These strands have no roots. */
    coil?: {
        center: Vec3; /** Ring radius, and the roll's own thickness. */ radius: number; thickness: number;
        /** The ring's axis; it lies across it. Default up, a horizontal ring. */ axis?: Vec3; turns?: number;
    };
    /** Along `guides`: how far strands close onto their line by the end, 0..1. Default 0.5. */
    gather?: number;
    /** How far off the scalp the hair lies, in metres. Default 0.004. */
    lift?: number;
    /** Each strand's tip stray, in metres. Default 0.002. */
    stray?: number;
    /**
     * Strand width at root and tip, in millimetres. Default 0.6 and 0.3: a drawn strand stands for several hairs, since
     * sub-pixel strands render as grain.
     */
    width?: { root?: number; tip?: number };
    color?: { root?: Rgb; tip?: Rgb; jitter?: number };
}

export interface HairStyle {
    locks: readonly HairLock[];
    /** Extra colliders besides the head: shoulders, a back, a collar. */
    collide?: readonly HairEllipsoid[];
    seed?: number;
}

/** Curves as a groom's file holds them: structurally sdk `GroomCurves`, without the import. */
export interface StyledCurves {
    groups: { name: string; strands: StyledSet; guides: StyledSet }[];
}
interface StyledSet { counts: Uint16Array; positions: Float32Array; radii: Float32Array; colors?: Uint8Array; clumpIds?: Uint32Array }

/** A Catmull-Rom curve through the points, sampled by arc-length share. */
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

/** An ellipsoid fitted to the scalp, which pulled-tight hair lies over. */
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

/** The strands of @p style on the shaped body @p positions. @p scalp indexes the base mesh faces hair grows from. */
export function styleHair(base: BaseMesh, positions: Float32Array, scalp: readonly number[], style: HairStyle): StyledCurves {
    if (scalp.length === 0) throw new Error('hair needs a scalp to grow from, and no face was given');
    const random = mulberry32(style.seed ?? 1);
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
                // Rejection-sample a root inside the lock's box.
                let found = false;
                for (let tries = 0; tries < 400 && !found; tries++) { root = rootAt(); found = inBox(root, lock.within); }
                if (!found) throw new Error(`${label}: none of the scalp is inside \`within\``);
            }
            const shade = 1 + (random() - 0.5) * 2 * jitter;
            const wander: Vec3 = [random() - 0.5, random() - 0.5, random() - 0.5];
            // Coil start angles round the ring and round the roll.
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
                    // The chord to the point, pushed back onto the head, becomes the path over the skull.
                    p = [root[0] + (lock.to[0] - root[0]) * t, root[1] + (lock.to[1] - root[1]) * t, root[2] + (lock.to[2] - root[2]) * t];
                    keepOutside(p, head, lift * (0.4 + 2.4 * t * (1 - t) + 0.6 * t));
                } else if (lines) {
                    const [a, b] = [lines[near[0]!]!, lines[near[1]!]!];
                    const [pa, pb] = [a.at(t), b.at(t)];
                    // Guides offset to this root, the offset shrinking along the strand as the lock gathers.
                    const hold = 1 - gather * t;
                    p = [0, 1, 2].map((k) => (pa[k]! + (root[k]! - a.start[k]!) * hold) * weight[0]! + (pb[k]! + (root[k]! - b.start[k]!) * hold) * weight[1]!) as [number, number, number];
                    keepOutside(p, head, lift);
                } else {
                    const coil = lock.coil!;
                    const around = turnAt + t * (coil.turns ?? 1.5) * Math.PI * 2, roll = rollAt + t * 1.2;
                    const r = coil.radius + coil.thickness * Math.cos(roll) * (0.75 + 0.25 * wander[0] * 2);
                    const [n, u, v] = ringFrame(coil.axis);
                    const [cu, cn, cv] = [r * Math.cos(around), coil.thickness * Math.sin(roll) * 0.9, r * Math.sin(around)];
                    p = [0, 1, 2].map((k) => coil.center[k]! + u[k]! * cu + n[k]! * cn + v[k]! * cv) as [number, number, number];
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

/** A ring's unit axis and two unit directions across it; the default axis (up) gives x and z. */
function ringFrame(axis: Vec3 | undefined): [Vec3, Vec3, Vec3] {
    const len = axis ? Math.hypot(axis[0], axis[1], axis[2]) : 0;
    const n: Vec3 = len > 1e-9 ? [axis![0] / len, axis![1] / len, axis![2] / len] : [0, 1, 0];
    const ref: Vec3 = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const c: Vec3 = [n[1] * ref[2] - n[2] * ref[1], n[2] * ref[0] - n[0] * ref[2], n[0] * ref[1] - n[1] * ref[0]];
    const cl = Math.hypot(c[0], c[1], c[2]);
    const u: Vec3 = [c[0] / cl, c[1] / cl, c[2] / cl];
    const v: Vec3 = [u[1] * n[2] - u[2] * n[1], u[2] * n[0] - u[0] * n[2], u[0] * n[1] - u[1] * n[0]];
    return [n, u, v];
}
