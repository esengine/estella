// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  pieceAtlas.ts — a fractured model's piece, where the whole reads maps laid out in an atlas.
 *
 *        A model with a normal bake (or an atlas of its own) is drawn from maps whose texels were laid out for its
 *        surface: each vertex of the whole says where in them it is. A piece cut from it is drawn with the same
 *        material, so its skin has to say the same thing, and a vertex the cut made on an edge of the skin lies
 *        between the whole's: it reads what they read, weighed by where it is. A cut face is the inside of the
 *        thing, which no map was laid out for. It reads the one texel of the skin nearest it, so it is one flat
 *        colour of that stone, shaded by the way it faces, and is tinted by its own colour over the skin's.
 */
import { MeshChannel, MeshChannelType, type MeshData } from '../../../sdk/src/asset/meshFormat';
import { cross, dot, normalize, sub, type PolyMesh, type Vec3 } from './polyMesh';

type Triangle = readonly [number, number, number];

const barycentric = (p: Vec3, a: Vec3, b: Vec3, c: Vec3): [number, number, number] => {
    const [v0, v1, v2] = [sub(b, a), sub(c, a), sub(p, a)];
    const [d00, d01, d11, d20, d21] = [dot(v0, v0), dot(v0, v1), dot(v1, v1), dot(v2, v0), dot(v2, v1)];
    const denom = d00 * d11 - d01 * d01;
    if (Math.abs(denom) < 1e-20) return [1, 0, 0];
    const v = (d11 * d20 - d01 * d21) / denom, w = (d00 * d21 - d01 * d20) / denom;
    return [1 - v - w, v, w];
};

/**
 * The mesh of one piece in the whole's own vertex layout, or null where the whole's triangles are not the ones its
 * faces were cut from (then nothing here can be trusted and the caller keeps the piece as it would have been).
 *
 * @param piece       the piece about its own middle, its skin faces naming the face of the whole they were cut from
 * @param center      that middle, in the whole
 * @param triangles   the piece's triangles, face by face
 * @param whole       the whole as it is drawn
 * @param wholePoly   the whole before it was laid out, and `wholeTriangles` its triangles face by face, in the order `whole` holds them
 * @param whitened    the whole's colour is in a map and its vertices are white: a cut face is tinted by its colour over the skin's
 */
