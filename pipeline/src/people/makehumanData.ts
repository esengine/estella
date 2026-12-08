// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  makehumanData.ts — reads a MakeHuman data folder: the hm08 base mesh, its targets, a rig and its weights.
 *
 *        The base mesh, the targets and the weights were released as CC0 in September 2020, and each file says so in
 *        its head. The folder is the one MakeHuman and MPFB both ship (`3dobjs`, `targets`, `rigs`), read where it is
 *        and never copied: the engine carries the reader, and a project names the folder.
 *
 *        MakeHuman works in decimetres, y up, the person facing +z with their left at +x. Everything read here comes
 *        out in metres, the same way round.
 */
import { makeHumanCache } from './makehumanFetch';
import { nodeBuiltin } from './nodeBuiltin';

/** MakeHuman's unit is a decimetre. */
export const MAKEHUMAN_UNIT = 0.1;

export interface BaseFace {
    v: number[];
    /** Indices into `uvs`, one per corner, or empty where the file gave none. */
    uv: number[];
    group: string;
}

export interface BaseMesh {
    /** Three per vertex, in metres. */
    positions: Float32Array;
    /** Two per texture vertex. */
    uvs: Float32Array;
    faces: BaseFace[];
    /** Each group's vertices, in the order the file names them. */
    groups: Map<string, number[]>;
}

/** A target: where it moves the vertices it names, in metres. */
export interface Target {
    indices: Uint32Array;
    /** Three per index. */
    deltas: Float32Array;
}

export function parseBaseObj(text: string): BaseMesh {
    const positions: number[] = [];
    const uvs: number[] = [];
    const faces: BaseFace[] = [];
    const groups = new Map<string, Set<number>>();
    let group = '';
    for (const line of text.split('\n')) {
        if (line.startsWith('v ')) {
            const p = line.split(/\s+/);
            positions.push(Number(p[1]) * MAKEHUMAN_UNIT, Number(p[2]) * MAKEHUMAN_UNIT, Number(p[3]) * MAKEHUMAN_UNIT);
        } else if (line.startsWith('vt ')) {
            const p = line.split(/\s+/);
            uvs.push(Number(p[1]), Number(p[2]));
        } else if (line.startsWith('g ')) {
            group = line.slice(2).trim();
            if (!groups.has(group)) groups.set(group, new Set());
        } else if (line.startsWith('f ')) {
            const corners = line.trim().split(/\s+/).slice(1);
            const v: number[] = [];
            const uv: number[] = [];
            for (const corner of corners) {
                const [a, b] = corner.split('/');
                v.push(Number(a) - 1);
                if (b) uv.push(Number(b) - 1);
            }
            if (v.some((i) => !Number.isInteger(i) || i < 0 || i * 3 >= positions.length)) throw new Error(`base mesh: face "${line.trim()}" names a vertex the file does not have`);
            faces.push({ v, uv: uv.length === v.length ? uv : [], group });
            const set = groups.get(group) ?? groups.set(group, new Set()).get(group)!;
            for (const i of v) set.add(i);
        }
    }
    if (positions.length === 0 || faces.length === 0) throw new Error('base mesh: no vertices or no faces');
    return {
        positions: new Float32Array(positions), uvs: new Float32Array(uvs), faces,
        groups: new Map([...groups].map(([name, set]) => [name, [...set].sort((a, b) => a - b)])),
    };
}

export function parseTarget(text: string): Target {
    const indices: number[] = [];
    const deltas: number[] = [];
    for (const line of text.split('\n')) {
        if (line.length === 0 || line.startsWith('#')) continue;
        const p = line.trim().split(/\s+/);
        if (p.length < 4) continue;
        const index = Number(p[0]);
        const d = [Number(p[1]), Number(p[2]), Number(p[3])];
        if (!Number.isInteger(index) || index < 0 || d.some((n) => !Number.isFinite(n))) throw new Error(`target: cannot read "${line.trim()}"`);
        indices.push(index);
        deltas.push(d[0]! * MAKEHUMAN_UNIT, d[1]! * MAKEHUMAN_UNIT, d[2]! * MAKEHUMAN_UNIT);
    }
    return { indices: new Uint32Array(indices), deltas: new Float32Array(deltas) };
}

