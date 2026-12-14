// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    outcrop.ts
 * @brief   Rock that one stone cannot be: a pile, an arch, an overhang, a stack, a wall of cliff, each in one step.
 *
 * @details A `rock` is one distance out of its middle in every direction, which is what keeps it from folding through itself and
 *          also what keeps it from having a hole or a roof. So these are built of several: each a stone with its own cuts and
 *          bedding (rock.ts), stood where the form wants it, joined to the others as one skin and carved where the form is hollow
 *          (organic.ts). The stones of one outcrop share their bedding, as rock that was one bed does, and the same numbers make
 *          the same outcrop at every `detail`, coarser.
 */
import { hash3 } from './hash';
import { organic, type OrganicPart } from './organic';
import { compact, cross, normalize, type Face, type PolyMesh, type Vec3 } from './polyMesh';
import { gradientNoise } from './displace';
import { ROCK_KINDS, stoneTone, stoneWear, type RockKind, type RockParams } from './rock';

export const OUTCROP_FORMS = ['pile', 'arch', 'overhang', 'stack', 'wall'] as const;
export type OutcropForm = typeof OUTCROP_FORMS[number];

export interface OutcropParams {
    /** pile: boulders heaped. arch: a wall of rock with a way through it. overhang: a cap that reaches out past its foot. stack: stones one on another, a sea stack or a hoodoo. wall: a length of cliff. */
    form: OutcropForm;
    /** Its longest side, the form giving its build, or its width, height and depth. */
    size: number | Vec3;
    /** What stone it is made of. Default by form. */
    kind?: RockKind;
    /** pile: how many stones, 2..16. stack: how many tiers, 2..8. wall: how many buttresses, 2..10. */
    count?: number;
    /** arch and overhang: how much of the width the opening takes, 0.2..0.8. */
    opening?: number;
    /** How softly its stones run into each other, 0 (each its own, meeting at a crease) to 1 (one mass). Default by form. */
    merge?: number;
    /** A stone's own numbers, for every stone in it: `wear`, `chips`, `strata`, `layers`, `tilt`, `lumps`, `rough`, `blocky`, `cuts`. */
    wear?: number;
    chips?: number;
    strata?: number;
    layers?: number;
    tilt?: number;
    lumps?: number;
    rough?: number;
    blocky?: number;
    cuts?: number;
    /** The share of its height under y 0. Default 0.05. */
    sink?: number;
    /** 3 the dense one a `decimate` and a `normalBake` start from, 2 (default) the outcrop, 1 coarser, 0 for far off. */
    detail?: number;
    seed?: number;
    color?: readonly number[];
    tones?: number;
    moss?: number;
    mossColor?: readonly number[];
    at?: Vec3;
    tag?: string;
}

interface Form {
    build: Vec3;
    kind: RockKind;
    count: number;
    most: number;
    merge: number;
    says: string;
}

export const OUTCROP_HABITS: Record<OutcropForm, Form> = {
    pile: { build: [1, 0.45, 0.85], kind: 'boulder', count: 7, most: 16, merge: 0.04, says: 'boulders heaped on each other, each still its own stone' },
    arch: { build: [1, 0.72, 0.4], kind: 'crag', count: 1, most: 1, merge: 0.5, says: 'a wall of rock the weather has gone through' },
    overhang: { build: [1, 0.8, 0.7], kind: 'crag', count: 1, most: 1, merge: 0.5, says: 'a cap of rock reaching out past the foot it stands on' },
    stack: { build: [0.42, 1, 0.42], kind: 'crag', count: 5, most: 8, merge: 0.3, says: 'soft beds worn to a pillar under a wider cap of hard rock' },
    wall: { build: [1, 0.62, 0.3], kind: 'crag', count: 6, most: 10, merge: 0.3, says: 'a face of cliff with its back to the hill: buttresses parted by joints, ledged along its beds, flat on top, with what fell from it at its foot' },
};

/** Cells along the longest side by `detail`. */
const RESOLUTION = [28, 48, 88, 144] as const;

