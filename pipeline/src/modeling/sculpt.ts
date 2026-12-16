// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  sculpt.ts — the `sculpt` step: a surface worked by hand, stroke by stroke.
 *
 *        A pattern is good for what repeats and says nothing of where one particular fold goes: the crease
 *        from a shoulder to an elbow, the hollow of an eye. A stroke names that place. Each works on a surface already
 *        made and needs no thought of its topology: it splits the faces it reaches as far as it needs, and moves
 *        them. With `from`, places are given in the two axes of a view, so a line read off a picture can be written down.
 */
import { MAX_DISPLACE_TRIANGLES, refine } from './displace';
import { boundsOf, compact, faceArea, faceNormal, selectFaces, type FaceSelector, type PolyMesh, type Vec3 } from './polyMesh';
import { drawnLine, facesInView, lineMeasure, seenFrom, viewOf, type View, type ViewName } from './surfaceLine';

/** A place: [x, y, z], or with `from` the two axes of the view. */
type Place = readonly number[];

export interface PressStroke {
    brush: 'press';
    /** The line of the fold. */
    points: readonly Place[];
    /** How far to either side it reaches. */
    width: number;
    /** How deep, into the surface; negative raises a ridge. */
    depth: number;
    /** Puts the weight to one side, -1..1: a fold falls away steeply on one side and slowly on the other. Positive widens the side to the left of the line's direction. */
    lean?: number;
    /** A soft swell or trough with no crease along its middle. */
    round?: boolean;
    /** The share of its length each end fades over, 0..0.5. Default 0.25; 0 for a seam, which stops dead. */
    taper?: number;
    /** This many segments between points, passing through each: a line that bends and does not kink. */
    curve?: number;
}

export interface MoveStroke {
    brush: 'move';
    at: Place;
    radius: number;
    /** Where the middle goes, the rest following by how near it is. */
    by: Vec3;
}

export interface InflateStroke {
    brush: 'inflate';
    at: Place;
    radius: number;
    /** How far out along the surface's own direction; negative hollows it: a cheek, an eye socket. */
    by: number;
}

export interface SmoothStroke {
    brush: 'smooth';
    at: Place;
    radius: number;
    /** How many times over. Default 3. */
    passes?: number;
}

export interface FlattenStroke {
    brush: 'flatten';
    at: Place;
    radius: number;
    /** How far toward the plane, 0..1. Default 1. */
    strength?: number;
    /** The way the plane faces; default the way the surface inside `radius` faces on the whole. */
    normal?: Vec3;
    /** Moves the plane out along its facing, from where the surface inside `radius` lies on the whole; negative cuts it in. */
    offset?: number;
}

export interface PinchStroke {
    brush: 'pinch';
    /** The line the surface gathers to: a ridge or a crease made sharper. */
    points: readonly Place[];
    width: number;
    /** How much of the way to the line a point beside it moves, 0..1. Default 0.5. */
    strength?: number;
    curve?: number;
}

export type SculptStroke = PressStroke | MoveStroke | InflateStroke | SmoothStroke | FlattenStroke | PinchStroke;

export interface SculptParams {
    /** Only these faces move. */
    faces?: FaceSelector;
    /** The view the places are given in: "+z" is seen from +z, each place being [x, y], and a stroke lands on what that view sees. */
    from?: ViewName;
    strokes: readonly SculptStroke[];
    /** The longest edge to leave where a stroke acts. Default what its size wants. */
    detail?: number;
    /** "x": each stroke off the middle is made again reflected across x = 0, for a face or a body that is the same on both sides. */
    mirror?: 'x';
    /**
     * Faces that are not worked but ride on what is: each of their vertices moves as the nearest worked vertex does. What lies on a
     * surface (brows, lids, lips, a painted line) keeps to it instead of sinking into it or floating off it.
     */
    carry?: FaceSelector;
}

/** How far a surface has to face a view, as a cosine, before its strokes act in full. */
const RIM_FADE = 0.45;

const smooth01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

