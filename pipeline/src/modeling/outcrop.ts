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
import { cross, normalize, type Face, type PolyMesh, type Vec3 } from './polyMesh';
import { ROCK_KINDS, stoneTone, type RockKind, type RockParams } from './rock';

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
    stack: { build: [0.42, 1, 0.42], kind: 'crag', count: 5, most: 8, merge: 0.3, says: 'stones one on another, waisted where the soft bed wore' },
    wall: { build: [1, 0.6, 0.3], kind: 'crag', count: 6, most: 10, merge: 0.3, says: 'a length of cliff in buttresses, ledged along its beds' },
};

/** Cells along the longest side by `detail`. */
const RESOLUTION = [28, 48, 88, 144] as const;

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
            // Tiers from the foot up, narrowest part way and wider again under the cap: a soft bed wears faster than the hard one over it.
            const parts: OrganicPart[] = [], tier = h / count;
            for (let i = 0; i < count; i++) {
                const t = count === 1 ? 0 : i / (count - 1);
                const girth = (1 - 0.3 * Math.sin(Math.PI * Math.min(1, t * 1.25)) + (i === count - 1 ? 0.1 : 0)) * span(i, 1, 0.9, 1.06);
                parts.push(stone([w * girth, tier * 1.9, d * girth * span(i, 2, 0.85, 1)], [span(i, 3, -0.07, 0.07) * w, tier * (i + 0.5), span(i, 4, -0.07, 0.07) * d], [span(i, 5, -6, 6), span(i, 6, 0, 360), span(i, 7, -6, 6)], i % 2 === 1 && kind === 'crag' ? 'boulder' : kind));
            }
            return parts;
        }
        case 'wall': {
            // Buttresses side by side with their backs to the hill, uneven in height and in how far they stand out, with a ledge or two run along them.
            const parts: OrganicPart[] = [], each = w / count;
            for (let i = 0; i < count; i++) {
                const tall = h * span(i, 1, 0.7, 1), deep = d * span(i, 2, 0.6, 1);
                parts.push(stone([each * span(i, 3, 1.7, 2.2), tall, deep], [-w / 2 + each * (i + 0.5), tall / 2, (deep - d) / 2], [0, span(i, 5, -12, 12), span(i, 6, -4, 4)]));
            }
            for (let i = 0; i < Math.max(1, Math.round(count / 3)); i++) {
                const long = w * span(i, 7, 0.2, 0.32);
                parts.push(stone([long, h * 0.2, d * 0.8], [span(i, 8, -0.5, 0.5) * (w - long), h * span(i, 9, 0.2, 0.55), d * 0.1], [0, 0, span(i, 10, -4, 4)], 'slab'));
            }
            return parts;
        }
    }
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
    const parts = layOut(p, form, box);
    const skin = organic({ positions: [], faces: [] }, { parts, resolution: RESOLUTION[detail]!, tag: 'rock' });

    // Sized as asked: stones laid out by rule overrun their box a little, and an outcrop must come out the size it was given.
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const q of skin.positions) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, q[k]!); hi[k] = Math.max(hi[k]!, q[k]!); }
    const spans = [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!];
    const one = longest / Math.max(spans[0]!, spans[1]!, spans[2]!);
    const fit: Vec3 = typeof p.size === 'number' ? [one, one, one] : [box[0] / spans[0]!, box[1] / spans[1]!, box[2] / spans[2]!];
    const height = spans[1]! * fit[1], sink = p.sink ?? 0.05, at = p.at ?? [0, 0, 0], start = mesh.positions.length;
    const positions: Vec3[] = skin.positions.map((q) => [
        (q[0] - (lo[0]! + hi[0]!) / 2) * fit[0] + at[0],
        (q[1] - lo[1]!) * fit[1] - sink * height + at[1],
        (q[2] - (lo[2]! + hi[2]!) / 2) * fit[2] + at[2],
    ]);

    const tag = p.tag ?? 'rock';
    let mossed = 0;
    const faces: Face[] = skin.faces.map((face) => {
        const [pa, pb, pc] = [positions[face.v[0]!]!, positions[face.v[1]!]!, positions[face.v[face.v.length - 1]!]!];
        const n = normalize(cross([pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]]));
        const mid: Vec3 = [(pa[0] - at[0]) / longest, (pa[1] - at[1]) / longest, (pa[2] - at[2]) / longest];
        const { color, grown } = stoneTone(p, n, mid);
        if (grown > 0.5) mossed++;
        return { v: face.v.map((v) => v + start), tag: grown > 0.5 ? 'moss' : tag, color, smooth: true, ...(grown > 0.5 ? { roughness: 1 } : {}) };
    });
    const out: PolyMesh = { positions: [...mesh.positions, ...positions], faces: [...mesh.faces, ...faces] };
    const stones = parts.filter((part) => part.shape === 'rock').length;
    return { ...out, notes: [`rock: a ${p.form} is ${form.says}; ${stones} stone${stones === 1 ? '' : 's'} of ${p.kind ?? form.kind}${parts.length > stones ? `, ${parts.length - stones} hollow carved` : ''}, ${out.faces.length - mesh.faces.length} faces${mossed ? `, ${mossed} of them moss` : ''}`] };
}
