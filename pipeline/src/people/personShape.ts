// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  personShape.ts
 * @brief A person as a few numbers on the shared MakeHuman template, and the mesh, bones and weights they give.
 *
 * Every person shares the template's vertices and bones, so fitted faces, body changes and clips all interoperate. Macro
 * targets (sex, age, build, origin) mix as MakeHuman mixes them; the rest are named sliders.
 */
import type { BaseMesh, MakeHumanData, Modifier, RigBone } from './makehumanData';
import { clamp01 } from '../../../sdk/src/math/scalar';

export interface PersonShape {
    /** 0 a woman, 1 a man. Default 0.5. */
    gender?: number;
    /** Years, 1..90. Default 25. */
    age?: number;
    /** 0..1 each, 0.5 the average. */
    muscle?: number;
    weight?: number;
    height?: number;
    proportions?: number;
    cup?: number;
    firmness?: number;
    /** Normalized to sum to one. Default equal parts. */
    origin?: { african?: number; asian?: number; caucasian?: number };
    /** Sliders by name, -1..1: `nose/nose-hump-decr-incr`, `eyes/l-eye-scale-decr-incr`. A name with no side sets both. */
    details?: Readonly<Record<string, number>>;
    /**
     * Brush strokes in order, for what no slider covers. Places are metres on the slider-shaped body standing on y 0. They
     * move template vertices and add none, so texture and bones still fit.
     */
    strokes?: readonly PersonStroke[];
    /** Per-vertex offsets in metres (xyz each), e.g. from faceRefine.ts; applied after the sliders and before strokes. */
    offsets?: { indices: readonly number[]; deltas: readonly number[] };
}

export interface PersonStroke {
    /** `move` shifts the surface by `by`; `inflate` swells (or hollows) it along its normal by `amount`; `smooth` evens it. */
    brush: 'move' | 'inflate' | 'smooth';
    at: readonly [number, number, number];
    radius: number;
    by?: readonly [number, number, number];
    amount?: number;
    /** `smooth` passes. Default 3. */
    passes?: number;
    /** Also apply mirrored across x. Default true, except for strokes on the midline. */
    mirror?: boolean;
}


/** MakeHuman's age slider for an age in years: age 1 → 0, 25 → 0.5, 90 → 1. */
export function ageSlider(years: number): number {
    if (!(years >= 1 && years <= 90)) throw new Error(`age ${years} must be 1..90 years`);
    return years <= 25 ? (years - 1) / 48 : 0.5 + (years - 25) / 130;
}

/** Splits a 0..1 slider into low / mid / high weights about 0.5. */
function threeWay(x: number, low: string, mid: string, high: string): [string, number][] {
    const max = Math.max(0, x * 2 - 1);
    const min = Math.max(0, 1 - x * 2);
    return [[low, min], [mid, 1 - max - min], [high, max]];
}

