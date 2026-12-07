// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  personShape.ts — a person from the MakeHuman template: who they are as a few numbers, and the mesh and bones
 *        those numbers give.
 *
 *        The template is one mesh every person shares, so a face fitted to a photograph, a body made heavier and a
 *        clip made for another person all meet on the same vertices and the same bones. A shape is the base mesh plus
 *        targets, each by a weight: the macro ones (sex, age, build, origin) are mixed the way MakeHuman mixes them,
 *        and the rest are sliders named in the data.
 */
import type { BaseMesh, MakeHumanData, Modifier, RigBone } from './makehumanData';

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
    /** How much of each; they are made to sum to one. Default equal parts. */
    origin?: { african?: number; asian?: number; caucasian?: number };
    /** Sliders by name, -1..1: `nose/nose-hump-decr-incr`, `eyes/l-eye-scale-decr-incr`. A name with no side sets both. */
    details?: Readonly<Record<string, number>>;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** MakeHuman's age slider for an age in years: 1 at 0, 25 at a half, 90 at 1. */
export function ageSlider(years: number): number {
    if (!(years >= 1 && years <= 90)) throw new Error(`age ${years} must be 1..90 years`);
    return years <= 25 ? (years - 1) / 48 : 0.5 + (years - 25) / 130;
}

/** A slider split three ways about its middle. */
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
        // A name with no side is both sides: `eyes/eye-scale-decr-incr` for the `l-` and the `r-` of it.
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
            // The average of every axis is the base mesh itself, and some mixes of breast have no file.
            if (name.startsWith('macrodetails/universal-') || /^macrodetails\/[a-z]+-(fe)?male-[a-z]+$/.test(name)) throw new Error(`the MakeHuman data has no target "${name}"`);
            continue;
        }
        addTarget(out, target.indices, target.deltas, weight);
    }
    // MakeHuman stands a person about their middle; an engine stands them on the ground.
    const ground = base.groups.get('joint-ground');
    if (ground && ground.length > 0) {
        let y = 0;
        for (const v of ground) y += out[v * 3 + 1]!;
        y /= ground.length;
        for (let i = 1; i < out.length; i += 3) out[i] = out[i]! - y;
    }
    return out;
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

/** The bones for a shape: each end is found on the shaped mesh, so a taller person has longer bones. */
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

/** The parts of the template that are a person, and not the helpers clothes are fitted to or the cubes joints sit in. */
export const PERSON_PARTS: Readonly<Record<string, string>> = {
    'body': 'skin',
    'helper-l-eye': 'eye', 'helper-r-eye': 'eye',
    'helper-upper-teeth': 'teeth', 'helper-lower-teeth': 'teeth',
    'helper-tongue': 'tongue',
    'helper-l-eyelashes-1': 'lashes', 'helper-l-eyelashes-2': 'lashes', 'helper-r-eyelashes-1': 'lashes', 'helper-r-eyelashes-2': 'lashes',
};

export interface PersonMesh {
    /** Three per vertex. A template vertex on a seam of the texture is here once for each side of it. */
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    /** The template vertex each vertex here is. */
    source: Uint32Array;
    indices: Uint32Array;
    /** Runs of `indices`, one per part, in the order of {@link PERSON_PARTS}' values. */
    parts: { name: string; first: number; count: number }[];
}

/** The mesh that is drawn, for the positions @p positions gives the template. */
export function personMesh(base: BaseMesh, positions: Float32Array): PersonMesh {
    const names = [...new Set(Object.values(PERSON_PARTS))];
    const byPart = new Map<string, number[]>(names.map((n) => [n, []]));
    const index = new Map<number, number>();
    const source: number[] = [];
    const uvs: number[] = [];
    const corner = (v: number, uv: number): number => {
        // Two corners are one vertex only when they are the same place on the body and on the texture.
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
    // Smooth across seams: a normal belongs to the place on the body, whatever the texture does there.
    const smooth = new Float64Array(positions.length);
    for (const face of base.faces) {
        const part = PERSON_PARTS[face.group];
        if (!part) continue;
        const loop = face.v.map((v, i) => corner(v, face.uv.length ? face.uv[i]! : -1));
        const out = byPart.get(part)!;
        for (let i = 1; i + 1 < loop.length; i++) out.push(loop[0]!, loop[i]!, loop[i + 1]!);
        // Newell's normal, its length twice the area, so a large face counts for more.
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

/** The four bones that move each template vertex most, their weights summing to one. Bones are indexed as @p bones lists them. */
export function personSkin(vertexCount: number, bones: readonly { name: string }[], weights: ReadonlyMap<string, readonly (readonly [number, number])[]>): { joints: Uint16Array; weights: Float32Array } {
    const joints = new Uint16Array(vertexCount * 4);
    const out = new Float32Array(vertexCount * 4);
    bones.forEach((bone, b) => {
        for (const [v, w] of weights.get(bone.name) ?? []) {
            if (v >= vertexCount || !(w > 0)) continue;
            // Keep the four largest: the slot holding the least gives way.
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
