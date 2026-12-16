// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  person.ts — the `person` step: a real person's body from the MakeHuman template, standing in an A-pose.
 *
 *        The body is a few numbers (sex, age, build, origin, and the face's sliders), on a mesh every person shares.
 *        It carries the tags a humanoid's skin does, so clothes are made from its surface and hair grows from its
 *        scalp the same way, and its bones have the names a humanoid's have, so a clip made for one moves the other.
 *        The data is MakeHuman's own, read where it is installed.
 */
import { MakeHumanData, findMakeHumanData } from '../people/makehumanData';
import { personJoints, shapePositions, type PersonShape } from '../people/personShape';
import type { Face, PolyMesh, Vec3 } from './polyMesh';
import type { RigJointSource } from './rig';

export interface PersonParams extends Omit<PersonShape, 'origin'> {
    /** The MakeHuman data folder. Default: the one found on this machine. */
    data?: string;
    /** How much of each origin; they are made to sum to one. */
    african?: number;
    asian?: number;
    caucasian?: number;
    /** Linear colours. */
    skin?: readonly number[];
    sclera?: readonly number[];
    iris?: readonly number[];
    lips?: readonly number[];
    /** The skin takes its colour from a picture laid out as the template maps it (people/facePaint.ts), and is white under it; the eyes are white too, for the Eye shader to draw. */
    painted?: boolean;
    /** The upper lashes: `length` times the template's (default 1), `lift` in millimetres the tips curl up by (default 0), `flare` how much longer they grow toward the outer corner, 0..1 (default 0), and `density` how many hairs the picture they are cut from has across the lid (default 120; person_write draws it). */
    lashes?: { length?: number; lift?: number; flare?: number; density?: number };
    tag?: string;
}

/** The tags a person's own body carries: what it wears is everything else. */
export const PERSON_TAGS: readonly string[] = ['torso', 'arm', 'hand', 'leg', 'foot', 'neck', 'face', 'scalp', 'ear', 'eye', 'iris', 'pupil', 'teeth', 'tongue', 'lashes', 'lowerLashes'];

const SKIN = [0.62, 0.42, 0.34] as const;
const SCLERA = [0.82, 0.82, 0.8] as const;
const IRIS = [0.16, 0.1, 0.06] as const;
const TEETH = [0.8, 0.78, 0.72] as const;
const TONGUE = [0.5, 0.2, 0.2] as const;
const LASHES = [0.03, 0.025, 0.02] as const;

const loaded = new Map<string, MakeHumanData>();

export function personData(named?: string): MakeHumanData {
    const folder = findMakeHumanData(named);
    if (!folder) {
        throw new Error(named
            ? `"${named}" is not a MakeHuman data folder: it has no 3dobjs/base.obj`
            : 'a person needs MakeHuman\'s data, and none was found. Install MPFB in Blender, or give the folder as `data` or in ESTELLA_MAKEHUMAN_DATA');
    }
    let data = loaded.get(folder);
    if (!data) loaded.set(folder, data = new MakeHumanData(folder));
    return data;
}

export function personShapeOf(p: PersonParams): PersonShape {
    const { data: _data, african, asian, caucasian, skin: _skin, sclera: _sclera, iris: _iris, lips: _lips, painted: _painted, tag: _tag, ...shape } = p;
    const origin = african !== undefined || asian !== undefined || caucasian !== undefined ? { origin: { african: african ?? 0, asian: asian ?? 0, caucasian: caucasian ?? 0 } } : {};
    return { ...shape, ...origin };
}

/** Which part of the body each bone of the `game_engine` rig moves. */
function partOfBone(bone: string): string {
    if (bone === 'head') return 'head';
    if (bone.startsWith('neck')) return 'neck';
    if (bone.startsWith('upperarm') || bone.startsWith('lowerarm')) return 'arm';
    if (bone.startsWith('hand') || /^(thumb|index|middle|ring|pinky)_/.test(bone)) return 'hand';
    if (bone.startsWith('thigh') || bone.startsWith('calf')) return 'leg';
    if (bone.startsWith('foot') || bone.startsWith('ball')) return 'foot';
    return 'torso';
}

const partsOf = new WeakMap<MakeHumanData, Uint8Array>();
const PART_NAMES = ['torso', 'arm', 'hand', 'leg', 'foot', 'neck', 'head'];

/** The part each template vertex belongs to, by the bone that moves it most. */
function vertexParts(data: MakeHumanData): Uint8Array {
    let parts = partsOf.get(data);
    if (parts) return parts;
    const count = data.base().positions.length / 3;
    parts = new Uint8Array(count);
    const most = new Float32Array(count);
    for (const [bone, pairs] of data.rig().weights) {
        const part = PART_NAMES.indexOf(partOfBone(bone));
        for (const [v, w] of pairs) if (v < count && w > most[v]!) { most[v] = w; parts[v] = part; }
    }
    partsOf.set(data, parts);
    return parts;
}

const neutralOf = new WeakMap<MakeHumanData, Float32Array>();

/**
 * Face, scalp or ear, for a place on the head of the template as it is with every slider in the middle. The hairline is
 * drawn there once, so it is the same faces on every person however their head is shaped.
 */
function headTag(x: number, y: number, z: number): string {
    if (Math.abs(x) > 0.0655 && y > 1.495 && y < 1.59 && z > -0.03 && z < 0.045) return 'ear';
    // From the forehead back over the ear, then down behind it to the nape.
    const line = z >= 0.035 ? 1.588 + (z - 0.035) * 0.42 : z >= -0.005 ? 1.588 : 1.495;
    return y > line ? 'scalp' : 'face';
}

/** The lips, on the same neutral template: the red of them, between the corners of the mouth. */
function onLips(x: number, y: number, z: number): boolean {
    return y > 1.479 && y < 1.4945 && z > 0.136 && Math.abs(x) < 0.021 * Math.sqrt(Math.max(0, 1 - ((y - 1.4868) / 0.0082) ** 2));
}

/** The template's faces hair grows from, as indices into the base mesh's faces: the same on every person, whatever their head. */
export function personScalpFaces(data: MakeHumanData): number[] {
    const base = data.base();
    let neutral = neutralOf.get(data);
    if (!neutral) neutralOf.set(data, neutral = shapePositions(data, {}));
    const parts = vertexParts(data), headPart = PART_NAMES.indexOf('head');
    const out: number[] = [];
    base.faces.forEach((face, f) => {
        if (face.group !== 'body' || face.v.filter((v) => parts[v] === headPart).length * 2 <= face.v.length) return;
        let x = 0, y = 0, z = 0;
        for (const v of face.v) { x += neutral![v * 3]!; y += neutral![v * 3 + 1]!; z += neutral![v * 3 + 2]!; }
        if (headTag(x / face.v.length, y / face.v.length, z / face.v.length) === 'scalp') out.push(f);
    });
    return out;
}

/** The head's skin, as template vertices: what a fit to a picture may move (people/faceRefine.ts). */
export function personHeadVertices(data: MakeHumanData): number[] {
    const parts = vertexParts(data), headPart = PART_NAMES.indexOf('head');
    return (data.base().groups.get('body') ?? []).filter((v) => parts[v] === headPart);
}

/** The front of the face, as template vertices, without the scalp and the ears: what can be the face's outline in a picture. */
export function personFaceVertices(data: MakeHumanData): number[] {
    const base = data.base();
    let neutral = neutralOf.get(data);
    if (!neutral) neutralOf.set(data, neutral = shapePositions(data, {}));
    const parts = vertexParts(data), headPart = PART_NAMES.indexOf('head');
    const out = new Set<number>();
    for (const face of base.faces) {
        if (face.group !== 'body' || face.v.filter((v) => parts[v] === headPart).length * 2 <= face.v.length) continue;
        let x = 0, y = 0, z = 0;
        for (const v of face.v) { x += neutral[v * 3]!; y += neutral[v * 3 + 1]!; z += neutral[v * 3 + 2]!; }
        if (headTag(x / face.v.length, y / face.v.length, z / face.v.length) === 'face') for (const v of face.v) out.add(v);
    }
    return [...out];
}

export function person(mesh: PolyMesh, p: PersonParams): PolyMesh {
    const data = personData(p.data);
    const base = data.base();
    const positions = shapePositions(data, personShapeOf(p));
    let neutral = neutralOf.get(data);
    if (!neutral) neutralOf.set(data, neutral = shapePositions(data, {}));
    const parts = vertexParts(data);
    const colour = (c: readonly number[] | undefined, fallback: readonly number[]): readonly [number, number, number, number] => {
        const v = c ?? fallback;
        return [v[0]!, v[1]!, v[2]!, v[3] ?? 1];
    };
    const skin = p.painted ? ([1, 1, 1, 1] as const) : colour(p.skin, SKIN);
    const lips = p.painted ? skin : colour(p.lips, [skin[0] * 0.94, skin[1] * 0.7, skin[2] * 0.72]);
    const sclera = colour(p.sclera, SCLERA), iris = colour(p.iris, IRIS);

    const out: PolyMesh = { positions: [...mesh.positions], faces: [...mesh.faces] };
    const slot = new Map<number, number>();
    const at = (v: number): number => {
        let i = slot.get(v);
        if (i === undefined) {
            i = out.positions.length;
            slot.set(v, i);
            out.positions.push([positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!]);
        }
        return i;
    };
    const centre = (from: Float32Array, loop: readonly number[]): Vec3 => {
        let x = 0, y = 0, z = 0;
        for (const v of loop) { x += from[v * 3]!; y += from[v * 3 + 1]!; z += from[v * 3 + 2]!; }
        return [x / loop.length, y / loop.length, z / loop.length];
    };
    // Each eye's middle and how big it is, to say which of its faces are the iris and the pupil.
    const eyes = new Map<string, { c: Vec3; r: number }>();
    for (const group of ['helper-l-eye', 'helper-r-eye']) {
        const vertices = base.groups.get(group);
        if (!vertices) continue;
        const c = centre(positions, vertices);
        let r = 0;
        for (const v of vertices) r = Math.max(r, Math.hypot(positions[v * 3]! - c[0], positions[v * 3 + 1]! - c[1], positions[v * 3 + 2]! - c[2]));
        eyes.set(group, { c, r });
    }
    const lashUv = lashLayout(base, positions, eyes);
    longLashes(base, positions, eyes, p.lashes);
    const put = (loop: readonly number[], tag: string, color: readonly [number, number, number, number], extra: Partial<Face> = {}): void => {
        out.faces.push({ v: loop.map(at), tag: p.tag ?? tag, color, smooth: true, ...extra });
    };
    for (const face of base.faces) {
        if (face.group === 'body') {
            let part = PART_NAMES[parts[face.v[0]!]!]!;
            // A face is the part most of its corners are.
            const votes = new Map<string, number>();
            for (const v of face.v) votes.set(PART_NAMES[parts[v]!]!, (votes.get(PART_NAMES[parts[v]!]!) ?? 0) + 1);
            for (const [name, n] of votes) if (n > (votes.get(part) ?? 0)) part = name;
            // Where the template maps its skin's picture, at each corner.
            const mapped: Partial<Face> = face.uv.length === face.v.length ? { cornerUvs: face.uv.map((u) => [base.uvs[u * 2]!, base.uvs[u * 2 + 1]!] as const) } : {};
            if (part !== 'head') { put(face.v, part, skin, mapped); continue; }
            const m = centre(neutral, face.v);
            const tag = headTag(m[0], m[1], m[2]);
            put(face.v, tag, tag === 'face' && onLips(m[0], m[1], m[2]) ? lips : skin, mapped);
        } else if (eyes.has(face.group)) {
            const eye = eyes.get(face.group)!;
            const m = centre(positions, face.v);
            const off = Math.hypot(m[0] - eye.c[0], m[1] - eye.c[1]) / eye.r;
            const front = m[2] > eye.c[2];
            // Seen from in front, the ball fills its picture and the pupil is the picture's middle: what the Eye shader draws an iris by.
            const seen: Partial<Face> = { cornerUvs: face.v.map((v) => [0.5 + (positions[v * 3]! - eye.c[0]) / (2 * eye.r), 0.5 + (positions[v * 3 + 1]! - eye.c[1]) / (2 * eye.r)] as const) };
            if (p.painted) { put(face.v, front && off < 0.12 ? 'pupil' : front && off < 0.6 ? 'iris' : 'eye', [1, 1, 1, 1], { roughness: 0.1, ...seen }); continue; }
            // The template's eye is rings of faces about its front: the innermost are the pupil, and the iris is out to the ring its texture ends on.
            if (front && off < 0.12) put(face.v, 'pupil', [0.01, 0.01, 0.01, 1], { roughness: 0.1 });
            else if (front && off < 0.6) put(face.v, 'iris', iris, { roughness: 0.15 });
            else put(face.v, 'eye', sclera, { roughness: 0.2 });
        } else if (face.group === 'helper-upper-teeth' || face.group === 'helper-lower-teeth') put(face.v, 'teeth', colour(undefined, TEETH), { roughness: 0.25 });
        else if (face.group === 'helper-tongue') put(face.v, 'tongue', colour(undefined, TONGUE));
        // The lower lashes are their own tag: drawn solid, with no picture to cut them into hairs, they are a dark rim under the eye.
        else if (face.group.includes('eyelashes')) {
            const upper = !face.group.endsWith('-1');
            put(face.v, upper ? 'lashes' : 'lowerLashes', colour(undefined, LASHES), upper ? { cornerUvs: face.v.map((v) => lashUv.get(v) ?? [0, 0]) } : {});
        }
    }
    const top = out.positions.slice(mesh.positions.length).reduce((h, q) => Math.max(h, q[1]), 0);
    out.notes = [`person: ${top.toFixed(3)} m tall`];
    return out;
}

/**
 * Where each upper lash vertex is on the picture its hairs are cut from (people/lashPicture.ts): u along the lid from the
 * inner corner to the outer, v from the root to the tip. Read before the lashes are grown, so a longer lash stretches the
 * same hairs.
 */
function lashLayout(base: ReturnType<MakeHumanData['base']>, positions: Float32Array, eyes: ReadonlyMap<string, { c: Vec3; r: number }>): Map<number, readonly [number, number]> {
    const out = new Map<number, readonly [number, number]>();
    for (const side of ['l', 'r'] as const) {
        const vertices = base.groups.get(`helper-${side}-eyelashes-2`), eye = eyes.get(`helper-${side}-eye`);
        if (!vertices || !eye) continue;
        const { c } = eye;
        const far = (v: number): number => Math.hypot(positions[v * 3]! - c[0], positions[v * 3 + 1]! - c[1], positions[v * 3 + 2]! - c[2]);
        let root = Infinity, tip = 0, inner = Infinity, outer = -Infinity;
        for (const v of vertices) {
            const d = far(v), across = Math.abs(positions[v * 3]!);
            root = Math.min(root, d); tip = Math.max(tip, d); inner = Math.min(inner, across); outer = Math.max(outer, across);
        }
        const reach = Math.max(tip - root, 1e-6), span = Math.max(outer - inner, 1e-6);
        for (const v of vertices) out.set(v, [(Math.abs(positions[v * 3]!) - inner) / span, (far(v) - root) / reach]);
    }
    return out;
}

/**
 * Grows the upper lashes in @p positions: each vertex moves out from its eye's middle, keeping its root on the lid, so a
 * lash `length` times as long leaves the same way the template's does; `lift` curls the tips up, most at the ends, and
 * `flare` lengthens them toward the outer corner, where a made-up eye's lashes are longest.
 */
function longLashes(base: ReturnType<MakeHumanData['base']>, positions: Float32Array, eyes: ReadonlyMap<string, { c: Vec3; r: number }>, lashes: PersonParams['lashes']): void {
    if (!lashes) return;
    const length = lashes.length ?? 1, lift = (lashes.lift ?? 0) * 0.001, flare = lashes.flare ?? 0;
    if (!(length > 0)) throw new Error(`lashes.length ${length} must be above 0`);
    if (!(flare >= 0 && flare <= 1)) throw new Error(`lashes.flare ${flare} must be 0..1`);
    if (length === 1 && lift === 0 && flare === 0) return;
    for (const side of ['l', 'r'] as const) {
        const vertices = base.groups.get(`helper-${side}-eyelashes-2`), eye = eyes.get(`helper-${side}-eye`);
        if (!vertices || !eye) continue;
        const { c } = eye;
        const far = (v: number): number => Math.hypot(positions[v * 3]! - c[0], positions[v * 3 + 1]! - c[1], positions[v * 3 + 2]! - c[2]);
        let root = Infinity, tip = 0, inner = Infinity, outer = -Infinity;
        for (const v of vertices) {
            const d = far(v);
            root = Math.min(root, d); tip = Math.max(tip, d);
            const across = Math.abs(positions[v * 3]!);
            inner = Math.min(inner, across); outer = Math.max(outer, across);
        }
        const reach = Math.max(tip - root, 1e-6), span = Math.max(outer - inner, 1e-6);
        for (const v of vertices) {
            const d = far(v), out = (d - root) / reach;
            const toward = (Math.abs(positions[v * 3]!) - inner) / span;
            const grown = root + (d - root) * length * (1 + flare * toward * toward);
            for (let k = 0; k < 3; k++) positions[v * 3 + k] = c[k]! + (positions[v * 3 + k]! - c[k]!) * (grown / d);
            positions[v * 3 + 1] = positions[v * 3 + 1]! + lift * out * out;
        }
    }
}

/**
 * A person's bones, under a humanoid's names, each where the shaped body has it. The left side is given and the right is
 * its reflection, as a humanoid's are.
 */
export function personRigJoints(p: PersonParams = {}): RigJointSource[] {
    const data = personData(p.data);
    const positions = shapePositions(data, personShapeOf(p));
    const bones = new Map(personJoints(data.base(), positions, data.rig().bones).map((b) => [b.name, b]));
    const head = (name: string): Vec3 => {
        const b = bones.get(name);
        if (!b) throw new Error(`the MakeHuman rig has no bone "${name}"`);
        return b.head;
    };
    const tail = (name: string): Vec3 => bones.get(name)!.tail;
    const joints: RigJointSource[] = [
        { name: 'hips', at: head('pelvis') },
        { name: 'spine', at: head('spine_01'), parent: 'hips' },
        { name: 'spine2', at: head('spine_02'), parent: 'spine' },
        { name: 'chest', at: head('spine_03'), parent: 'spine2' },
        { name: 'neck', at: head('neck_01'), parent: 'chest' },
        { name: 'head', at: head('head'), parent: 'neck' },
        { name: 'crown', at: tail('head'), parent: 'head' },
        { name: 'clavicle', at: head('clavicle_l'), parent: 'chest', mirror: 'x' },
        { name: 'upperArm', at: head('upperarm_l'), parent: 'clavicle', mirror: 'x' },
        { name: 'forearm', at: head('lowerarm_l'), parent: 'upperArm', mirror: 'x' },
        { name: 'hand', at: head('hand_l'), parent: 'forearm', mirror: 'x' },
        { name: 'thigh', at: head('thigh_l'), parent: 'hips', mirror: 'x' },
        { name: 'shin', at: head('calf_l'), parent: 'thigh', mirror: 'x' },
        { name: 'foot', at: head('foot_l'), parent: 'shin', mirror: 'x' },
        { name: 'toes', at: head('ball_l'), parent: 'foot', mirror: 'x' },
        { name: 'toeTip', at: tail('ball_l'), parent: 'toes', mirror: 'x' },
    ];
    const chain = (ours: string, theirs: string, count: number): void => {
        let parent = 'hand';
        for (let i = 1; i <= 3; i++) {
            joints.push({ name: `${ours}${i}`, at: head(`${theirs}_0${i}_l`), parent, mirror: 'x' });
            parent = `${ours}${i}`;
        }
        if (count === 4) joints.push({ name: `${ours}4`, at: tail(`${theirs}_03_l`), parent, mirror: 'x' });
    };
    chain('thumb', 'thumb', 3);
    chain('index', 'index', 4);
    chain('middle', 'middle', 4);
    chain('ring', 'ring', 4);
    chain('little', 'pinky', 4);
    return joints;
}
