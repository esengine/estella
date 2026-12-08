// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  faceShadow.ts — a face's shadow as a picture, worked out from the head's own shape (the Toon shader's `u_faceMap`
 *        with `u_faceSides` 1).
 *
 *        A drawn face is not shaded by its skin's every dip: its light side is one clean shape that grows as the lamp comes
 *        round. So each place is taken to face the way it lies from the middle of the head, and is lit until the lamp passes
 *        behind that, or until the nose or a brow stands between. Red is how far round from the front a lamp on the +X side
 *        may go (0 ahead, 1 behind), green the same for the other side, blue how much of the place is face at all.
 */
import type { BaseMesh } from './makehumanData';
import { padTexels } from './skinTexels';

/** How finely the half circle round the head is asked. */
const TURNS = 36;
/** The lamp stands this high while its way round is asked: level, a nose would cast no shadow down the cheek. */
const LIFT = (25 * Math.PI) / 180;
/** How many times each place is evened with its neighbours. */
const SMOOTHING = 4;

type V3 = [number, number, number];

function hits(o: V3, d: V3, a: V3, b: V3, c: V3): boolean {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2], e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) return false;
    const tx = o[0] - a[0], ty = o[1] - a[1], tz = o[2] - a[2];
    const u = (tx * px + ty * py + tz * pz) / det;
    if (u < 0 || u > 1) return false;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
    if (v < 0 || u + v > 1) return false;
    return (e2x * qx + e2y * qy + e2z * qz) / det > 0.002;
}

/** The picture, square and @p size a side, laid out as the template maps its skin. @p face is the front of the face as vertices. */
export function faceShadowMap(base: BaseMesh, positions: Float32Array, face: readonly number[], size = 1024): { size: number; rgba: Uint8Array } {
    const inFace = new Set(face);
    const at = (v: number): V3 => [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
    const faces = base.faces.filter((f) => f.group === 'body' && f.v.every((v) => inFace.has(v)));
    const occluders: [number, number, number][] = [];
    for (const f of faces) for (let k = 1; k + 1 < f.v.length; k++) occluders.push([f.v[0]!, f.v[k]!, f.v[k + 1]!]);

    // The middle of the head, as the face's own width and depth say: the back of its farthest vertex, not the neck.
    let minZ = Infinity, maxZ = -Infinity, midY = 0;
    for (const v of face) { const p = at(v); minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]); midY += p[1]; }
    midY /= face.length || 1;
    const centre: V3 = [0, midY, minZ + (maxZ - minZ) * 0.15];

    // A vertex on the face's edge is not face, one inside it only partly, so the picture hands over to the normals without a seam.
    const edge = new Set<number>(), beside = new Map<number, Set<number>>();
    for (const f of base.faces) {
        if (f.group !== 'body') continue;
        const whole = f.v.every((v) => inFace.has(v));
        f.v.forEach((v, i) => {
            if (!whole) edge.add(v);
            const next = f.v[(i + 1) % f.v.length]!;
            (beside.get(v) ?? beside.set(v, new Set()).get(v)!).add(next);
            (beside.get(next) ?? beside.set(next, new Set()).get(next)!).add(v);
        });
    }
    const near = new Set<number>();
    for (const v of edge) for (const n of beside.get(v) ?? []) if (!edge.has(n)) near.add(n);

    const values = new Map<number, V3>();
    for (const vertex of new Set(faces.flatMap((f) => f.v))) {
        const p = at(vertex);
        const out: V3 = [p[0] - centre[0], 0, p[2] - centre[2]];
        const long = Math.hypot(out[0], out[2]) || 1;
        const n: V3 = [out[0] / long, 0, out[2] / long];
        const from: V3 = [p[0] + n[0] * 0.001, p[1], p[2] + n[2] * 0.001];
        const around = occluders.filter((t) => !t.includes(vertex));
        const until = (side: 1 | -1): number => {
            for (let i = 0; i <= TURNS; i++) {
                const turn = (i / TURNS) * Math.PI;
                const d: V3 = [side * Math.sin(turn) * Math.cos(LIFT), Math.sin(LIFT), Math.cos(turn) * Math.cos(LIFT)];
                if (n[0] * d[0] + n[2] * d[2] <= 0 || around.some((t) => hits(from, d, at(t[0]), at(t[1]), at(t[2])))) return i / TURNS;
            }
            return 1;
        };
        values.set(vertex, [until(1), until(-1), edge.has(vertex) ? 0 : near.has(vertex) ? 0.5 : 1]);
    }

    // Asked vertex by vertex, what stands between answers in jumps: evened with the neighbours, a shadow is one shape and not patches.
    for (let pass = 0; pass < SMOOTHING; pass++) {
        const was = new Map(values);
        for (const [vertex, own] of was) {
            const around = [...(beside.get(vertex) ?? [])].flatMap((n) => was.get(n) ?? []);
            if (around.length === 0) continue;
            let plus = 0, minus = 0;
            for (let i = 0; i < around.length; i += 3) { plus += around[i]!; minus += around[i + 1]!; }
            const count = around.length / 3;
            values.set(vertex, [(own[0] + plus / count) / 2, (own[1] + minus / count) / 2, own[2]]);
        }
    }

    const rgba = new Uint8Array(size * size * 4);
    const used = new Uint8Array(size * size);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    for (const f of faces) {
        if (f.uv.length !== f.v.length) continue;
        for (let k = 1; k + 1 < f.v.length; k++) {
            const tri = [0, k, k + 1];
            const u = tri.map((c) => base.uvs[f.uv[c]! * 2]! * size), v = tri.map((c) => (1 - base.uvs[f.uv[c]! * 2 + 1]!) * size);
            const area = (u[1]! - u[0]!) * (v[2]! - v[0]!) - (u[2]! - u[0]!) * (v[1]! - v[0]!);
            if (Math.abs(area) < 1e-9) continue;
            const x0 = Math.max(0, Math.floor(Math.min(...u))), x1 = Math.min(size - 1, Math.ceil(Math.max(...u)));
            const y0 = Math.max(0, Math.floor(Math.min(...v))), y1 = Math.min(size - 1, Math.ceil(Math.max(...v)));
            const corner = tri.map((c) => values.get(f.v[c]!)!);
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const cx = x + 0.5, cy = y + 0.5;
                    const w0 = ((u[1]! - cx) * (v[2]! - cy) - (u[2]! - cx) * (v[1]! - cy)) / area;
                    const w1 = ((u[2]! - cx) * (v[0]! - cy) - (u[0]! - cx) * (v[2]! - cy)) / area;
                    const w2 = 1 - w0 - w1;
                    if (w0 < 0 || w1 < 0 || w2 < 0) continue;
                    const o = (y * size + x) * 4;
                    for (let c = 0; c < 3; c++) rgba[o + c] = Math.round(255 * (w0 * corner[0]![c]! + w1 * corner[1]![c]! + w2 * corner[2]![c]!));
                    used[y * size + x] = 1;
                }
            }
        }
    }
    padTexels(rgba, used, size, 4);
    return { size, rgba };
}