export function pieceInAtlas(
    piece: PolyMesh, center: Vec3, triangles: readonly Triangle[][], whole: MeshData,
    wholePoly: PolyMesh, wholeTriangles: readonly Triangle[][], whitened: boolean,
): MeshData | null {
    const stride = whole.vertexStride;
    const from = new DataView(whole.vertices.buffer, whole.vertices.byteOffset, whole.vertices.byteLength);
    const channel = (semantic: number) => whole.channels.find((c) => c.semantic === semantic);
    const [posAt, normalAt, colorAt, tangentAt] = [channel(MeshChannel.Position)!.offset, channel(MeshChannel.Normal)?.offset, channel(MeshChannel.Color)?.offset, channel(MeshChannel.Tangent)?.offset];
    const wholeAt = (vertex: number): Vec3 => [0, 1, 2].map((k) => from.getFloat32(vertex * stride + posAt + k * 4, true)) as unknown as Vec3;

    // Where each face of the whole begins among its triangles, checked against the surface it was laid out from.
    const starts: number[] = [];
    let count = 0;
    for (const tris of wholeTriangles) { starts.push(count); count += tris.length; }
    if (count * 3 !== whole.indices.length) return null;
    for (let f = 0; f < wholeTriangles.length; f += Math.max(1, Math.floor(wholeTriangles.length / 64))) {
        const first = wholeTriangles[f]![0];
        if (!first) continue;
        const [held, was] = [wholeAt(whole.indices[starts[f]! * 3]!), wholePoly.positions[first[0]]!];
        if (Math.hypot(held[0] - was[0], held[1] - was[1], held[2] - was[2]) > 1e-4) return null;
    }

    const records: Uint8Array[] = [], indices: number[] = [], seen = new Map<string, number>();
    const emit = (record: Uint8Array): void => {
        const key = String.fromCharCode(...record);
        let at = seen.get(key);
        if (at === undefined) { at = records.length; seen.set(key, at); records.push(record); }
        indices.push(at);
    };
    const put = (record: Uint8Array, at: number, values: readonly number[]): void => {
        const view = new DataView(record.buffer);
        values.forEach((value, k) => view.setFloat32(at + k * 4, value, true));
    };

    /** What a point of the skin reads: every channel of the whole's three vertices round it, weighed by where it lies among them. */
    const skinAt = (p: Vec3, face: number): Uint8Array => {
        let best: { corners: Triangle; weights: [number, number, number] } | null = null, least = Infinity;
        wholeTriangles[face]!.forEach((_, t) => {
            const corners = [0, 1, 2].map((k) => whole.indices[(starts[face]! + t) * 3 + k]!) as unknown as Triangle;
            const weights = barycentric(p, wholeAt(corners[0]), wholeAt(corners[1]), wholeAt(corners[2]));
            const outside = Math.max(0, -Math.min(...weights));
            if (outside < least) { least = outside; best = { corners, weights }; }
        });
        const record = new Uint8Array(stride), view = new DataView(record.buffer);
        const { corners, weights } = best!;
        const clamped = weights.map((w) => Math.max(0, w)), sum = clamped[0]! + clamped[1]! + clamped[2]! || 1;
        const share = clamped.map((w) => w / sum);
        for (const c of whole.channels) {
            for (let k = 0; k < c.components; k++) {
                if (c.type === MeshChannelType.Float32) {
                    view.setFloat32(c.offset + k * 4, corners.reduce((total, vertex, i) => total + share[i]! * from.getFloat32(vertex * stride + c.offset + k * 4, true), 0), true);
                } else if (c.type === MeshChannelType.UNorm8) {
                    view.setUint8(c.offset + k, Math.round(corners.reduce((total, vertex, i) => total + share[i]! * from.getUint8(vertex * stride + c.offset + k), 0)));
                } else {
                    // Whole numbers name things: taken from the corner it lies nearest.
                    const nearest = corners[share.indexOf(Math.max(...share))]!, bytes = c.type === MeshChannelType.UInt8 ? 1 : 2;
                    record.set(whole.vertices.subarray(nearest * stride + c.offset + k * bytes, nearest * stride + c.offset + (k + 1) * bytes), c.offset + k * bytes);
                }
            }
        }
        // The frame a normal map is read in is three directions of length one, and the handedness the nearest corner has.
        if (normalAt !== undefined) put(record, normalAt, normalize([0, 1, 2].map((k) => view.getFloat32(normalAt + k * 4, true)) as unknown as Vec3));
        if (tangentAt !== undefined) {
            put(record, tangentAt, normalize([0, 1, 2].map((k) => view.getFloat32(tangentAt + k * 4, true)) as unknown as Vec3));
            view.setFloat32(tangentAt + 12, from.getFloat32(corners[share.indexOf(Math.max(...share))]! * stride + tangentAt + 12, true), true);
        }
        return record;
    };

    const skin: { at: Vec3; record: Uint8Array; tone: readonly number[] }[] = [];
    const inside: { face: number; tri: Triangle }[] = [];
    piece.faces.forEach((face, f) => {
        for (const tri of triangles[f]!) {
            if (face.from === undefined || !wholeTriangles[face.from]?.length) { inside.push({ face: f, tri }); continue; }
            for (const v of tri) {
                const here = piece.positions[v]!;
                const record = skinAt([here[0] + center[0], here[1] + center[1], here[2] + center[2]], face.from);
                put(record, posAt, here);
                skin.push({ at: here, record, tone: wholePoly.faces[face.from]!.color ?? [1, 1, 1, 1] });
                emit(record);
            }
        }
    });

    // A piece from the middle of the thing has no skin of its own: it reads the whole's vertex nearest it.
    const nearestOfWhole = (p: Vec3): { record: Uint8Array; tone: readonly number[] } => {
        let best = 0, least = Infinity;
        for (let v = 0; v < whole.vertexCount; v++) {
            const q = wholeAt(v), far = (q[0] - p[0] - center[0]) ** 2 + (q[1] - p[1] - center[1]) ** 2 + (q[2] - p[2] - center[2]) ** 2;
            if (far < least) { least = far; best = v; }
        }
        return { record: whole.vertices.slice(best * stride, (best + 1) * stride), tone: [1, 1, 1, 1] };
    };
    for (const { face, tri } of inside) {
        const [a, b, c] = [piece.positions[tri[0]]!, piece.positions[tri[1]]!, piece.positions[tri[2]]!];
        const middle: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
        let near: { record: Uint8Array; tone: readonly number[] } | null = null, least = Infinity;
        for (const s of skin) {
            const far = (s.at[0] - middle[0]) ** 2 + (s.at[1] - middle[1]) ** 2 + (s.at[2] - middle[2]) ** 2;
            if (far < least) { least = far; near = s; }
        }
        near ??= nearestOfWhole(middle);
        const normal = normalize(cross(sub(b, a), sub(c, a)));
        const along = normalize(cross(normal, Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
        const own = piece.faces[face]!.color ?? [1, 1, 1, 1];
        for (const v of tri) {
            const record = near.record.slice();
            put(record, posAt, piece.positions[v]!);
            if (normalAt !== undefined) put(record, normalAt, normal);
            if (tangentAt !== undefined) put(record, tangentAt, [...along, 1]);
            if (colorAt !== undefined) {
                for (let k = 0; k < 4; k++) {
                    const tint = k === 3 ? 1 : whitened ? Math.min(1, own[k]! / Math.max(1e-4, near.tone[k] ?? 1)) : own[k]!;
                    record[colorAt + k] = Math.round(Math.max(0, Math.min(1, tint)) * 255);
                }
            }
            emit(record);
        }
    }

    const vertices = new Uint8Array(records.length * stride);
    records.forEach((record, i) => vertices.set(record, i * stride));
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const p of piece.positions) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k]!, p[k]!); max[k] = Math.max(max[k]!, p[k]!); }
    return { channels: whole.channels, vertexStride: stride, vertexCount: records.length, vertices, indices: new Uint32Array(indices), aabbMin: min, aabbMax: max };
}
