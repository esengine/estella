// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import type { MeshData } from '../src/asset/meshFormat';
import { WaterField, WaterZone } from '../src/water/zone';
import {
    buildWaterTiles,
    selectWaterTiles,
    waterCoverage,
    waterMaterialMeshes,
    waterTileLayout,
    waterTileIsDistant,
    waterViewPlanes,
} from '../src/water/waterTiles';

const settings = { ...WaterZone._default, tileSize: 10, extentInTiles: { x: 7, y: 5 }, tessellationFactor: 2, lodScale: 1 };
const layout = waterTileLayout(settings);
const wet = () => 'wet' as const;
const eye: [number, number, number] = [42, 0, 55];

describe('water zone tiles', () => {
    it('locks tiles forced by shore coverage and keeps their shared vertices fixed', () => {
        const square = { ...layout, halfX: 2, halfZ: 2 };
        const farEye: [number, number, number] = [20, 1000, 20];
        const shore = selectWaterTiles(square, 0, 0, farEye, 0, 0, (_x, _z, span) => span === 40 ? 'mixed' : 'wet');
        expect(shore).toHaveLength(4);
        expect(shore.every(tile => tile.level === 1 && tile.morphLocked)).toBe(true);

        const mesh = buildWaterTiles(square, [{ x: 0, z: 0, level: 0, morphLocked: true }, { x: 1, z: 0, level: 0 }], false, false);
        const bytes = new DataView(mesh.vertices.buffer);
        const color = mesh.channels[2]!.offset;
        const vertices = Array.from({ length: mesh.vertexCount }, (_, i) => {
            const at = i * mesh.vertexStride;
            return { x: bytes.getFloat32(at, true), green: bytes.getUint8(at + color + 1) / 255 };
        });
        expect(vertices.filter(v => v.x === square.tile)).toHaveLength(square.divisions + 1);
        expect(vertices.filter(v => v.x <= square.tile).every(v => v.green > 0.5 && v.green < 0.75)).toBe(true);
        expect(vertices.filter(v => v.x > square.tile).every(v => v.green === 1)).toBe(true);
    });

    it('covers the exact rectangular extents and stitches every interior triangle edge at mixed densities', () => {
        const tiles = selectWaterTiles(layout, 0, 0, eye, 0, 0, wet);
        expect(new Set(tiles.map((t) => t.level)).size).toBeGreaterThan(1);
        expect(tiles.reduce((sum, t) => sum + 4 ** t.level, 0)).toBe(14 * 10);
        const mesh = buildWaterTiles(layout, tiles, false, false);
        const bytes = new DataView(mesh.vertices.buffer),
            edges = new Map<string, number>();
        const pos = (id: number) => [
            bytes.getFloat32(id * mesh.vertexStride, true),
            bytes.getFloat32(id * mesh.vertexStride + 8, true),
        ];
        let area = 0;
        for (let i = 0; i < mesh.indices.length; i += 3) {
            const ids = Array.from(mesh.indices.slice(i, i + 3)),
                [a, b, c] = ids.map(pos);
            const cross = (b![1]! - a![1]!) * (c![0]! - a![0]!) - (b![0]! - a![0]!) * (c![1]! - a![1]!);
            expect(cross).toBeGreaterThan(0);
            area += cross / 2;
            for (let j = 0; j < 3; j++) {
                const x = ids[j]!,
                    y = ids[(j + 1) % 3]!,
                    key = [Math.min(x, y), Math.max(x, y)].join(',');
                edges.set(key, (edges.get(key) ?? 0) + 1);
            }
        }
        expect(area).toBeCloseTo(140 * 100);
        for (const [edge, count] of edges)
            if (count !== 2) {
                const [a, b] = edge.split(',').map((v) => pos(Number(v)));
                expect(count).toBe(1);
                expect(
                    (a![0] === b![0] && (a![0] === 0 || a![0] === 140)) ||
                        (a![1] === b![1] && (a![1] === 0 || a![1] === 100)),
                ).toBe(true);
            }
        const batches = waterMaterialMeshes(mesh, [], (x, z) => (x > 80 ? 2 : z > 55 ? 1 : 0));
        expect(batches.size).toBe(3);
        expect([...batches.values()].reduce((sum, m) => sum + m.indices.length, 0)).toBe(mesh.indices.length);
    });

    it('changes density independently from tile extents and rejects cells outside the view or the water', () => {
        const tiles = selectWaterTiles(layout, 0, 0, eye, 0, 0, wet);
        const fine = waterTileLayout({ ...settings, tessellationFactor: 3 });
        expect(selectWaterTiles(fine, 0, 0, eye, 0, 0, wet)).toEqual(tiles);
        expect(buildWaterTiles(fine, tiles, false, false).indices.length).toBeGreaterThan(
            3 * buildWaterTiles(layout, tiles, false, false).indices.length,
        );
        const more = selectWaterTiles({ ...layout, lodScale: 3 }, 0, 0, eye, 0, 0, wet);
        expect(more.length).toBeGreaterThan(tiles.length);
        const planes = waterViewPlanes(Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
        expect(selectWaterTiles(layout, 10, 10, eye, 0, 0, wet, planes)).toHaveLength(0);
        const field = WaterField.bake({ minX: 0, minZ: 0, sizeX: 140, sizeZ: 100, nx: 71, nz: 51 }, [
            {
                kind: 'lake',
                key: 1,
                level: 0,
                waveHeight: 1,
                shoreWidth: 0,
                toLocal: (x, z) => [x, z],
                toWorld: (x, z) => [x, z],
                outline: [
                    { x: 30, y: 20 },
                    { x: 50, y: 20 },
                    { x: 50, y: 50 },
                    { x: 30, y: 50 },
                ],
            },
        ]);
        const mask = waterCoverage(field, 0);
        expect(mask(5, 60, 10)).toBe('dry');
        expect(mask(35, 25, 8)).toBe('wet');
        const shore = selectWaterTiles(layout, 0, 0, eye, 0, 0, mask);
        expect(shore.length).toBeGreaterThan(0);
        expect(shore.every((t) => t.x < 6 && t.z < 6)).toBe(true);
    });
});

/** A perspective view from `at`, turned `yaw` radians about the vertical and tipped down `pitch`: column-major, projection times view. */
function viewFrom(at: [number, number, number], yaw: number, pitch: number): Float32Array {
    const fy = 1 / Math.tan(Math.PI / 6), aspect = 16 / 9, near = 0.1, far = 5000;
    const projection = [fy / aspect, 0, 0, 0, 0, fy, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
    // The view's axes: forward f, right r, up u; the matrix maps the world into them, with the eye at the origin looking down -z.
    const f = [Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
    const r = [Math.cos(yaw), 0, Math.sin(yaw)];
    const u = [r[1]! * f[2]! - r[2]! * f[1]!, r[2]! * f[0]! - r[0]! * f[2]!, r[0]! * f[1]! - r[1]! * f[0]!];
    const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
    const view = [r[0]!, u[0]!, -f[0]!, 0, r[1]!, u[1]!, -f[1]!, 0, r[2]!, u[2]!, -f[2]!, 0, -dot(r, at), -dot(u, at), dot(f, at), 1];
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += projection[k * 4 + row]! * view[c * 4 + k]!;
        out[c * 4 + row] = sum;
    }
    return out;
}

describe('a turning view and the water mesh it draws', () => {
    const big = waterTileLayout({ ...WaterZone._default, tileSize: 10, extentInTiles: { x: 32, y: 32 }, tessellationFactor: 2, lodScale: 1 });
    const at: [number, number, number] = [160, 30, 160];
    const keys = (tiles: ReturnType<typeof selectWaterTiles>) => new Set(tiles.map((t) => `${t.level}:${t.x}:${t.z}`));
    const seen = (yaw: number, widen = 0) => selectWaterTiles(big, 0, 0, at, 0, 0, wet, waterViewPlanes(viewFrom(at, yaw, 0.35)), widen);

    it('widens to the same tiles, split the same way, and more', () => {
        const plain = seen(0.3), wide = seen(0.3, 0.4);
        expect(seen(0.3, 0)).toEqual(plain);
        expect(wide.length).toBeGreaterThan(plain.length);
        const held = keys(wide);
        expect([...keys(plain)].every((k) => held.has(k))).toBe(true);
    });

    it('holds every tile a view turned inside the slack sees, and not one turned well past it', () => {
        const built = keys(seen(0.3, 0.4));
        for (const turn of [-0.35, -0.2, 0.2, 0.35]) expect([...keys(seen(0.3 + turn))].every((k) => built.has(k))).toBe(true);
        expect([...keys(seen(0.3 + Math.PI / 2))].every((k) => built.has(k))).toBe(false);
    });
});

describe('the distant tiles of the water', () => {
    // A wider zone than the one above, so the eye has tiles near and far from it.
    const wide = waterTileLayout({ ...settings, extentInTiles: { x: 16, y: 16 } });
    const at: [number, number, number] = [40, 3, 40];
    const tiles = selectWaterTiles(wide, 0, 0, at, 0, 0, wet);
    const box = (t: (typeof tiles)[number]) => {
        const span = 2 ** t.level * wide.tile;
        return { x: t.x * wide.tile, z: t.z * wide.tile, span };
    };
    const reach = (t: (typeof tiles)[number]) => {
        const { x, z, span } = box(t);
        return Math.hypot(Math.max(x - at[0], 0, at[0] - x - span), at[1], Math.max(z - at[2], 0, at[2] - z - span));
    };

    it('are the tiles all of whose box is past the near distance, and none with a near distance of 0', () => {
        const distant = tiles.map((t) => waterTileIsDistant(wide, t, 0, 0, at, 0, 0, 60, []));
        expect(distant.some(Boolean)).toBe(true);
        expect(distant.some((d) => !d)).toBe(true);
        tiles.forEach((t, i) => expect(distant[i]).toBe(reach(t) >= 60));
        expect(tiles.some((t) => waterTileIsDistant(wide, t, 0, 0, at, 0, 0, 0, []))).toBe(false);
    });

    it('never include a tile a ripple window lies over, however far it is', () => {
        const far = tiles.find((t) => waterTileIsDistant(wide, t, 0, 0, at, 0, 0, 60, []))!;
        const { x, z, span } = box(far);
        // A window that only overlaps the tile's corner by a little.
        const window = [x + span - 1, z + span - 1, x + span + 30, z + span + 30] as const;
        expect(waterTileIsDistant(wide, far, 0, 0, at, 0, 0, 60, [window])).toBe(false);
        // One that stops at its edge does not touch it.
        expect(waterTileIsDistant(wide, far, 0, 0, at, 0, 0, 60, [[x + span, z + span, x + span + 30, z + span + 30]])).toBe(true);
    });

    it('keep stitched triangles in the tier of the tile that built them', () => {
        const distant = tiles.map((t) => waterTileIsDistant(wide, t, 0, 0, at, 0, 0, 60, []));
        for (const wire of [false, true]) {
            const mesh = buildWaterTiles(wide, tiles, wire, false);
            expect(mesh.tileEnds).toHaveLength(tiles.length);
            expect(mesh.tileEnds.at(-1)).toBe(mesh.indices.length);
            const pieces = waterMaterialMeshes(mesh, distant);
            expect([...pieces.keys()].sort()).toEqual([0, 1]);
            const vertex = (data: MeshData, index: number) =>
                data.vertices.subarray(index * data.vertexStride, (index + 1) * data.vertexStride);
            for (const [tier, piece] of pieces) {
                const indices = mesh.tileEnds.flatMap((end, i) => Number(distant[i]) === tier
                    ? Array.from(mesh.indices.subarray(mesh.tileEnds[i - 1] ?? 0, end)) : []);
                expect(piece.indices).toHaveLength(indices.length);
                for (let i = 0; i < indices.length; i++) {
                    expect(vertex(piece, piece.indices[i]!)).toEqual(vertex(mesh, indices[i]!));
                }
            }
        }
    });
});