const WALL = { wear: 0.2, strata: 0.6, layers: 9, tilt: 5, lumps: 0.5, rough: 0.5, chips: 0.5 };

/** How far out of the hill a wall's face stands at a place along it and up it, which bed that place is in, and how high the wall is there. */
function cliffShape(p: OutcropParams, [w, h, d]: Vec3): { face: (x: number, y: number) => number; top: (x: number, z: number) => number; bed: (x: number, y: number) => number } {
    const seed = p.seed ?? 1, count = Math.round(p.count ?? OUTCROP_HABITS.wall.count);
    const dice = (i: number, k: number): number => hash3(i, k, 23, seed) * 0.5 + 0.5;
    const span = (i: number, k: number, lo: number, hi: number): number => lo + (hi - lo) * dice(i, k);
    const strata = p.strata ?? WALL.strata, layers = p.layers ?? WALL.layers, lumps = p.lumps ?? WALL.lumps, rough = p.rough ?? WALL.rough, chips = p.chips ?? WALL.chips;
    const tilt = Math.tan(((p.tilt ?? WALL.tilt) * Math.PI) / 180), thick = h / layers;
    // The joints that stand it in buttresses: where each begins along the wall, and all of them leaning one way a little.
    const edges = [-w / 2];
    for (let i = 1; i < count; i++) edges.push(-w / 2 + (w * (i + span(i, 1, -0.28, 0.28))) / count);
    edges.push(w / 2);
    const lean = Math.tan((span(0, 2, -7, 7) * Math.PI) / 180);
    // A buttress stands out its own distance, faces a little to one side, and ends at its own height: lower toward the wall's ends.
    const out: number[] = [], turn: number[] = [], tall: number[] = [], slip: number[] = [];
    for (let i = 0; i < count; i++) {
        // Along a joint the rock has slipped: the beds of one buttress do not quite meet those of the next.
        slip.push(span(i, 6, -0.45, 0.45));
        out.push(d * span(i, 3, 0.04, 0.34));
        turn.push(Math.tan((span(i, 4, -14, 14) * Math.PI) / 180));
        const end = count >= 4 && (i === 0 || i === count - 1) ? 0.72 : 1;
        tall.push(h * span(i, 5, 0.84, 1) * end);
    }
    const which = (xs: number): number => {
        let i = 0;
        while (i < count - 1 && xs > edges[i + 1]!) i++;
        return i;
    };
    const groove = (w / count) * 0.1;
    // A joint is not ruled: it wanders as it climbs, and the buttresses with it.
    const along = (x: number, y: number): number => x - (y - h / 2) * lean + (w / count) * 0.16 * gradientNoise(x / (h * 0.9), y / (h * 0.3), 7.1, seed + 24);
    const bedOf = (x: number, y: number): number => {
        // Beds of uneven thickness, their faces wandering along the wall.
        const up = (y + x * tilt) / thick + slip[which(along(x, y))]!;
        const s = up + 0.5 * gradientNoise(x / (h * 0.6), y / (h * 0.6), 3.7, seed + 31) + 0.6 * gradientNoise(up * 0.41, 0.5, 9.9, seed + 33);
        const j = Math.floor(s), f = s - j;
        const t = Math.max(0, Math.min(1, (f - 0.84) / 0.16)), step = t * t * (3 - 2 * t);
        const here = hash3(j, 3, 5, seed + 32), above = hash3(j + 1, 3, 5, seed + 32);
        return here + (above - here) * step;
    };
    return {
        bed: bedOf,
        face(x, y) {
            const xs = along(x, y), i = which(xs);
            let z = -d * 0.08 + out[i]! + turn[i]! * (xs - (edges[i]! + edges[i + 1]!) / 2);
            // A joint is a cleft between two buttresses, deepest where they part.
            const toEdge = Math.min(i > 0 ? xs - edges[i]! : Infinity, i < count - 1 ? edges[i + 1]! - xs : Infinity);
            if (toEdge < groove) {
                // Open in places and closed in others, as a crack is.
                const open = 0.06 + 0.94 * Math.max(0, Math.min(1, 0.45 + 1.6 * gradientNoise(i * 3.3 + (xs > (edges[i]! + edges[i + 1]!) / 2 ? 3.3 : 0), y / (h * 0.28), 4.4, seed + 25)));
                z -= d * 0.17 * open * (1 - toEdge / groove) ** 2;
            }
            // It leans back as it rises and spreads at its foot, where what fell from it has lain longest.
            z -= d * 0.16 * (y / h);
            z += d * 0.07 * Math.max(0, 1 - y / (h * 0.1)) ** 2;
            // A hard bed stands out over the soft one under it: ledges, and under each a little roof.
            z += strata * d * 0.1 * bedOf(x, y);
            // The face is not a plane: it bellies out and falls back in bays wider than a buttress.
            z += lumps * d * (0.16 * gradientNoise(x / (h * 0.7), y / (h * 0.9), 1.3, seed + 21) + 0.06 * gradientNoise(x / (h * 0.25), y / (h * 0.25), 2.9, seed + 27));
            const flake = Math.abs(gradientNoise(x / (h * 0.09), y / (h * 0.13), 5.1, seed + 22));
            z += chips * d * 0.05 * (flake - 0.35);
            z += rough * d * 0.014 * gradientNoise(x / (h * 0.03), y / (h * 0.03), 8.9, seed + 41);
            // At its ends it turns back into the hill, so a length of it stands alone without a sawn end.
            const e = w * 0.16, t = Math.max(0, (Math.abs(x) - (w / 2 - e)) / e);
            return z - (z + d * 0.56) * t * t;
        },
        top(x, z) {
            // Each buttress ends at its own height, the step between two worn to a slope a quarter of a buttress wide.
            const i = which(x), wide = edges[i + 1]! - edges[i]!, soft = wide * 0.25;
            let top = tall[i]!;
            if (i > 0 && x - edges[i]! < soft) top += (tall[i - 1]! - top) * 0.5 * (1 - (x - edges[i]!) / soft);
            if (i < count - 1 && edges[i + 1]! - x < soft) top += (tall[i + 1]! - top) * 0.5 * (1 - (edges[i + 1]! - x) / soft);
            return top + h * 0.05 * gradientNoise(x / (h * 0.5), z / (h * 0.5), 2.2, seed + 23) + h * 0.015 * gradientNoise(x / (h * 0.12), z / (h * 0.12), 6.2, seed + 26);
        },
    };
}

