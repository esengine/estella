// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  faceRefine.ts — a face moved past what its sliders can say, to where pictures have it.
 *
 *        Sliders put a face's features about where a picture has them and leave the face a slider face: the turn of a
 *        cheek, the line of a jaw, the shape between two marked points are the template's still. This moves the
 *        template's own vertices the rest of the way. Each marked point asks its vertex to fall where the picture has
 *        it, each point along the face's outline asks the same of whichever vertex is the outline there, and everything
 *        between follows as a thin plate bends: smoothly, with no crease at a point that was pulled.
 *
 *        A picture says nothing of depth along its own line of sight, and what it does not say stays as it was. The
 *        result is offsets for a person's shape (personShape.ts), which is what makes it this person's and not a slider's.
 */
import { FACE_LANDMARKS, FACE_LANDMARK_TRUST, fitFace, pictureRows, type FaceCamera, type FaceView } from './faceFit';
import { FACE_MESH_MAP } from './faceMeshMap';
import type { MakeHumanData } from './makehumanData';

export interface RefineView extends FaceView {
    /** Points along the edge of the face in this picture, in pixels: the far cheek, the jaw, the chin. Not the hair, not an ear. */
    outline?: readonly (readonly [number, number])[];
    /**
     * A detected face mesh for this picture, in pixels, in the detector's order (faceMeshMap.ts): hundreds of points where
     * `landmarks` are tens, each asking the place on the skin it is to be seen there. Points past the mesh's own are ignored.
     */
    mesh?: readonly (readonly [number, number])[];
    /** How much this picture counts beside the others. Default 1; a small or doubtful one less. */
    weight?: number;
}

export interface RefineOptions {
    /** The template vertices that may move: the head's skin. */
    region: readonly number[];
    /** The template vertices that can be the face's outline: its front skin, without the scalp and the ears. */
    outline?: readonly number[];
    /** How much the surface resists bending: more follows the marks less and stays smoother. Default 1. */
    stiffness?: number;
    /** Times the cameras and the outline are found again on the moved face. Default 4. */
    rounds?: number;
    /** Both sides move alike. Default true. */
    symmetric?: boolean;
}

export interface RefineResult {
    offsets: { indices: number[]; deltas: number[] };
    cameras: FaceCamera[];
    /** How far the marked points were from the picture's, root mean square in millimetres, for each view: before, and after. */
    before: number[];
    after: number[];
}

const RAD = Math.PI / 180;

/** A place on the skin, as template vertices and the share of each, asked to be seen at `target`. */
interface Ask { vertices: readonly number[]; shares: readonly number[]; rows: number[]; target: [number, number]; weight: number }