/** A slider: one target, or two that pull opposite ways. -1 is all of `negative`, 1 all of `positive`. */
export interface Modifier {
    /** `nose/nose-hump-decr-incr`, or `eyes/l-eye-scale-decr-incr`: the folder, then the name the data gives the pair. */
    name: string;
    group: string;
    negative?: string;
    positive?: string;
    /** Which side of the body it is on; a `left` modifier has a `right` twin of the same name with `r-` for `l-`. */
    side?: 'left' | 'right';
}

interface CatalogueCategory {
    name: string;
    targets: string[];
    opposites?: Record<string, string>;
}

/** The sliders of `targets/target.json`. A target with no opposite is a slider from 0 to 1. */
export function parseModifiers(catalogue: Record<string, { categories: CatalogueCategory[] }>): Modifier[] {
    const out: Modifier[] = [];
    for (const [group, entry] of Object.entries(catalogue)) {
        for (const category of entry.categories ?? []) {
            const o = category.opposites;
            const paired = new Set<string>();
            if (o) {
                for (const [sideKey, side] of [['unsided', undefined], ['left', 'left'], ['right', 'right']] as const) {
                    const negative = o[`negative-${sideKey}`];
                    const positive = o[`positive-${sideKey}`];
                    if (!negative && !positive) continue;
                    // The slider has the category's name, which says both ends and is the only name that is one slider's:
                    // `nose-trans-in-out` and `nose-trans-down-up` share everything before their ends.
                    const prefix = side === 'left' ? 'l-' : side === 'right' ? 'r-' : '';
                    out.push({
                        name: `${group}/${prefix}${category.name}`, group,
                        ...(negative ? { negative: `${group}/${negative}` } : {}),
                        ...(positive ? { positive: `${group}/${positive}` } : {}),
                        ...(side ? { side } : {}),
                    });
                    if (negative) paired.add(negative);
                    if (positive) paired.add(positive);
                }
            }
            for (const target of category.targets ?? []) {
                if (paired.has(target)) continue;
                const side = target.startsWith('l-') ? 'left' : target.startsWith('r-') ? 'right' : undefined;
                out.push({ name: `${group}/${target}`, group, positive: `${group}/${target}`, ...(side ? { side } : {}) });
            }
        }
    }
    return out;
}

export interface RigBone {
    name: string;
    parent: string;
    /** Where each end is found on the shaped mesh: a joint cube's middle, or the mean of some vertices. */
    head: BoneEnd;
    tail: BoneEnd;
    roll: number;
}

export interface BoneEnd {
    cube?: string;
    vertices?: number[];
}

export function parseRig(json: Record<string, { parent?: string; roll?: number; head: Record<string, unknown>; tail: Record<string, unknown> }>): RigBone[] {
    const end = (bone: string, which: string, e: Record<string, unknown>): BoneEnd => {
        if (e.strategy === 'CUBE' && typeof e.cube_name === 'string') return { cube: e.cube_name };
        if ((e.strategy === 'MEAN' || e.strategy === 'VERTEX') && Array.isArray(e.vertex_indices)) return { vertices: e.vertex_indices as number[] };
        if (e.strategy === 'VERTEX' && typeof e.vertex_index === 'number') return { vertices: [e.vertex_index] };
        throw new Error(`rig: bone "${bone}" finds its ${which} by ${JSON.stringify(e.strategy)}, which is not read`);
    };
    const bones = Object.entries(json).map(([name, b]) => ({ name, parent: b.parent ?? '', head: end(name, 'head', b.head), tail: end(name, 'tail', b.tail), roll: b.roll ?? 0 }));
    // Parents before children, whatever order the file is in.
    const byName = new Map(bones.map((b) => [b.name, b]));
    const sorted: RigBone[] = [];
    const seen = new Set<string>();
    const visit = (b: RigBone): void => {
        if (seen.has(b.name)) return;
        seen.add(b.name);
        if (b.parent) {
            const parent = byName.get(b.parent);
            if (!parent) throw new Error(`rig: bone "${b.name}" hangs from "${b.parent}", which the rig does not have`);
            visit(parent);
        }
        sorted.push(b);
    };
    bones.forEach(visit);
    return sorted;
}

