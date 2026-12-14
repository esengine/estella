// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** The soil banked round a foundation: it has to lie on the ground it is given, close round the footprint, and never cut a hole in it. */
import { describe, expect, it } from 'vitest';
import { MeshChannel, type MeshData } from '../src/asset/meshFormat';
import { buildGroundSkirt, type GroundSkirtData, type SkirtGround } from '../src/terrain/groundSkirt';

const SKIRT: GroundSkirtData = { sizeX: 400, sizeZ: 300, width: 80, height: 30, uneven: 0.6, stoneGap: 0, stoneSize: 20, tile: 150, seed: 3 };
const slope = (x: number, z: number): number => x * 0.2 - z * 0.1 - 25;
const over = (at: (x: number, z: number) => number): SkirtGround => (points, count) =>
    Float64Array.from({ length: count }, (_, i) => at(points[i * 2]!, points[i * 2 + 1]!));

function read(mesh: MeshData) {
    const view = new DataView(mesh.vertices.buffer);
    const at = (semantic: number) => mesh.channels.find((c) => c.semantic === semantic)!.offset;
    const three = (v: number, semantic: number) => [0, 4, 8].map((o) => view.getFloat32(v * mesh.vertexStride + at(semantic) + o, true)) as [number, number, number];
    return Array.from({ length: mesh.vertexCount }, (_, v) => ({ p: three(v, MeshChannel.Position), n: three(v, MeshChannel.Normal) }));
}
/** How far (x, z) is outside the footprint: negative inside. */
const outside = (x: number, z: number): number => {
    const dx = Math.abs(x) - SKIRT.sizeX / 2, dz = Math.abs(z) - SKIRT.sizeZ / 2;
    return Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0);
};

describe('soil banked round a footprint', () => {
    it('stands against the side, falls away, and ends under the ground, on a slope as on the flat', () => {
        for (const ground of [() => 0, slope]) {
            const points = read(buildGroundSkirt(SKIRT, over(ground))!);
            let against = 0;
            for (const { p } of points) {
                const d = outside(p[0], p[2]), above = p[1] - ground(p[0], p[2]);
                expect(d).toBeGreaterThan(-SKIRT.width * 0.1);
                expect(d).toBeLessThanOrEqual(SKIRT.width + 1e-3);
                expect(above).toBeLessThan(SKIRT.height * 1.2);
                if (d < 0) { against++; expect(above).toBeGreaterThan(SKIRT.height * (1 - SKIRT.uneven) - 1); }
            }
            expect(against).toBeGreaterThan(20);
        }
        // The outer rim is the last of each row of six.
        read(buildGroundSkirt(SKIRT, over(slope))!).forEach(({ p }, v) => { if (v % 6 === 5) expect(p[1]).toBeLessThan(slope(p[0], p[2]) - 1); });
    });

    it('closes all the way round, and faces up and out', () => {
        const mesh = buildGroundSkirt(SKIRT, over(() => 0))!, points = read(mesh);
        const rim = new Map<string, number>();
        const at = (v: number) => points[v]!.p.map((c) => Math.round(c * 100)).map((c) => (c === 0 ? 0 : c / 100)).join();
        for (let k = 0; k < mesh.indices.length; k += 3) {
            for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
                const edge = [at(mesh.indices[k + a]!), at(mesh.indices[k + b]!)];
                if (edge[0] === edge[1]) continue;
                const key = edge.sort().join('|');
                rim.set(key, (rim.get(key) ?? 0) + 1);
            }
        }
        // Only the rim inside the side and the rim under the ground are open: every edge across the strip is shared.
        for (const [key, count] of rim) {
            if (count !== 1) continue;
            const ds = key.split('|').map((p) => { const [x, , z] = p.split(',').map(Number); return outside(x!, z!); });
            expect(ds.every((d) => d < 0.01) || ds.every((d) => d > SKIRT.width * 0.2)).toBe(true);
        }
        for (const { p, n } of points) {
            expect(n[1]).toBeGreaterThan(0);
            expect(Math.hypot(...n)).toBeCloseTo(1, 4);
            expect(Number.isFinite(p[0] + p[1] + p[2])).toBe(true);
        }
    });

    it('is the same bank each time for a seed, and another for another', () => {
        const bytes = (seed: number) => Buffer.from(buildGroundSkirt({ ...SKIRT, seed }, over(slope))!.vertices);
        expect(bytes(3).equals(bytes(3))).toBe(true);
        expect(bytes(3).equals(bytes(4))).toBe(false);
    });

    it('lays its stones on the bank, as many as their gap says', () => {
        const bare = buildGroundSkirt(SKIRT, over(slope))!, with_ = buildGroundSkirt({ ...SKIRT, stoneGap: 100 }, over(slope))!;
        const stones = read(with_).slice(bare.vertexCount);
        expect(stones.length).toBe(14 * 32 * 3);
        for (const { p } of stones) {
            expect(outside(p[0], p[2])).toBeGreaterThan(-SKIRT.stoneSize);
            expect(Math.abs(p[1] - slope(p[0], p[2]))).toBeLessThan(SKIRT.height + SKIRT.stoneSize);
        }
    });

    it('waits for ground that has no answer yet, and has nothing to lay with no width', () => {
        expect(buildGroundSkirt(SKIRT, () => null)).toBeNull();
        expect(buildGroundSkirt({ ...SKIRT, width: 0 }, over(slope))).toBeNull();
    });
});