/** The macro targets a shape mixes, each with its weight. Names with a zero weight are left out. */
export function macroTargets(shape: PersonShape): [string, number][] {
    for (const key of ['gender', 'muscle', 'weight', 'height', 'proportions', 'cup', 'firmness'] as const) {
        const v = shape[key];
        if (v !== undefined && !(v >= 0 && v <= 1)) throw new Error(`${key} ${v} must be 0..1`);
    }
    const g = shape.gender ?? 0.5;
    const a = ageSlider(shape.age ?? 25);
    const genders: [string, number][] = [['female', 1 - g], ['male', g]];
    let ages: [string, number][];
    if (a < 0.5) {
        const young = Math.max(0, (a - 0.1875) * 3.2);
        const baby = Math.max(0, 1 - a * 5.333);
        ages = [['baby', baby], ['child', Math.max(0, clamp01(a * 5.333) - young)], ['young', young], ['old', 0]];
    } else {
        const old = clamp01(a * 2 - 1);
        ages = [['baby', 0], ['child', 0], ['young', 1 - old], ['old', old]];
    }
    const muscles = threeWay(shape.muscle ?? 0.5, 'minmuscle', 'averagemuscle', 'maxmuscle');
    const weights = threeWay(shape.weight ?? 0.5, 'minweight', 'averageweight', 'maxweight');
    const heights = threeWay(shape.height ?? 0.5, 'minheight', '', 'maxheight');
    const proportions = threeWay(shape.proportions ?? 0.5, 'uncommonproportions', '', 'idealproportions');
    const cups = threeWay(shape.cup ?? 0.5, 'mincup', 'averagecup', 'maxcup');
    const firmness = threeWay(shape.firmness ?? 0.5, 'minfirmness', 'averagefirmness', 'maxfirmness');

    const o = shape.origin ?? {};
    const given = [o.african ?? 0, o.asian ?? 0, o.caucasian ?? 0];
    if (given.some((v) => !(v >= 0))) throw new Error('origin: each part must be 0 or more');
    const total = given[0]! + given[1]! + given[2]!;
    const origins: [string, number][] = total > 0
        ? [['african', given[0]! / total], ['asian', given[1]! / total], ['caucasian', given[2]! / total]]
        : [['african', 1 / 3], ['asian', 1 / 3], ['caucasian', 1 / 3]];

    const out: [string, number][] = [];
    const put = (name: string, w: number): void => { if (w > 1e-6) out.push([name, w]); };
    for (const [gn, gw] of genders) for (const [an, aw] of ages) {
        for (const [on, ow] of origins) put(`macrodetails/${on}-${gn}-${an}`, ow * gw * aw);
        for (const [mn, mw] of muscles) for (const [wn, ww] of weights) {
            const build = gw * aw * mw * ww;
            put(`macrodetails/universal-${gn}-${an}-${mn}-${wn}`, build);
            for (const [hn, hw] of heights) if (hn) put(`macrodetails/height/${gn}-${an}-${mn}-${wn}-${hn}`, build * hw);
            for (const [pn, pw] of proportions) if (pn) put(`macrodetails/proportions/${gn}-${an}-${mn}-${wn}-${pn}`, build * pw);
            if (gn === 'female') for (const [cn, cw] of cups) for (const [fn, fw] of firmness) put(`breast/female-${an}-${mn}-${wn}-${cn}-${fn}`, build * cw * fw);
        }
    }
    return out;
}

/** The targets the sliders in `details` move, each with its weight. */
export function detailTargets(modifiers: readonly Modifier[], details: Readonly<Record<string, number>>): [string, number][] {
    const out: [string, number][] = [];
    const byName = new Map(modifiers.map((m) => [m.name, m]));
    const apply = (m: Modifier, value: number, asked: string): void => {
        if (!(value >= -1 && value <= 1)) throw new Error(`details: "${asked}" is ${value}, and a slider runs -1..1`);
        if (value < 0 && !m.negative) throw new Error(`details: "${asked}" has nothing below 0`);
        if (value > 0 && m.positive) out.push([m.positive, value]);
        if (value < 0 && m.negative) out.push([m.negative, -value]);
    };
    for (const [name, value] of Object.entries(details)) {
        const one = byName.get(name);
        if (one) { apply(one, value, name); continue; }
        // A sideless name sets both `l-` and `r-` sliders.
        const slash = name.indexOf('/');
        const left = byName.get(`${name.slice(0, slash + 1)}l-${name.slice(slash + 1)}`);
        const right = byName.get(`${name.slice(0, slash + 1)}r-${name.slice(slash + 1)}`);
        if (!left || !right) throw new Error(`details: no slider is named "${name}"`);
        apply(left, value, name);
        apply(right, value, name);
    }
    return out;
}

/** Where every vertex of the template is for @p shape: three per vertex, in metres, feet on y = 0. */
export function shapePositions(data: MakeHumanData, shape: PersonShape = {}): Float32Array {
    const base = data.base();
    const out = new Float32Array(base.positions);
    const mixed = [...macroTargets(shape), ...detailTargets(data.modifiers(), shape.details ?? {})];
    for (const [name, weight] of mixed) {
        const target = data.target(name);
        if (!target) {
            // Some targets legitimately have no file (axis averages are the base mesh, some breast mixes); others must exist.
            if (name.startsWith('macrodetails/universal-') || /^macrodetails\/[a-z]+-(fe)?male-[a-z]+$/.test(name)) throw new Error(`the MakeHuman data has no target "${name}"`);
            continue;
        }
        addTarget(out, target.indices, target.deltas, weight);
    }
    // MakeHuman centres a person vertically; the engine stands them on the ground.
    const ground = base.groups.get('joint-ground');
    if (ground && ground.length > 0) {
        let y = 0;
        for (const v of ground) y += out[v * 3 + 1]!;
        y /= ground.length;
        for (let i = 1; i < out.length; i += 3) out[i] = out[i]! - y;
    }
    if (shape.offsets) {
        const { indices, deltas } = shape.offsets;
        if (deltas.length !== indices.length * 3) throw new Error(`offsets: ${indices.length} vertices need ${indices.length * 3} numbers, and there are ${deltas.length}`);
        indices.forEach((v, i) => {
            if (!Number.isInteger(v) || v < 0 || v * 3 + 2 >= out.length) throw new Error(`offsets: the template has no vertex ${v}`);
            for (let k = 0; k < 3; k++) out[v * 3 + k] = out[v * 3 + k]! + deltas[i * 3 + k]!;
        });
    }
    if (shape.strokes && shape.strokes.length > 0) applyStrokes(base, out, shape.strokes);
    return out;
}

