// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeMesh, MeshChannel, type MeshData } from '../src/asset/meshFormat';
import { buildBillboardMesh, buildPlantCards } from '../src/foliage/builder';
import { buildFoliageCell, cellPlants, type FoliageCellSpec } from '../src/foliage/cellBuild';

const pine = decodeMesh(new Uint8Array(readFileSync(resolve(__dirname, '../../examples/wilds/assets/models/pine.esmesh'))));
const card = { u0: 0.2, v0: 0.22, u1: 0.8, v1: 0.95 };
const spec: FoliageCellSpec = {
    centerX: 0, centerZ: 0, size: 20, count: 1, seed: 8, cellKey: 1, minScale: 1.5, maxScale: 1.5,
    minUp: 0, heightMin: -100, heightMax: 100, waterDepth: 0, zonePadding: 0, tags: [], baseY: 0, paint: null,
    far: { levels: 1, keep: 1, grow: 1, cards: true }, look: { kind: 'mesh', card, tent: true },
};
const ground = { ground: null, flatY: 7, water: null, zones: null };
const plants = cellPlants(spec, ground);

function floats(mesh: MeshData, semantic: number, vertex: number) {
    const channel = mesh.channels.find(c => c.semantic === semantic)!;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset);
    return Array.from({ length: channel.components }, (_, i) => view.getFloat32(vertex * mesh.vertexStride + channel.offset + i * 4, true));
}

describe('a mesh field switching to far cards', () => {
    it('keeps the Wilds pine’s narrow foot and all five skirts at the same radii and heights', () => {
        const [near, far] = buildFoliageCell(spec, ground, pine);
        const plant = plants[0]!;
        function profile(mesh: MeshData) {
            const radii = new Map<number, number>();
            for (const i of mesh.indices) {
                const p = floats(mesh, MeshChannel.Position, i);
                const height = Math.round((p[1]! - plant.y) / plant.scale);
                const radius = Math.hypot(p[0]! - plant.x, p[2]! - plant.z) / plant.scale;
                radii.set(height, Math.max(radii.get(height) ?? 0, radius));
            }
            return radii;
        }
        const reference = profile(near!), reduced = profile(far!);
        for (const height of [0, 16, 30, 44, 58, 70, 90]) expect(reduced.get(height)).toBeCloseTo(reference.get(height)!, 3);
        expect(far!.indices.length).toBeLessThan(near!.indices.length / 2);
        expect(far!.vertexCount).toBeLessThan(near!.vertexCount / 2);
    });

    it('keeps the bark, crown strip and wind weights even on a leaning world decoration', () => {
        const shared = buildPlantCards(pine, card, null, true);
        const placed = buildPlantCards(pine, card, null, true, [{ ...plants[0]!, up: [1, 0, 0] }]);
        const plant = plants[0]!;
        const color = placed.channels.find(c => c.semantic === MeshChannel.Color)!;
        for (let i = 0; i < shared.vertexCount; i++) {
            const y = floats(shared, MeshChannel.Position, i)[1]!;
            expect(floats(placed, MeshChannel.Position, i)[0]).toBeCloseTo(plant.x + y * plant.scale, 3);
            const [u, v] = floats(placed, MeshChannel.TexCoord0, i);
            expect(u).toBeCloseTo(0.5);
            if (y === 0) expect(v).toBeCloseTo(0);
            else if (y === 60) expect(v).toBeCloseTo(0.19 * 60 / 90); // trunk top
            else {
                expect(v).toBeGreaterThanOrEqual(card.v0 - 1e-6);
                expect(v).toBeLessThanOrEqual(card.v1 + 1e-6);
            }
            const at = i * placed.vertexStride + color.offset;
            expect(placed.vertices[at]).toBe(Math.round(y / 90 * 255));
            expect(placed.vertices[at + 1]).toBe(Math.round(plant.phase * 255));
        }
    });

    it('leaves rectangular cards, textured atlas tents and incomplete rings alone', () => {
        const atlas = { ...pine, vertices: pine.vertices.slice() };
        const uv = atlas.channels.find(c => c.semantic === MeshChannel.TexCoord0)!;
        new DataView(atlas.vertices.buffer).setFloat32(uv.offset, 0.9, true);
        const partial = { ...pine, indices: pine.indices.slice(3) };
        for (const [source, tent] of [[pine, false], [atlas, true], [partial, true]] as const) {
            const [, far] = buildFoliageCell({ ...spec, look: { kind: 'mesh', card, tent } }, ground, source);
            expect(far).toEqual(buildBillboardMesh(plants, 52, 90, card, null, tent));
        }
    });
});
