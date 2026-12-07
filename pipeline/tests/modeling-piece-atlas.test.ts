// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * A piece of a fractured model is drawn with the whole's material. Where that material reads maps laid out for the
 * whole (a normal bake), the piece has to say where in them it is: its skin reads what the whole reads there, and a
 * face the cut made, which no map was laid out for, reads one texel of the skin beside it.
 */
import { describe, expect, it } from 'vitest';
import { bakeModel, prepareModeling } from '../src/modeling';
import { MeshChannel, type MeshData } from '../../sdk/src/asset/meshFormat';
import { createRequire } from 'node:module';

const read = (mesh: MeshData, semantic: number, vertex: number): number[] => {
    const c = mesh.channels.find((ch) => ch.semantic === semantic)!;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
    return Array.from({ length: c.components }, (_, k) => (semantic === MeshChannel.Color ? view.getUint8(vertex * mesh.vertexStride + c.offset + k) : view.getFloat32(vertex * mesh.vertexStride + c.offset + k * 4, true)));
};
const near = (a: readonly number[], b: readonly number[], by = 1e-4): boolean => a.every((v, k) => Math.abs(v - b[k]!) <= by);

describe('a piece of a model that reads baked maps', () => {
    const source = {
        version: 1, normalBake: { from: 'dense', size: 64, color: true },
        steps: [{ id: 'dense', op: 'box', size: [2, 1, 2], color: [0.5, 0.4, 0.3], tag: 'block' }, { op: 'decimate', from: 'dense', ratio: 1 }, { op: 'fracture', pieces: 5, seed: 3, color: [0.25, 0.2, 0.15] }],
    };

    it('has the whole\'s vertex layout, reads the whole\'s texels on its skin and one texel of them on each cut face', async () => {
        await prepareModeling(createRequire(import.meta.url).resolve('manifold-3d/manifold.wasm'));
        const baked = bakeModel(source as never);
        const whole = baked.data;
        expect(baked.shards!.length).toBeGreaterThanOrEqual(2);
        let skinChecked = 0, cutFaces = 0;
        for (const shard of baked.shards!) {
            const piece = shard.data;
            expect(piece.channels).toEqual(whole.channels);
            expect(piece.channels.some((c) => c.semantic === MeshChannel.Tangent)).toBe(true);
            // A corner of the block is a vertex of the whole and of a piece: there the piece reads exactly what the whole does.
            for (let v = 0; v < piece.vertexCount; v++) {
                const at = read(piece, MeshChannel.Position, v).map((x, k) => x + shard.center[k]!), normal = read(piece, MeshChannel.Normal, v);
                for (let w = 0; w < whole.vertexCount; w++) {
                    if (!near(read(whole, MeshChannel.Position, w), at) || !near(read(whole, MeshChannel.Normal, w), normal, 1e-3)) continue;
                    if (near(read(whole, MeshChannel.TexCoord0, w), read(piece, MeshChannel.TexCoord0, v), 1e-3)) { skinChecked++; break; }
                }
            }
            for (let t = 0; t < piece.indices.length; t += 3) {
                const [a, b, c] = [piece.indices[t]!, piece.indices[t + 1]!, piece.indices[t + 2]!];
                const uvs = [a, b, c].map((v) => read(piece, MeshChannel.TexCoord0, v));
                for (const uv of uvs) expect(uv.every((x) => x >= -1e-3 && x <= 1 + 1e-3)).toBe(true);
                if (!near(uvs[0]!, uvs[1]!, 1e-6) || !near(uvs[0]!, uvs[2]!, 1e-6)) continue;
                cutFaces++;
                // The whole's colour is in its map, so its vertices are white; a cut face is tinted by its colour over the skin's: a half.
                expect(read(piece, MeshChannel.Color, a).slice(0, 3)).toEqual([128, 128, 128]);
                // Shaded by the way the cut faces, not by the skin it took its texel from.
                const [pa, pb, pc] = [a, b, c].map((v) => read(piece, MeshChannel.Position, v));
                const e1 = pb!.map((x, k) => x - pa![k]!), e2 = pc!.map((x, k) => x - pa![k]!);
                const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
                const long = Math.hypot(...n);
                expect(near(read(piece, MeshChannel.Normal, a), n.map((x) => x / long), 1e-3)).toBe(true);
            }
        }
        expect(skinChecked).toBeGreaterThanOrEqual(8);
        expect(cutFaces).toBeGreaterThan(0);
    });

    it('is left as it was where the whole reads no such maps', async () => {
        await prepareModeling(createRequire(import.meta.url).resolve('manifold-3d/manifold.wasm'));
        const baked = bakeModel({ version: 1, steps: [source.steps[0], { op: 'fracture', pieces: 4, seed: 3 }] } as never);
        for (const shard of baked.shards!) expect(shard.data.channels.some((c) => c.semantic === MeshChannel.Tangent)).toBe(false);
    });
});