const fade = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Face-sharing neighbours per vertex, excluding joint cubes; skin, eyes and teeth each connect only among themselves. */
const neighboursOf = new WeakMap<BaseMesh, Uint32Array[]>();
function neighbours(base: BaseMesh): Uint32Array[] {
    let made = neighboursOf.get(base);
    if (made) return made;
    const sets: Set<number>[] = Array.from({ length: base.positions.length / 3 }, () => new Set());
    for (const face of base.faces) {
        if (face.group.startsWith('joint-')) continue;
        for (let i = 0; i < face.v.length; i++) {
            const a = face.v[i]!, b = face.v[(i + 1) % face.v.length]!;
            sets[a]!.add(b); sets[b]!.add(a);
        }
    }
    made = sets.map((set) => Uint32Array.from(set));
    neighboursOf.set(base, made);
    return made;
}

function outwardAt(base: BaseMesh, positions: Float32Array): Float32Array {
    const n = new Float32Array(positions.length);
    for (const face of base.faces) {
        if (face.group.startsWith('joint-')) continue;
        let nx = 0, ny = 0, nz = 0;
        for (let i = 0; i < face.v.length; i++) {
            const a = face.v[i]! * 3, b = face.v[(i + 1) % face.v.length]! * 3;
            nx += positions[a + 1]! * positions[b + 2]! - positions[a + 2]! * positions[b + 1]!;
            ny += positions[a + 2]! * positions[b]! - positions[a]! * positions[b + 2]!;
            nz += positions[a]! * positions[b + 1]! - positions[a + 1]! * positions[b]!;
        }
        for (const v of face.v) { n[v * 3] = n[v * 3]! + nx; n[v * 3 + 1] = n[v * 3 + 1]! + ny; n[v * 3 + 2] = n[v * 3 + 2]! + nz; }
    }
    for (let i = 0; i < n.length; i += 3) {
        const l = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!) || 1;
        n[i] = n[i]! / l; n[i + 1] = n[i + 1]! / l; n[i + 2] = n[i + 2]! / l;
    }
    return n;
}