export function refineFace(data: MakeHumanData, positions: Float32Array, views: readonly RefineView[], options: RefineOptions): RefineResult {
    if (views.length === 0) throw new Error('refining a face needs at least one picture');
    if (options.region.length === 0) throw new Error('`region` names no vertex to move');
    const stiffness = options.stiffness ?? 1, rounds = options.rounds ?? 4, symmetric = options.symmetric ?? true;
    if (!(stiffness > 0)) throw new Error(`stiffness ${stiffness} must be positive`);
    const base = data.base();
    const count = positions.length / 3;
    const inRegion = new Uint8Array(count);
    for (const v of options.region) { if (!(v >= 0 && v < count)) throw new Error(`the template has no vertex ${v}`); inRegion[v] = 1; }

    // Who is next to whom on the skin.
    const near: number[][] = Array.from({ length: count }, () => []);
    for (const face of base.faces) {
        if (face.group !== 'body') continue;
        for (let i = 0; i < face.v.length; i++) {
            const a = face.v[i]!, b = face.v[(i + 1) % face.v.length]!;
            if (!near[a]!.includes(b)) near[a]!.push(b);
            if (!near[b]!.includes(a)) near[b]!.push(a);
        }
    }
    // One unknown per vertex, or per pair across the middle: found on the template as it is made, which is even.
    const slot = new Int32Array(count).fill(-1), sign = new Float64Array(count).fill(1);
    let unknowns = 0;
    if (symmetric) {
        const key = (x: number, y: number, z: number): string => `${Math.round(x * 2e4)},${Math.round(y * 2e4)},${Math.round(z * 2e4)}`;
        const at = new Map<string, number>();
        for (const v of options.region) at.set(key(base.positions[v * 3]!, base.positions[v * 3 + 1]!, base.positions[v * 3 + 2]!), v);
        for (const v of options.region) {
            if (slot[v]! >= 0) continue;
            const x = base.positions[v * 3]!;
            if (Math.abs(x) < 1e-5) { slot[v] = unknowns++; sign[v] = 0; continue; }
            const twin = at.get(key(-x, base.positions[v * 3 + 1]!, base.positions[v * 3 + 2]!));
            slot[v] = unknowns++;
            sign[v] = 1;
            if (twin !== undefined && twin !== v && slot[twin]! < 0) { slot[twin] = slot[v]!; sign[twin] = -1; }
        }
    } else for (const v of options.region) slot[v] = unknowns++;

    const moved = new Float64Array(count * 3);
    const current = (): Float32Array => {
        const out = Float32Array.from(positions);
        for (const v of options.region) for (let k = 0; k < 3; k++) out[v * 3 + k] = out[v * 3 + k]! + moved[v * 3 + k]!;
        return out;
    };
    const camerasOf = (shape: Float32Array): FaceCamera[] => fitFace(data, shape, views, { groups: [] }).cameras;
    const errorOf = (shape: Float32Array, cameras: readonly FaceCamera[]): number[] => views.map((view, i) => {
        const c = cameras[i]!, m = pictureRows(c.yaw * RAD, c.pitch * RAD, c.roll * RAD);
        let sum = 0, n = 0;
        for (const [name, q] of Object.entries(view.landmarks)) {
            const v = FACE_LANDMARKS[name]! * 3;
            const x = c.scale * (m[0]! * shape[v]! + m[1]! * shape[v + 1]! + m[2]! * shape[v + 2]!) + c.offset[0] - q[0];
            const y = c.scale * (m[3]! * shape[v]! + m[4]! * shape[v + 1]! + m[5]! * shape[v + 2]!) + c.offset[1] - q[1];
            sum += (x * x + y * y) / (c.scale * c.scale); n++;
        }
        return Math.sqrt(sum / Math.max(1, n)) * 1000;
    });

    let cameras = camerasOf(positions);
    const before = errorOf(positions, cameras);
    const d = new Float64Array(count * 3), g = new Float64Array(count * 3), bend = new Float64Array(count * 3);
    for (let round = 0; round < rounds; round++) {
        const shape = current();
        if (round > 0) cameras = camerasOf(shape);
        // What each picture asks, as a vertex and where it should be seen, in metres in that picture's plane.
        const asks: Ask[] = [];
        views.forEach((view, i) => {
            const c = cameras[i]!, rows = pictureRows(c.yaw * RAD, c.pitch * RAD, c.roll * RAD), weight = view.weight ?? 1;
            const seen = (v: number): [number, number] => [
                c.scale * (rows[0]! * shape[v * 3]! + rows[1]! * shape[v * 3 + 1]! + rows[2]! * shape[v * 3 + 2]!) + c.offset[0],
                c.scale * (rows[3]! * shape[v * 3]! + rows[4]! * shape[v * 3 + 1]! + rows[5]! * shape[v * 3 + 2]!) + c.offset[1],
            ];
            const askAt = (vertices: readonly number[], shares: readonly number[], q: readonly [number, number], w: number): void => {
                if (vertices.some((v) => !inRegion[v])) return;
                // Measured from the place before any round moved it: each round solves for the whole move, not for a step added to the last.
                let x0 = 0, y0 = 0, z0 = 0;
                vertices.forEach((v, k) => { x0 += positions[v * 3]! * shares[k]!; y0 += positions[v * 3 + 1]! * shares[k]!; z0 += positions[v * 3 + 2]! * shares[k]!; });
                asks.push({ vertices, shares, rows, weight: w * weight, target: [
                    (q[0] - c.offset[0]) / c.scale - (rows[0]! * x0 + rows[1]! * y0 + rows[2]! * z0),
                    (q[1] - c.offset[1]) / c.scale - (rows[3]! * x0 + rows[4]! * y0 + rows[5]! * z0),
                ] });
            };
            const ask = (v: number, q: readonly [number, number], w: number): void => askAt([v], [1], q, w);
            if (view.mesh) {
                // The way the camera looks, in the body's own space: a place turned away from it is one the detector guessed at.
                const toward = [rows[1]! * -rows[5]! - rows[2]! * -rows[4]!, rows[2]! * -rows[3]! - rows[0]! * -rows[5]!, rows[0]! * -rows[4]! - rows[1]! * -rows[3]!];
                FACE_MESH_MAP.forEach((place, i) => {
                    const q = view.mesh![i];
                    if (!q) return;
                    const [a, b, e] = [place[0] * 3, place[1] * 3, place[2] * 3];
                    const ux = shape[b]! - shape[a]!, uy = shape[b + 1]! - shape[a + 1]!, uz = shape[b + 2]! - shape[a + 2]!;
                    const vx = shape[e]! - shape[a]!, vy = shape[e + 1]! - shape[a + 1]!, vz = shape[e + 2]! - shape[a + 2]!;
                    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
                    const facing = (nx * toward[0]! + ny * toward[1]! + nz * toward[2]!) / (Math.hypot(nx, ny, nz) || 1);
                    const seenWell = Math.min(1, Math.max(0, facing / 0.35));
                    // Turned from the camera to the side, a place is one the detector guessed at. Turned from it downward or upward
                    // (under the chin, over the brow) it is at an edge the picture shows plainly, and the detector puts it there well.
                    const across = nx * rows[0]! + ny * rows[1]! + nz * rows[2]!, down = nx * rows[3]! + ny * rows[4]! + nz * rows[5]!;
                    const plain = Math.abs(down) > Math.abs(across) ? Math.max(seenWell, 0.7) : seenWell;
                    askAt([place[0], place[1], place[2]], [place[3], place[4], place[5]], q, 0.5 * (0.15 + 0.85 * plain));
                });
            }
            for (const [name, q] of Object.entries(view.landmarks)) ask(FACE_LANDMARKS[name]!, q, FACE_LANDMARK_TRUST[name] ?? 1);
            if (view.outline && view.outline.length > 0 && options.outline && options.outline.length > 0) {
                // The outline is whichever vertex stands furthest out from the middle of the face, the way each marked point lies.
                const drawn = options.outline.map((v) => seen(v));
                let cx = 0, cy = 0;
                for (const p of drawn) { cx += p[0]; cy += p[1]; }
                cx /= drawn.length; cy /= drawn.length;
                const turn = drawn.map((p) => Math.atan2(p[1] - cy, p[0] - cx)), reach = drawn.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
                for (const q of view.outline) {
                    const want = Math.atan2(q[1] - cy, q[0] - cx);
                    let best = -1;
                    for (let k = 0; k < drawn.length; k++) {
                        let off = Math.abs(turn[k]! - want);
                        if (off > Math.PI) off = 2 * Math.PI - off;
                        if (off < 0.05 && (best < 0 || reach[k]! > reach[best]!)) best = k;
                    }
                    // A point far from any outline is not this face's edge: hair over a cheek, a collar.
                    if (best >= 0 && Math.hypot(drawn[best]![0] - q[0], drawn[best]![1] - q[1]) / c.scale < 0.02) ask(options.outline[best]!, q, 0.7);
                }
            }
        });

        // Least squares: the asks, a plate's resistance to bending, and a little against moving at all. Solved by conjugate gradients.
        const spread = (u: Float64Array): void => {
            for (const v of options.region) {
                const k = slot[v]! * 3;
                d[v * 3] = u[k]! * sign[v]!;
                d[v * 3 + 1] = u[k + 1]!;
                d[v * 3 + 2] = u[k + 2]!;
            }
        };
        const gather = (out: Float64Array): void => {
            out.fill(0);
            for (const v of options.region) {
                const k = slot[v]! * 3;
                out[k] = out[k]! + g[v * 3]! * sign[v]!;
                out[k + 1] = out[k + 1]! + g[v * 3 + 1]!;
                out[k + 2] = out[k + 2]! + g[v * 3 + 2]!;
            }
        };
        const lambda = stiffness * 6, sheet = stiffness * 0.05, mu = 1e-3;
        const apply = (u: Float64Array, out: Float64Array): void => {
            spread(u);
            for (const v of options.region) for (let k = 0; k < 3; k++) g[v * 3 + k] = mu * d[v * 3 + k]!;
            for (const a of asks) {
                const w = a.weight * a.weight;
                let mx = 0, my = 0, mz = 0;
                a.vertices.forEach((v, k) => { mx += d[v * 3]! * a.shares[k]!; my += d[v * 3 + 1]! * a.shares[k]!; mz += d[v * 3 + 2]! * a.shares[k]!; });
                const sx = a.rows[0]! * mx + a.rows[1]! * my + a.rows[2]! * mz, sy = a.rows[3]! * mx + a.rows[4]! * my + a.rows[5]! * mz;
                a.vertices.forEach((v, i) => { for (let k = 0; k < 3; k++) g[v * 3 + k] = g[v * 3 + k]! + w * a.shares[i]! * (a.rows[k]! * sx + a.rows[3 + k]! * sy); });
            }
            // How far each vertex is from the middle of its neighbours, and that again: a plate, not a membrane.
            for (const v of options.region) {
                const ring = near[v]!;
                for (let k = 0; k < 3; k++) {
                    let sum = 0;
                    for (const j of ring) if (inRegion[j]) sum += d[j * 3 + k]!;
                    bend[v * 3 + k] = d[v * 3 + k]! - sum / ring.length;
                }
            }
            for (const v of options.region) {
                for (let k = 0; k < 3; k++) {
                    let sum = 0;
                    for (const j of near[v]!) if (inRegion[j]) sum += bend[j * 3 + k]! / near[j]!.length;
                    g[v * 3 + k] = g[v * 3 + k]! + lambda * (bend[v * 3 + k]! - sum);
                }
            }
            // And a little as a sheet that pulls flat. A plate alone carries a slope on for ever where nothing is asked, and the
            // inside of the mouth hangs off the lips with nothing asked of it: it would swing out through the face.
            for (const v of options.region) {
                for (const j of near[v]!) {
                    if (!inRegion[j]) continue;
                    for (let k = 0; k < 3; k++) g[v * 3 + k] = g[v * 3 + k]! + sheet * (d[v * 3 + k]! - d[j * 3 + k]!);
                }
            }
            gather(out);
        };
        const rhs = new Float64Array(unknowns * 3);
        g.fill(0);
        for (const a of asks) {
            const w = a.weight * a.weight;
            a.vertices.forEach((v, i) => {
                for (let k = 0; k < 3; k++) g[v * 3 + k] = g[v * 3 + k]! + w * a.shares[i]! * (a.rows[k]! * a.target[0] + a.rows[3 + k]! * a.target[1]);
            });
        }
        gather(rhs);
        const u = new Float64Array(unknowns * 3), r = Float64Array.from(rhs), p = Float64Array.from(rhs), ap = new Float64Array(unknowns * 3);
        let rr = 0;
        for (let i = 0; i < r.length; i++) rr += r[i]! * r[i]!;
        const stop = rr * 1e-10;
        for (let it = 0; it < 600 && rr > stop; it++) {
            apply(p, ap);
            let pap = 0;
            for (let i = 0; i < p.length; i++) pap += p[i]! * ap[i]!;
            if (!(pap > 0)) break;
            const alpha = rr / pap;
            let next = 0;
            for (let i = 0; i < u.length; i++) { u[i] = u[i]! + alpha * p[i]!; r[i] = r[i]! - alpha * ap[i]!; next += r[i]! * r[i]!; }
            const beta = next / rr;
            for (let i = 0; i < p.length; i++) p[i] = r[i]! + beta * p[i]!;
            rr = next;
        }
        spread(u);
        moved.set(d);
    }

    // What rides in the skin goes with it, each as the one thing it is: an eye moves with its lids and stays a ball, teeth with the
    // mouth and stay teeth. Each takes the mean of what the skin nearest its points did.
    const skin = options.region.filter((v) => moved[v * 3] !== 0 || moved[v * 3 + 1] !== 0 || moved[v * 3 + 2] !== 0);
    const indices: number[] = [], deltas: number[] = [];
    for (const v of skin) { indices.push(v); deltas.push(moved[v * 3]!, moved[v * 3 + 1]!, moved[v * 3 + 2]!); }
    for (const [name, vertices] of base.groups) {
        if (!name.startsWith('helper-') || !/eye|teeth|tongue/.test(name)) continue;
        const sum = [0, 0, 0];
        let total = 0;
        for (const v of vertices) {
            let nearest = -1, best = 0.02;
            for (const s of skin) {
                const far = Math.hypot(positions[s * 3]! - positions[v * 3]!, positions[s * 3 + 1]! - positions[v * 3 + 1]!, positions[s * 3 + 2]! - positions[v * 3 + 2]!);
                if (far < best) { best = far; nearest = s; }
            }
            if (nearest < 0) continue;
            for (let k = 0; k < 3; k++) sum[k] = sum[k]! + moved[nearest * 3 + k]!;
            total++;
        }
        if (total === 0) continue;
        for (const v of vertices) { indices.push(v); deltas.push(sum[0]! / total, sum[1]! / total, sum[2]! / total); }
    }
    const shaped = Float32Array.from(positions);
    indices.forEach((v, i) => { for (let k = 0; k < 3; k++) shaped[v * 3 + k] = shaped[v * 3 + k]! + deltas[i * 3 + k]!; });
    cameras = camerasOf(shaped);
    return { offsets: { indices, deltas }, cameras, before, after: errorOf(shaped, cameras) };
}