function vertexNormals(mesh: PolyMesh): Float64Array {
    const normals = new Float64Array(mesh.positions.length * 3);
    for (const face of mesh.faces) {
        const n = faceNormal(mesh, face);
        const area = faceArea(mesh, face);
        for (const v of face.v) { normals[v * 3]! += n[0] * area; normals[v * 3 + 1]! += n[1] * area; normals[v * 3 + 2]! += n[2] * area; }
    }
    for (let v = 0; v < mesh.positions.length; v++) {
        const l = Math.hypot(normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!) || 1;
        normals[v * 3]! /= l; normals[v * 3 + 1]! /= l; normals[v * 3 + 2]! /= l;
    }
    return normals;
}

/** How long an edge a stroke wants, and how far it reaches past what it names. */
function needs(stroke: SculptStroke): { longest: number; reach: number; places: readonly Place[] } {
    if (stroke.brush === 'press') return { longest: stroke.width / 4, reach: stroke.width * (1 + Math.abs(stroke.lean ?? 0)), places: stroke.points };
    if (stroke.brush === 'pinch') return { longest: stroke.width / 5, reach: stroke.width, places: stroke.points };
    // A plane's edge is a turn in the surface, which wants faces fine enough to draw it.
    if (stroke.brush === 'flatten') return { longest: stroke.radius / 8, reach: stroke.radius, places: [stroke.at] };
    return { longest: stroke.radius / 6, reach: stroke.radius, places: [stroke.at] };
}