/** Each bone's `[vertex, weight]` pairs. */
export function parseWeights(json: { weights: Record<string, [number, number][]> }): Map<string, [number, number][]> {
    if (!json.weights || typeof json.weights !== 'object') throw new Error('weights: the file has no `weights`');
    return new Map(Object.entries(json.weights));
}

/** A MakeHuman data folder on disk. Targets are read as they are asked for, and kept. */
export class MakeHumanData {
    private targets = new Map<string, Target | null>();
    private baseMesh: BaseMesh | null = null;
    private modifierList: Modifier[] | null = null;

    constructor(readonly root: string) {
        if (!nodeBuiltin('node:fs').existsSync(nodeBuiltin('node:path').join(root, '3dobjs', 'base.obj'))) throw new Error(`"${root}" is not a MakeHuman data folder: it has no 3dobjs/base.obj`);
    }

    private text(path: string): string | null {
        const plain = nodeBuiltin('node:path').join(this.root, path);
        if (nodeBuiltin('node:fs').existsSync(plain)) return nodeBuiltin('node:fs').readFileSync(plain, 'utf8');
        if (nodeBuiltin('node:fs').existsSync(`${plain}.gz`)) return nodeBuiltin('node:zlib').gunzipSync(nodeBuiltin('node:fs').readFileSync(`${plain}.gz`)).toString('utf8');
        return null;
    }

    base(): BaseMesh {
        return this.baseMesh ??= parseBaseObj(this.text(nodeBuiltin('node:path').join('3dobjs', 'base.obj'))!);
    }

    /** The target at `nose/nose-hump-incr`, or null when the folder has none by that name. */
    target(name: string): Target | null {
        if (this.targets.has(name)) return this.targets.get(name)!;
        const text = this.text(nodeBuiltin('node:path').join('targets', `${name}.target`));
        const target = text === null ? null : parseTarget(text);
        this.targets.set(name, target);
        return target;
    }

    modifiers(): Modifier[] {
        if (this.modifierList) return this.modifierList;
        const text = this.text(nodeBuiltin('node:path').join('targets', 'target.json'));
        if (text === null) throw new Error(`"${this.root}" has no targets/target.json`);
        return this.modifierList = parseModifiers(JSON.parse(text));
    }

    rig(name = 'game_engine'): { bones: RigBone[]; weights: Map<string, [number, number][]> } {
        const rig = this.text(nodeBuiltin('node:path').join('rigs', 'standard', `rig.${name}.json`));
        const weights = this.text(nodeBuiltin('node:path').join('rigs', 'standard', `weights.${name}.json`));
        if (rig === null || weights === null) throw new Error(`"${this.root}" has no rig named "${name}"`);
        return { bones: parseRig(JSON.parse(rig)), weights: parseWeights(JSON.parse(weights)) };
    }
}

/**
 * Where MakeHuman's data is on this machine: the folder a project names, the one fetched into the cache, or the one MPFB
 * installed in Blender.
 * Null when there is none, which is for the caller to say.
 */
export function findMakeHumanData(named?: string): string | null {
    const candidates: string[] = [];
    if (named) candidates.push(named);
    if (process.env.ESTELLA_MAKEHUMAN_DATA) candidates.push(process.env.ESTELLA_MAKEHUMAN_DATA);
    // What was fetched for this machine (makehumanFetch.ts) before what another program happens to have installed.
    candidates.push(makeHumanCache());
    const blender = process.env.APPDATA ? nodeBuiltin('node:path').join(process.env.APPDATA, 'Blender Foundation', 'Blender') : null;
    if (blender && nodeBuiltin('node:fs').existsSync(blender)) {
        for (const version of ['5.2', '5.1', '5.0', '4.5', '4.4', '4.3', '4.2']) {
            candidates.push(nodeBuiltin('node:path').join(blender, version, 'extensions', 'blender_org', 'mpfb', 'data'));
        }
    }
    return candidates.find((dir) => nodeBuiltin('node:fs').existsSync(nodeBuiltin('node:path').join(dir, '3dobjs', 'base.obj'))) ?? null;
}