/** A wall of cliff as a volume: its face, its top, the ground it goes into and the hill it has its back to. */
function cliffFace(p: OutcropParams, [w, h, d]: Vec3): NonNullable<OrganicPart['custom']> & { bed: (x: number, y: number) => number } {
    const shape = cliffShape(p, [w, h, d]);
    // How softly the face turns into the top: a lip weather has rounded, or one that broke off last winter.
    const k = h * 0.05 * (p.wear ?? WALL.wear) + 1e-6;
    return {
        bed: shape.bed,
        field: (x, y, z) => {
            const a = z - shape.face(x, y), b = y - shape.top(x, z);
            const t = Math.max(0, Math.min(1, 0.5 + (0.5 * (a - b)) / k));
            const front = b + (a - b) * t + k * t * (1 - t);
            // Halved: along a ledge the face steps out faster than it rises, and a distance measured straight out says too much there.
            return Math.max(front, -z - d / 2, Math.abs(x) - w / 2, -y - h * 0.1) * 0.5;
        },
        min: [-w / 2, -h * 0.1, -d / 2],
        max: [w / 2, h * 1.06, d * 0.62],
        thinnest: Math.min(w, h, d) / 2,
    };
}

/** The stones and hollows of a form, in a box [-w/2..w/2] x [0..h] x [-d/2..d/2]. */
function layOut(p: OutcropParams, form: Form, [w, h, d]: Vec3): OrganicPart[] {
    const seed = p.seed ?? 1, kind = p.kind ?? form.kind;
    const dice = (i: number, k: number): number => hash3(i, k, 11, seed) * 0.5 + 0.5;
    const span = (i: number, k: number, lo: number, hi: number): number => lo + (hi - lo) * dice(i, k);
    const count = Math.round(p.count ?? form.count);
    // One bed ran through all of it: its stones lean the same way, and each is still cut its own.
    const own: Partial<RockParams> = { sink: 0, flat: 0 };
    for (const key of ['wear', 'chips', 'strata', 'layers', 'tilt', 'lumps', 'rough', 'blocky', 'cuts'] as const) if (p[key] !== undefined) own[key] = p[key];
    const blend = Math.max(w, h, d) * 0.16 * (p.merge ?? form.merge);
    let n = 0;
    const stone = (size: Vec3, at: Vec3, rotate: Vec3 = [0, 0, 0], as: RockKind = kind): OrganicPart => ({ shape: 'rock', size, at, rotate, kind: as, seed: seed * 31 + ++n, stone: own, blend });
    const hollow = (radii: Vec3, at: Vec3, rotate: Vec3 = [0, 0, 0]): OrganicPart => ({ shape: 'ellipsoid', radii, at, rotate, subtract: true, blend: blend * 0.8, noise: { amplitude: Math.min(radii[0], radii[1]) * 0.18, scale: Math.max(radii[0], radii[1]) * 0.7, octaves: 3, seed: seed + 5 } });
    const opening = p.opening ?? 0.5;
    switch (p.form) {
        case 'pile': {
            // The largest first and in the middle, the rest round it and a few on top, each leaning as it came to rest.
            const first = Math.min(w * 0.5, h * 1.1, d * 0.6), parts: OrganicPart[] = [];
            for (let i = 0; i < count; i++) {
                const up = i > 0 && i % 4 === 0;
                const s = first * (i === 0 ? 1 : (up ? span(i, 1, 0.4, 0.55) : span(i, 1, 0.5, 0.8)) * (1 - 0.2 * (i / count)));
                const size: Vec3 = [s, s * span(i, 2, 0.6, 0.85), s * span(i, 3, 0.7, 1)];
                const a = i * 2.39996 + dice(i, 4), out = i === 0 ? 0 : up ? span(i, 5, 0.3, 0.45) : span(i, 5, 0.75, 1);
                const at: Vec3 = [Math.cos(a) * out * (w / 2 - s * 0.45), up ? first * 0.5 + size[1] * 0.2 : size[1] * 0.42, Math.sin(a) * out * (d / 2 - s * 0.4)];
                parts.push(stone(size, at, [span(i, 6, -22, 22), span(i, 7, 0, 360), span(i, 8, -22, 22)]));
            }
            return parts;
        }
        case 'arch': {
            const through = w * opening * 0.5, off = span(1, 1, -0.08, 0.08) * w;
            return [
                stone([w, h, d], [0, h / 2, 0]),
                stone([w * 0.42, h * 0.5, d * 1.25], [-w * 0.33, h * 0.25, 0], [0, span(2, 1, -20, 20), 0], 'boulder'),
                stone([w * 0.36, h * 0.42, d * 1.2], [w * 0.36, h * 0.2, 0], [0, span(3, 1, -20, 20), 0], 'boulder'),
                hollow([through, h * span(4, 1, 0.5, 0.62), d * 1.5], [off, 0, 0], [0, 0, span(5, 1, -8, 8)]),
            ];
        }
        case 'overhang': {
            const reach = w * opening;
            return [
                stone([w - reach * 0.75, h * 0.8, d * 0.9], [-reach * 0.375, h * 0.4, 0]),
                stone([w, h * 0.34, d], [0, h * 0.83, 0], [0, 0, span(1, 1, -7, 3)], kind === 'crag' ? 'slab' : kind),
                hollow([reach * 0.62, h * 0.4, d * 0.85], [w / 2 - reach * 0.4, h * 0.26, 0], [0, 0, span(2, 1, -10, 10)]),
            ];
        }
        case 'stack': {
            // A pillar of soft beds under a cap of hard rock. The cap is the widest of it and flat; the bed under it, which wore while the cap
            // kept the rain off what is below, is the narrowest; the foot spreads where what came down lies against it. Tiers all one width
            // with the cap the same again read as boxes stacked, and from afar the cap alone, a box hanging over the trees.
            const parts: OrganicPart[] = [], tiers = Math.max(1, count - 1);
            const capH = h * 0.18, tier = (h - capH * 0.7) / tiers;
            // Few tiers are each tall, and a narrow one is a long neck: they are worn back less.
            const waist = 0.4 * Math.min(1, (tiers - 1) / 3);
            for (let i = 0; i < tiers; i++) {
                const t = (i + 0.5) / tiers;
                // Hard and soft beds by turns: the soft ones are worn back, so the pillar is notched rather than turned.
                const girth = (0.86 - waist * Math.pow(t, 1.4) + (i === 0 ? 0.06 : 0)) * (i % 2 === 1 ? 0.88 : 1.04) * span(i, 1, 0.94, 1.04);
                parts.push(stone([w * girth, tier * 1.6, d * girth * span(i, 2, 0.85, 1)], [span(i, 3, -0.05, 0.05) * w, tier * (i + 0.5), span(i, 4, -0.05, 0.05) * d], [span(i, 5, -5, 5), span(i, 6, 0, 360), span(i, 7, -5, 5)], i % 2 === 1 && kind === 'crag' && tier * 1.6 < w * 1.2 ? 'boulder' : kind));
            }
            // The cap is a slab broken off unevenly, longer one way than the other and set down tilted, not a disc turned on the pillar.
            parts.push(stone([w * span(tiers, 1, 0.9, 1), capH, d * span(tiers, 2, 0.68, 0.86)], [span(tiers, 3, -0.06, 0.06) * w, h - capH * 0.5, span(tiers, 4, -0.06, 0.06) * d], [span(tiers, 5, -10, 10), span(tiers, 6, 0, 360), span(tiers, 7, -10, 10)], 'shard'));
            return parts;
        }
        case 'wall': {
            const face = cliffFace(p, [w, h, d]);
            // What has come off it lies at its foot, the larger pieces further out.
            const parts: OrganicPart[] = [{ shape: 'field', custom: face, blend: 0 }];
            for (let i = 0; i < 2 + Math.round(count / 2); i++) {
                const s = h * span(i, 1, 0.09, 0.2);
                parts.push({ ...stone([s * span(i, 2, 1, 1.5), s, s * span(i, 3, 0.8, 1.2)], [span(i, 4, -0.46, 0.46) * w, s * 0.3, d * span(i, 5, 0.12, 0.34)], [span(i, 6, -25, 25), span(i, 7, 0, 360), span(i, 8, -25, 25)], 'boulder'), blend: blend * 0.15 });
            }
            return parts;
        }
    }
}