/** Applies @p strokes to @p positions in place, in order. */
export function applyStrokes(base: BaseMesh, positions: Float32Array, strokes: readonly PersonStroke[]): void {
    const count = positions.length / 3;
    strokes.forEach((stroke, index) => {
        const say = (what: string): never => { throw new Error(`strokes[${index}] (${stroke.brush}): ${what}`); };
        if (!(stroke.radius > 0)) say(`radius ${stroke.radius} must be positive`);
        if (stroke.brush === 'move' && !stroke.by) say('a move needs `by`');
        if (stroke.brush === 'inflate' && typeof stroke.amount !== 'number') say('an inflate needs `amount`');
        if (stroke.brush !== 'move' && stroke.brush !== 'inflate' && stroke.brush !== 'smooth') say('the brushes are move, inflate and smooth');
        const sides = (stroke.mirror ?? Math.abs(stroke.at[0]) > 1e-6) && Math.abs(stroke.at[0]) > 1e-6 ? [1, -1] : [1];
        for (const side of sides) {
            const cx = stroke.at[0] * side, cy = stroke.at[1], cz = stroke.at[2];
            const reach: number[] = [], weight: number[] = [];
            for (let v = 0; v < count; v++) {
                const d = Math.hypot(positions[v * 3]! - cx, positions[v * 3 + 1]! - cy, positions[v * 3 + 2]! - cz);
                if (d < stroke.radius) { reach.push(v); weight.push(fade(1 - d / stroke.radius)); }
            }
            if (reach.length === 0) say(`no part of the body is within ${stroke.radius} of [${stroke.at.join(', ')}]`);
            if (stroke.brush === 'move') {
                const by = stroke.by!;
                reach.forEach((v, k) => {
                    positions[v * 3] = positions[v * 3]! + by[0] * side * weight[k]!;
                    positions[v * 3 + 1] = positions[v * 3 + 1]! + by[1] * weight[k]!;
                    positions[v * 3 + 2] = positions[v * 3 + 2]! + by[2] * weight[k]!;
                });
            } else if (stroke.brush === 'inflate') {
                const out = outwardAt(base, positions);
                reach.forEach((v, k) => { for (let a = 0; a < 3; a++) positions[v * 3 + a] = positions[v * 3 + a]! + out[v * 3 + a]! * stroke.amount! * weight[k]!; });
            } else {
                const near = neighbours(base);
                for (let pass = 0; pass < (stroke.passes ?? 3); pass++) {
                    const next = reach.map((v, k) => {
                        const ring = near[v]!;
                        if (ring.length === 0) return [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
                        let x = 0, y = 0, z = 0;
                        for (const u of ring) { x += positions[u * 3]!; y += positions[u * 3 + 1]!; z += positions[u * 3 + 2]!; }
                        const w = weight[k]! * 0.5;
                        return [positions[v * 3]! * (1 - w) + (x / ring.length) * w, positions[v * 3 + 1]! * (1 - w) + (y / ring.length) * w, positions[v * 3 + 2]! * (1 - w) + (z / ring.length) * w];
                    });
                    reach.forEach((v, k) => { positions[v * 3] = next[k]![0]!; positions[v * 3 + 1] = next[k]![1]!; positions[v * 3 + 2] = next[k]![2]!; });
                }
            }
        }
    });
}

export function addTarget(positions: Float32Array, indices: Uint32Array, deltas: Float32Array, weight: number): void {
    for (let i = 0; i < indices.length; i++) {
        const v = indices[i]! * 3;
        if (v + 2 >= positions.length) continue;
        positions[v] = positions[v]! + deltas[i * 3]! * weight;
        positions[v + 1] = positions[v + 1]! + deltas[i * 3 + 1]! * weight;
        positions[v + 2] = positions[v + 2]! + deltas[i * 3 + 2]! * weight;
    }
}

export interface PersonJoint {
    name: string;
    parent: string;
    head: [number, number, number];
    tail: [number, number, number];
    roll: number;
}

/** The bones for a shape, their ends placed on the shaped mesh so they scale with the body. */
export function personJoints(base: BaseMesh, positions: Float32Array, bones: readonly RigBone[]): PersonJoint[] {
    const mean = (vertices: readonly number[]): [number, number, number] => {
        const sum: [number, number, number] = [0, 0, 0];
        for (const v of vertices) { sum[0] += positions[v * 3]!; sum[1] += positions[v * 3 + 1]!; sum[2] += positions[v * 3 + 2]!; }
        return [sum[0] / vertices.length, sum[1] / vertices.length, sum[2] / vertices.length];
    };
    const end = (bone: string, e: RigBone['head']): [number, number, number] => {
        const vertices = e.cube ? base.groups.get(e.cube) : e.vertices;
        if (!vertices || vertices.length === 0) throw new Error(`rig: bone "${bone}" is placed by "${e.cube}", which the base mesh does not have`);
        return mean(vertices);
    };
    return bones.map((b) => ({ name: b.name, parent: b.parent, head: end(b.name, b.head), tail: end(b.name, b.tail), roll: b.roll }));
}

/** Template groups drawn as the person (group → part), excluding clothes-fitting helpers and joint cubes. */
export const PERSON_PARTS: Readonly<Record<string, string>> = {
    'body': 'skin',
    'helper-l-eye': 'eye', 'helper-r-eye': 'eye',
    'helper-upper-teeth': 'teeth', 'helper-lower-teeth': 'teeth',
    'helper-tongue': 'tongue',
    'helper-l-eyelashes-1': 'lashes', 'helper-l-eyelashes-2': 'lashes', 'helper-r-eyelashes-1': 'lashes', 'helper-r-eyelashes-2': 'lashes',
};

export interface PersonMesh {
    /** Three per vertex; a template vertex on a UV seam appears once per side. */
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    /** The template vertex of each vertex. */
    source: Uint32Array;
    indices: Uint32Array;
    /** Runs of `indices`, one per part, in the order of {@link PERSON_PARTS}' values. */
    parts: { name: string; first: number; count: number }[];
}

/** The drawable mesh for template positions @p positions. */
export function personMesh(base: BaseMesh, positions: Float32Array): PersonMesh {
    const names = [...new Set(Object.values(PERSON_PARTS))];
    const byPart = new Map<string, number[]>(names.map((n) => [n, []]));
    const index = new Map<number, number>();
    const source: number[] = [];
    const uvs: number[] = [];
    const corner = (v: number, uv: number): number => {
        // Corners merge only when both the template vertex and the UV match.
        const key = v * 65536 + (uv + 1);
        let at = index.get(key);
        if (at === undefined) {
            at = source.length;
            index.set(key, at);
            source.push(v);
            uvs.push(uv >= 0 ? base.uvs[uv * 2]! : 0, uv >= 0 ? base.uvs[uv * 2 + 1]! : 0);
        }
        return at;
    };
    // Normals are per template vertex, so they stay smooth across UV seams.
    const smooth = new Float64Array(positions.length);
    for (const face of base.faces) {
        const part = PERSON_PARTS[face.group];
        if (!part) continue;
        const loop = face.v.map((v, i) => corner(v, face.uv.length ? face.uv[i]! : -1));
        const out = byPart.get(part)!;
        for (let i = 1; i + 1 < loop.length; i++) out.push(loop[0]!, loop[i]!, loop[i + 1]!);
        // Newell's normal: its length is twice the area, so larger faces weigh more.
        let nx = 0, ny = 0, nz = 0;
        for (let i = 0; i < face.v.length; i++) {
            const a = face.v[i]! * 3, b = face.v[(i + 1) % face.v.length]! * 3;
            nx += positions[a + 1]! * positions[b + 2]! - positions[a + 2]! * positions[b + 1]!;
            ny += positions[a + 2]! * positions[b]! - positions[a]! * positions[b + 2]!;
            nz += positions[a]! * positions[b + 1]! - positions[a + 1]! * positions[b]!;
        }
        for (const v of face.v) { smooth[v * 3] = smooth[v * 3]! + nx; smooth[v * 3 + 1] = smooth[v * 3 + 1]! + ny; smooth[v * 3 + 2] = smooth[v * 3 + 2]! + nz; }
    }
    const outPositions = new Float32Array(source.length * 3);
    const normals = new Float32Array(source.length * 3);
    source.forEach((v, i) => {
        for (let k = 0; k < 3; k++) outPositions[i * 3 + k] = positions[v * 3 + k]!;
        const l = Math.hypot(smooth[v * 3]!, smooth[v * 3 + 1]!, smooth[v * 3 + 2]!) || 1;
        for (let k = 0; k < 3; k++) normals[i * 3 + k] = smooth[v * 3 + k]! / l;
    });
    const indices: number[] = [];
    const parts: PersonMesh['parts'] = [];
    for (const name of names) {
        const run = byPart.get(name)!;
        if (run.length === 0) continue;
        parts.push({ name, first: indices.length, count: run.length });
        for (const i of run) indices.push(i);
    }
    return { positions: outPositions, normals, uvs: new Float32Array(uvs), source: new Uint32Array(source), indices: new Uint32Array(indices), parts };
}

/** The four heaviest bones per template vertex, weights normalized to one; bone indices follow @p bones. */
export function personSkin(vertexCount: number, bones: readonly { name: string }[], weights: ReadonlyMap<string, readonly (readonly [number, number])[]>): { joints: Uint16Array; weights: Float32Array } {
    const joints = new Uint16Array(vertexCount * 4);
    const out = new Float32Array(vertexCount * 4);
    bones.forEach((bone, b) => {
        for (const [v, w] of weights.get(bone.name) ?? []) {
            if (v >= vertexCount || !(w > 0)) continue;
            // Keep the four largest by replacing the smallest slot.
            let least = 0;
            for (let k = 1; k < 4; k++) if (out[v * 4 + k]! < out[v * 4 + least]!) least = k;
            if (w > out[v * 4 + least]!) { out[v * 4 + least] = w; joints[v * 4 + least] = b; }
        }
    });
    for (let v = 0; v < vertexCount; v++) {
        const total = out[v * 4]! + out[v * 4 + 1]! + out[v * 4 + 2]! + out[v * 4 + 3]!;
        if (total > 0) for (let k = 0; k < 4; k++) out[v * 4 + k] = out[v * 4 + k]! / total;
    }
    return { joints, weights: out };
}