function checkStroke(stroke: SculptStroke, view: View | null): void {
    const size = view ? 2 : 3;
    const place = (p: unknown, name: string): void => {
        if (!Array.isArray(p) || p.length !== size || !p.every(Number.isFinite)) throw new Error(`${name} must be ${view ? `two numbers, as \`from\` gives the view` : '[x, y, z]'}`);
    };
    if (stroke.brush === 'press') {
        if (!(stroke.points?.length >= 2)) throw new Error('press needs `points`, two or more');
        stroke.points.forEach((p) => place(p, 'a point'));
        if (!(stroke.width > 0)) throw new Error(`width ${stroke.width} must be positive`);
        if (!Number.isFinite(stroke.depth)) throw new Error('press needs `depth`');
        if (stroke.lean !== undefined && !(Math.abs(stroke.lean) < 1)) throw new Error(`lean ${stroke.lean} must be between -1 and 1`);
        if (stroke.taper !== undefined && !(stroke.taper >= 0 && stroke.taper <= 0.5)) throw new Error(`taper ${stroke.taper} must be 0..0.5`);
        if (stroke.curve !== undefined && !(Number.isInteger(stroke.curve) && stroke.curve >= 1 && stroke.curve <= 32)) throw new Error(`curve ${stroke.curve} must be a whole number, 1..32`);
        return;
    }
    if (stroke.brush === 'pinch') {
        if (!(stroke.points?.length >= 2)) throw new Error('pinch needs `points`, two or more');
        stroke.points.forEach((p) => place(p, 'a point'));
        if (!(stroke.width > 0)) throw new Error(`width ${stroke.width} must be positive`);
        if (stroke.strength !== undefined && !(stroke.strength >= 0 && stroke.strength <= 1)) throw new Error(`strength ${stroke.strength} must be 0..1`);
        if (stroke.curve !== undefined && !(Number.isInteger(stroke.curve) && stroke.curve >= 1 && stroke.curve <= 32)) throw new Error(`curve ${stroke.curve} must be a whole number, 1..32`);
        return;
    }
    if (stroke.brush !== 'move' && stroke.brush !== 'inflate' && stroke.brush !== 'smooth' && stroke.brush !== 'flatten')
        throw new Error(`unknown brush ${JSON.stringify((stroke as { brush?: unknown }).brush)}; there are press, move, inflate, smooth, flatten, pinch`);
    place(stroke.at, '`at`');
    if (!(stroke.radius > 0)) throw new Error(`radius ${stroke.radius} must be positive`);
    if (stroke.brush === 'flatten') {
        if (stroke.strength !== undefined && !(stroke.strength >= 0 && stroke.strength <= 1)) throw new Error(`strength ${stroke.strength} must be 0..1`);
        if (stroke.normal !== undefined && !(Array.isArray(stroke.normal) && stroke.normal.length === 3 && stroke.normal.every(Number.isFinite) && Math.hypot(...stroke.normal) > 0))
            throw new Error('normal must be three numbers, not all zero');
        if (stroke.offset !== undefined && !Number.isFinite(stroke.offset)) throw new Error('offset must be a number');
    }
}

function applyStroke(
    mesh: PolyMesh, stroke: SculptStroke, selected: ReadonlySet<number>, view: View | null, detail: number | undefined, notes: string[], carried: readonly number[],
): PolyMesh {
    const { longest, reach, places } = needs(stroke);
    const dims = view ? 2 : 3;
    const lo = Array.from({ length: dims }, (_, k) => Math.min(...places.map((p) => p[k]!)) - reach);
    const hi = Array.from({ length: dims }, (_, k) => Math.max(...places.map((p) => p[k]!)) + reach);
    const inSelection = [...selected];
    const hit = view
        ? facesInView(mesh, inSelection, view, [lo[0]!, lo[1]!], [hi[0]!, hi[1]!])
        : inSelection.filter((f) => {
            const { min, max } = boundsOf(mesh, mesh.faces[f]!.v);
            return [0, 1, 2].every((k) => max[k as 0] >= lo[k]! && min[k as 0] <= hi[k]!);
        });
    if (hit.length === 0) throw new Error(`${stroke.brush} near ${JSON.stringify(places[0])} reaches no surface`);

    const hitSet = new Set(hit);
    // A smoothing makes nothing finer than what it is given, and has nothing to land on any finer.
    const { mesh: fine, short } = stroke.brush === 'smooth' ? { mesh, short: false } : refine(mesh, hitSet, detail ?? longest, MAX_DISPLACE_TRIANGLES);
    if (short) notes.push(`a ${stroke.brush} wanted edges of ${(detail ?? longest).toPrecision(3)} and stopped at ${MAX_DISPLACE_TRIANGLES} triangles, so it is coarser than asked`);

    // Splitting keeps the faces it left alone in their order, then those it split. A vertex a face outside the selection also uses stays put, or the surface opens.
    const held = new Uint8Array(fine.positions.length);
    const active: number[] = [];
    if (fine === mesh) {
        mesh.faces.forEach((face, f) => {
            if (hitSet.has(f)) { for (const v of face.v) active.push(v); } else if (!selected.has(f)) for (const v of face.v) held[v] = 1;
        });
    } else {
        const outside: number[] = [];
        mesh.faces.forEach((_, f) => { if (!hitSet.has(f)) outside.push(f); });
        fine.faces.forEach((face, f) => {
            if (f >= outside.length) { for (const v of face.v) active.push(v); } else if (!selected.has(outside[f]!)) for (const v of face.v) held[v] = 1;
        });
    }
    const vertices = [...new Set(active)].filter((v) => !held[v]);
    const normals = vertexNormals(fine);
    const planar = (at: Vec3): number[] => (view ? [at[view.u], at[view.v]] : [at[0], at[1], at[2]]);
    const positions: Vec3[] = [...fine.positions];
    // What rides on the worked surface moves as the worked vertex nearest it does. A split keeps every vertex where it was
    // numbered, so a carried vertex is the one it was.
    const done = (): PolyMesh => {
        if (carried.length) {
            const worked = new Set(vertices);
            const cell = Math.max(reach / 3, 1e-6);
            const key = (p: Vec3): string => `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)},${Math.floor(p[2] / cell)}`;
            const grid = new Map<string, number[]>();
            for (const v of vertices) (grid.get(key(fine.positions[v]!)) ?? grid.set(key(fine.positions[v]!), []).get(key(fine.positions[v]!))!).push(v);
            for (const c of carried) {
                if (worked.has(c) || c >= fine.positions.length) continue;
                const at = fine.positions[c]!;
                const [i, j, k] = at.map((x) => Math.floor(x / cell));
                let best = Infinity, near = -1;
                for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) {
                    for (const v of grid.get(`${i! + a},${j! + b},${k! + e}`) ?? []) {
                        const q = fine.positions[v]!;
                        const d = (q[0] - at[0]) ** 2 + (q[1] - at[1]) ** 2 + (q[2] - at[2]) ** 2;
                        if (d < best) { best = d; near = v; }
                    }
                }
                if (near < 0) continue;
                const from = fine.positions[near]!, to = positions[near]!;
                positions[c] = [at[0] + to[0] - from[0], at[1] + to[1] - from[1], at[2] + to[2] - from[2]];
            }
        }
        return { positions, faces: fine.faces };
    };

    if (stroke.brush === 'smooth') {
        const faceOf = new Set(vertices);
        const links = new Map<number, Set<number>>();
        for (const face of fine.faces) {
            for (let i = 0; i < face.v.length; i++) {
                const [a, b] = [face.v[i]!, face.v[(i + 1) % face.v.length]!];
                if (faceOf.has(a)) (links.get(a) ?? links.set(a, new Set()).get(a)!).add(b);
                if (faceOf.has(b)) (links.get(b) ?? links.set(b, new Set()).get(b)!).add(a);
            }
        }
        for (let pass = 0; pass < (stroke.passes ?? 3); pass++) {
            const moved = new Map<number, Vec3>();
            for (const v of vertices) {
                const at = positions[v]!;
                const w = 1 - Math.hypot(...planar(at).map((c, k) => c - stroke.at[k]!)) / stroke.radius;
                if (w <= 0) continue;
                const around = [...links.get(v)!];
                const mean = [0, 1, 2].map((k) => around.reduce((sum, n) => sum + positions[n]![k]!, 0) / around.length);
                const share = smooth01(w);
                moved.set(v, [at[0] + (mean[0]! - at[0]) * share, at[1] + (mean[1]! - at[1]) * share, at[2] + (mean[2]! - at[2]) * share]);
            }
            for (const [v, at] of moved) positions[v] = at;
        }
        return done();
    }

    if (stroke.brush === 'move') {
        for (const v of vertices) {
            const at = positions[v]!;
            const w = smooth01(1 - Math.hypot(...planar(at).map((c, k) => c - stroke.at[k]!)) / stroke.radius);
            if (w > 0) positions[v] = [at[0] + stroke.by[0] * w, at[1] + stroke.by[1] * w, at[2] + stroke.by[2] * w];
        }
        return done();
    }

    const seen = view ? seenFrom(fine, normals, view, vertices, Math.max(reach / 2, averageEdge(fine, vertices))) : null;
    // A view's stroke fades out as the surface turns from it. At full strength up to the rim, each vertex there is pushed sideways along a normal that swings
    // from one to the next, and the outline tears into a saw edge.
    const facing = (v: number): number => (view ? smooth01((normals[v * 3 + view.axis]! * view.sign) / RIM_FADE) : 1);
    if (stroke.brush === 'inflate') {
        for (const v of vertices) {
            if (seen && !seen[v]) continue;
            const at = positions[v]!;
            const w = smooth01(1 - Math.hypot(...planar(at).map((c, k) => c - stroke.at[k]!)) / stroke.radius) * facing(v) * (seen ? seen[v]! : 1);
            if (w > 0) {
                const push = stroke.by * w;
                positions[v] = [at[0] + normals[v * 3]! * push, at[1] + normals[v * 3 + 1]! * push, at[2] + normals[v * 3 + 2]! * push];
            }
        }
        return done();
    }

    if (stroke.brush === 'flatten') {
        // Full strength over the inner half, so the plane is a plane with an edge, and not a dent.
        const weight = (at: Vec3): number => smooth01((1 - Math.hypot(...planar(at).map((c, k) => c - stroke.at[k]!)) / stroke.radius) / 0.5);
        let total = 0;
        const centre: [number, number, number] = [0, 0, 0], facingSum: [number, number, number] = [0, 0, 0];
        for (const v of vertices) {
            if (seen && !seen[v]) continue;
            const w = weight(positions[v]!);
            if (w <= 0) continue;
            total += w;
            for (let k = 0; k < 3; k++) { centre[k] += positions[v]![k]! * w; facingSum[k] += normals[v * 3 + k]! * w; }
        }
        if (total === 0) throw new Error(`flatten at ${JSON.stringify(stroke.at)} finds no surface inside its radius`);
        for (let k = 0; k < 3; k++) centre[k] /= total;
        const given = stroke.normal ?? facingSum;
        const length = Math.hypot(...given);
        const n: Vec3 = [given[0] / length, given[1] / length, given[2] / length];
        const offset = stroke.offset ?? 0, strength = stroke.strength ?? 1;
        for (const v of vertices) {
            if (seen && !seen[v]) continue;
            const at = positions[v]!;
            const w = weight(at) * strength * facing(v);
            if (w <= 0) continue;
            const height = (at[0] - centre[0]) * n[0] + (at[1] - centre[1]) * n[1] + (at[2] - centre[2]) * n[2] - offset;
            positions[v] = [at[0] - n[0] * height * w, at[1] - n[1] * height * w, at[2] - n[2] * height * w];
        }
        return done();
    }

    if (stroke.brush === 'pinch') {
        const line = drawnLine(stroke.points, stroke.curve);
        const strength = stroke.strength ?? 0.5;
        for (const v of vertices) {
            if (seen && !seen[v]) continue;
            const at = positions[v]!;
            const here = planar(at);
            // The nearest point of the line, in the space the places are given in.
            let best = Infinity, nearest = line[0]!;
            for (let i = 1; i < line.length; i++) {
                const a = line[i - 1]!, b = line[i]!;
                let dot = 0, len2 = 0;
                for (let k = 0; k < here.length; k++) { dot += (here[k]! - a[k]!) * (b[k]! - a[k]!); len2 += (b[k]! - a[k]!) ** 2; }
                const t = len2 > 0 ? Math.max(0, Math.min(1, dot / len2)) : 0;
                const point = a.map((c, k) => c + (b[k]! - c) * t);
                const d = Math.hypot(...point.map((c, k) => c - here[k]!));
                if (d < best) { best = d; nearest = point; }
            }
            const u = best / stroke.width;
            if (u >= 1) continue;
            const share = strength * (1 - u) ** 2 * facing(v) * (seen ? seen[v]! : 1);
            // Toward the line across the surface only: a pinch gathers, it does not press in or lift out.
            const toward: [number, number, number] = view ? [0, 0, 0] : [nearest[0]! - at[0], nearest[1]! - at[1], nearest[2]! - at[2]];
            if (view) { toward[view.u] = nearest[0]! - here[0]!; toward[view.v] = nearest[1]! - here[1]!; }
            const n: Vec3 = [normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!];
            const out = toward[0] * n[0] + toward[1] * n[1] + toward[2] * n[2];
            positions[v] = [at[0] + (toward[0] - n[0] * out) * share, at[1] + (toward[1] - n[1] * out) * share, at[2] + (toward[2] - n[2] * out) * share];
        }
        return done();
    }

    const measure = lineMeasure(drawnLine(stroke.points, stroke.curve));
    const lean = stroke.lean ?? 0;
    const taper = stroke.taper ?? 0.25;
    for (const v of vertices) {
        if (seen && !seen[v]) continue;
        const at = positions[v]!;
        const n: Vec3 = [normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!];
        const hitLine = measure(planar(at), n);
        const u = hitLine.distance / (stroke.width * (1 + lean * hitLine.side));
        if (u >= 1) continue;
        const fade = taper > 0 ? smooth01(hitLine.along / taper) * smooth01((1 - hitLine.along) / taper) : 1;
        if (fade <= 0) continue;
        // A crease comes to an edge along its middle, which is what catches the light; a swell does not.
        const shape = stroke.round ? (1 - u * u) ** 2 : (1 - u) ** 2;
        const push = -stroke.depth * shape * fade * facing(v) * (seen ? seen[v]! : 1);
        positions[v] = [at[0] + n[0] * push, at[1] + n[1] * push, at[2] + n[2] * push];
    }
    return done();
}

function averageEdge(mesh: PolyMesh, vertices: readonly number[]): number {
    const wanted = new Set(vertices);
    let total = 0, count = 0;
    for (const face of mesh.faces) {
        if (!wanted.has(face.v[0]!)) continue;
        const [p, q] = [mesh.positions[face.v[0]!]!, mesh.positions[face.v[1]!]!];
        total += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        count++;
    }
    return count ? (total / count) * 2 : 0;
}

export function sculpt(mesh: PolyMesh, p: SculptParams): PolyMesh {
    if (!p.strokes?.length) throw new Error('`strokes` names nothing to do');
    if (p.detail !== undefined && !(p.detail > 0)) throw new Error(`detail ${p.detail} must be positive`);
    const view = p.from ? viewOf(p.from) : null;
    p.strokes.forEach((stroke, i) => {
        try { checkStroke(stroke, view); } catch (e) { throw new Error(`stroke ${i}: ${(e as Error).message}`); }
    });
    if (p.mirror !== undefined && p.mirror !== 'x') throw new Error(`mirror ${JSON.stringify(p.mirror)}: the only one is "x"`);
    // Which of a place's numbers is x: the first of a world place, or the view axis that is x.
    const xAt = view ? (view.u === 0 ? 0 : view.v === 0 ? 1 : -1) : 0;
    if (p.mirror && xAt < 0) throw new Error(`mirror "x" needs a view that shows x, and ${p.from} looks along it`);
    const reflect = (place: Place): Place => place.map((c, k) => (k === xAt ? -c : c));
    const strokes: { stroke: SculptStroke; index: number }[] = [];
    p.strokes.forEach((stroke, index) => {
        strokes.push({ stroke, index });
        if (!p.mirror) return;
        const places = 'points' in stroke ? stroke.points : [stroke.at];
        // A stroke on the middle is its own reflection.
        if (places.every((place) => Math.abs(place[xAt]!) < 1e-9)) return;
        const mirrored: SculptStroke = 'points' in stroke
            ? { ...stroke, points: stroke.points.map(reflect), ...(stroke.brush === 'press' && stroke.lean ? { lean: -stroke.lean } : {}) }
            : stroke.brush === 'move' ? { ...stroke, at: reflect(stroke.at), by: [-stroke.by[0], stroke.by[1], stroke.by[2]] }
            : stroke.brush === 'flatten' && stroke.normal ? { ...stroke, at: reflect(stroke.at), normal: [-stroke.normal[0], stroke.normal[1], stroke.normal[2]] }
            : { ...stroke, at: reflect(stroke.at) };
        strokes.push({ stroke: mirrored, index });
    });
    const selector = p.faces ?? 'all';
    let current = mesh;
    const notes: string[] = [];
    if (selectFaces(current, selector).length === 0) throw new Error(`\`faces\` ${JSON.stringify(selector)} matched no face`);
    if (p.carry !== undefined && selectFaces(current, p.carry).length === 0) throw new Error(`\`carry\` ${JSON.stringify(p.carry)} matched no face`);
    strokes.forEach(({ stroke, index }) => {
        // Asked again each time, as a stroke splits and reorders the faces and a selector asks by what a face is.
        const selected = new Set(selectFaces(current, selector));
        const carried = p.carry === undefined ? [] : [...new Set(selectFaces(current, p.carry).filter((f) => !selected.has(f)).flatMap((f) => current.faces[f]!.v))];
        try {
            current = applyStroke(current, stroke, selected, view, p.detail, notes, carried);
        } catch (e) {
            throw new Error(`stroke ${index}: ${(e as Error).message}`);
        }
    });
    const out = compact(current);
    return notes.length ? { ...out, notes } : out;
}