/**
 * The faces of @p loops that lie in the plane where @p axis is @p at, made one face: a wall's back and its underside are flat, are
 * never seen, and found on a grid are a third of its triangles. Left as they were where that flat is not one piece with one outline.
 */
function asOneFace(positions: readonly Vec3[], loops: number[][], axis: number, at: number, within: number): number[][] {
    const flat = (v: number): boolean => Math.abs(positions[v]![axis]! - at) < within;
    const kept: number[][] = [], open = new Set<number>(), many = positions.length;
    let lying = 0;
    for (const loop of loops) {
        if (!loop.every(flat)) { kept.push(loop); continue; }
        lying++;
        // An edge two of these faces share is walked both ways and cancels; what is left is the outline, walked the way the faces face.
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
            if (!open.delete(b * many + a)) open.add(a * many + b);
        }
    }
    if (lying < 8 || open.size < 3) return loops;
    // Each corner of an outline is left once; where two outlines touch at a corner there is no saying which way to go on.
    const next = new Map<number, number>();
    for (const edge of open) {
        const a = Math.floor(edge / many);
        if (next.has(a)) return loops;
        next.set(a, edge - a * many);
    }
    // Each outline walked round. A flat in several pieces is several faces. One with a hole in it is left as it was found, as one
    // face cannot say a hole: a hole's outline runs the other way round from the piece it is in.
    const [u, w] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1], outlines: { loop: number[]; area: number }[] = [];
    while (next.size > 0) {
        const first = next.keys().next().value as number, loop: number[] = [];
        for (let v: number | undefined = first; v !== undefined && next.has(v);) {
            loop.push(v);
            const to: number = next.get(v)!;
            next.delete(v);
            v = to === first ? undefined : to;
        }
        if (loop.length < 3 || !open.has(loop[loop.length - 1]! * many + first)) return loops;
        let area = 0;
        for (let i = 0; i < loop.length; i++) {
            const p = positions[loop[i]!]!, q = positions[loop[(i + 1) % loop.length]!]!;
            area += p[u]! * q[w]! - q[u]! * p[w]!;
        }
        outlines.push({ loop, area });
    }
    const largest = outlines.reduce((most, o) => (Math.abs(o.area) > Math.abs(most.area) ? o : most));
    if (outlines.some((o) => o.area * largest.area < 0)) return loops;
    return [...kept, ...outlines.map((o) => o.loop)];
}

/** The outcrop as one skin, sized and set in the ground, appended to @p mesh. */
export function outcrop(mesh: PolyMesh, p: OutcropParams): PolyMesh {
    if (!OUTCROP_FORMS.includes(p.form)) throw new Error(`form ${JSON.stringify(p.form)} must be one of ${OUTCROP_FORMS.join(', ')}`);
    const form = OUTCROP_HABITS[p.form];
    const sized = typeof p.size === 'number' ? [p.size, p.size, p.size] : p.size;
    if (!Array.isArray(sized) || sized.length !== 3 || !sized.every((v) => v > 0)) throw new Error(`size ${JSON.stringify(p.size)} must be above 0: its longest side, or [width, height, depth]`);
    if (p.kind !== undefined && !ROCK_KINDS.includes(p.kind)) throw new Error(`kind ${JSON.stringify(p.kind)} must be one of ${ROCK_KINDS.join(', ')}`);
    const detail = p.detail ?? 2;
    if (![0, 1, 2, 3].includes(detail)) throw new Error('detail is 3 (the dense one a normal map is baked from), 2 (the outcrop), 1 (coarser) or 0 (for far off)');
    if (p.count !== undefined) {
        if (form.most === 1) throw new Error(`count goes with a pile, a stack or a wall: ${p.form === 'arch' ? 'an arch' : 'an overhang'} is one piece of rock`);
        if (!(Number.isInteger(p.count) && p.count >= 2 && p.count <= form.most)) throw new Error(`count ${p.count} must be a whole number, 2..${form.most} for a ${p.form}`);
    }
    if (p.opening !== undefined) {
        if (p.form !== 'arch' && p.form !== 'overhang') throw new Error('opening goes with an arch or an overhang');
        if (!(p.opening >= 0.2 && p.opening <= 0.8)) throw new Error(`opening ${p.opening} is a share of the width, 0.2..0.8`);
    }
    for (const key of ['merge', 'tones', 'moss'] as const) if (p[key] !== undefined && !(p[key]! >= 0 && p[key]! <= 1)) throw new Error(`${key} ${p[key]} must be 0..1`);
    if (p.sink !== undefined && !(p.sink >= 0 && p.sink <= 0.9)) throw new Error(`sink ${p.sink} must be 0..0.9`);

    const longest = Math.max(sized[0]!, sized[1]!, sized[2]!);
    const box: Vec3 = typeof p.size === 'number' ? [form.build[0] * longest, form.build[1] * longest, form.build[2] * longest] : [sized[0]!, sized[1]!, sized[2]!];
    // A stone the grid cannot hold is left out and not refused: far off, the small ones of a pile and what lies at a wall's foot are not seen.
    const coarse = (Math.max(box[0], box[1], box[2]) * 1.25) / RESOLUTION[detail]!;
    const parts = layOut(p, form, box).filter((part, i) => i === 0 || part.shape !== 'rock' || Math.min(part.size![0], part.size![1], part.size![2]) > coarse * 2);
    const skin = organic({ positions: [], faces: [] }, { parts, resolution: RESOLUTION[detail]!, tag: 'rock', sharp: true });

    // Sized as asked: stones laid out by rule overrun their box a little, and an outcrop must come out the size it was given.
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const q of skin.positions) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, q[k]!); hi[k] = Math.max(hi[k]!, q[k]!); }
    const spans = [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!];
    const one = longest / Math.max(spans[0]!, spans[1]!, spans[2]!);
    const fit: Vec3 = typeof p.size === 'number' ? [one, one, one] : [box[0] / spans[0]!, box[1] / spans[1]!, box[2] / spans[2]!];
    const height = spans[1]! * fit[1], sink = p.sink ?? 0.05, at = p.at ?? [0, 0, 0];
    const positions: Vec3[] = skin.positions.map((q) => [
        (q[0] - (lo[0]! + hi[0]!) / 2) * fit[0] + at[0],
        (q[1] - lo[1]!) * fit[1] - sink * height + at[1],
        (q[2] - (lo[2]! + hi[2]!) / 2) * fit[2] + at[2],
    ]);

    const tag = p.tag ?? 'rock';
    let mossed = 0;
    const beds = p.form === 'wall' ? cliffShape(p, box).bed : null;
    let loops = skin.faces.map((face) => face.v);
    if (p.form === 'wall') {
        const floor = Math.min(...positions.map((q) => q[1])), back = Math.min(...positions.map((q) => q[2]));
        loops = asOneFace(positions, asOneFace(positions, loops, 2, back, box[2] * 0.004), 1, floor, box[1] * 0.004);
    }
    // Where stone meets stone and under what overhangs is in shade and holds dirt, which is what tells the stones of a pile apart.
    const wear = stoneWear(positions, skin.faces.map((face) => face.v));
    const start = mesh.positions.length;
    const over = (of: Float32Array, v: readonly number[]): number => v.reduce((sum, i) => sum + of[i]!, 0) / v.length;
    const faces: Face[] = loops.map((v) => {
        const face = { v };
        const pa = positions[face.v[0]!]!;
        const raw = skin.positions[face.v[0]!]!;
        // The way it faces, from all its corners: a flat of many sides begins with three in a line.
        let n: Vec3 = [0, 0, 0];
        for (let i = 1; i + 1 < v.length; i++) {
            const [q, r] = [positions[v[i]!]!, positions[v[i + 1]!]!], c = cross([q[0] - pa[0], q[1] - pa[1], q[2] - pa[2]], [r[0] - pa[0], r[1] - pa[1], r[2] - pa[2]]);
            n = [n[0] + c[0], n[1] + c[1], n[2] + c[2]];
        }
        n = normalize(n);
        const mid: Vec3 = [(pa[0] - at[0]) / longest, (pa[1] - at[1]) / longest, (pa[2] - at[2]) / longest];
        const { color, grown } = stoneTone(p, n, mid, 0.3 * over(wear.cavity, face.v), beds ? beds(raw[0], raw[1]) : 0, over(wear.edge, face.v));
        if (grown > 0.5) mossed++;
        return { v: face.v.map((v) => v + start), tag: grown > 0.5 ? 'moss' : tag, color, ...(grown > 0.5 ? { roughness: 1 } : {}) };
    });
    // What lay inside a flat made one face is no longer a corner of anything.
    const out = compact({ positions: [...mesh.positions, ...positions], faces: [...mesh.faces, ...faces] });
    const stones = parts.filter((part) => part.shape === 'rock').length;
    const made = p.form === 'wall' ? `${Math.round(p.count ?? form.count)} buttresses and ${stones} fallen blocks` : `${stones} stone${stones === 1 ? '' : 's'} of ${p.kind ?? form.kind}${parts.length > stones ? `, ${parts.length - stones} hollow carved` : ''}`;
    return { ...out, notes: [`rock: a ${p.form} is ${form.says}; ${made}, ${out.faces.length - mesh.faces.length} faces${mossed ? `, ${mossed} of them moss` : ''}`] };
}
