// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { MeshChannel, MeshChannelType, type MeshData } from '../src/asset/meshFormat';
import {
    connectedLandscape,
    connectLandscape,
    landscapeMesh,
    landscapePoint,
    landscapeSpans,
    splitLandscape,
    type LandscapeSpline,
} from '../src/terrain/landscapeSpline';
import { deformLandscapeMesh, landscapePieces } from '../src/terrain/landscapeMesh';
import { gradeLandscapeGround, landscapeGradeBrushes } from '../src/terrain/landscapeGrade';
import { GroundEdit } from '../src/terrain/groundEdit';
import { FieldSource, ModifiedSource } from '../src/terrain/source';
import { terrainPaintTargets } from '../src/terrain/paintLayers';

function road() {
    const a = landscapePoint(1, { x: -24, y: 40, z: 0 }, 12),
        b = landscapePoint(2, { x: 24, y: 40, z: 0 }, 12);
    const g: LandscapeSpline = { points: [a, b], segments: [] };
    const s = connectLandscape(g, a, b)!;
    return { a, b, g, s };
}

describe('landscape spline networks', () => {
    it('keeps every point on a socket-attached cubic and the mesh settings on both sides of a split', () => {
        const { a, b, g, s } = road();
        a.rotation.y = 70;
        b.rotation.y = -25;
        a.rotation.z = 18;
        b.width = 32;
        a.sockets = [{ name: 'left', offset: { x: 1, y: 3, z: 5 } }];
        s.start.socket = 'left';
        s.end.tangent = -54;
        s.meshes.push({ ...landscapeMesh(), mesh: 'track' });
        s.layer = 4;
        const original = landscapeSpans(g)[0]!,
            split = 0.37;
        const added = splitLandscape(g, s.id, split)!;
        const [left, right] = landscapeSpans(g);
        expect(added.width).toBeCloseTo(original.widthAt(split));
        for (let i = 0; i <= 48; i++) {
            const t = i / 48,
                p = original.at(t),
                actual = t < split ? left!.at(t / split) : right!.at((t - split) / (1 - split));
            expect(actual.x).toBeCloseTo(p.x, 8);
            expect(actual.y).toBeCloseTo(p.y, 8);
            expect(actual.z).toBeCloseTo(p.z, 8);
        }
        expect(added.layer).toBe(4);
        expect(right!.segment.meshes).toEqual(left!.segment.meshes);
        right!.segment.meshes[0]!.mesh = 'bridge';
        expect(s.meshes[0]!.mesh).toBe('track');
        const branch = landscapePoint(9, { x: 10, y: 0, z: 10 }, 6),
            isolated = landscapePoint(12, { x: 0, y: 0, z: 30 }, 6);
        g.points.push(branch, isolated);
        connectLandscape(g, added, branch);
        expect(connectLandscape(g, branch, added)).toBeUndefined();
        expect(connectedLandscape(g, [], [s.id])).toEqual({ points: new Set([1, 2, added.id, 9]), segments: new Set([1, 2, 3]) });
    });

    it('preserves the taper through repeated splits and a scene roundtrip', () => {
        const { a, b, g, s } = road();
        a.width = 50;
        b.width = 4;
        const original = landscapeSpans(g)[0]!;
        const leftCut = 0.23;
        const rightCut = 0.55;
        splitLandscape(g, s.id, leftCut);
        splitLandscape(g, g.segments[1]!.id, (rightCut - leftCut) / (1 - leftCut));
        const spans = landscapeSpans(JSON.parse(JSON.stringify(g)) as LandscapeSpline);
        const cuts = [0, leftCut, rightCut, 1];
        for (const [i, span] of spans.entries()) {
            for (let j = 0; j <= 16; j++) {
                const t = j / 16;
                const expected = original.widthAt(cuts[i]! + (cuts[i + 1]! - cuts[i]!) * t);
                expect(span.widthAt(t)).toBeCloseTo(expected, 8);
                // This span is straight with constant speed. The mesh samples by distance.
                expect(span.curve.width(t * span.curve.length)).toBeCloseTo(expected, 8);
            }
        }
    });

    it('grades the core, cosine shoulders and terminal caps once and restores both height and layer eight in one patch', () => {
        const { g, s, a, b } = road();
        a.sideFalloff = b.sideFalloff = 8;
        a.endFalloff = b.endFalloff = 12;
        s.layer = 7;
        const size = 128,
            count = size + 1;
        const field = { width: count, height: count, data: new Float32Array(count * count).fill(0.2) };
        const data = { sizeX: size, sizeZ: size, height: 100, rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 };
        const source = new FieldSource(field, data, null, null),
            origin = { x: 90, y: 0, z: -60 };
        const edit = new GroundEdit({ remake: () => {} }, source, new ModifiedSource(source, () => [], origin, 1), size, size);
        const height = (x: number, z: number) => edit.heightAt(x + origin.x, z + origin.z);
        const paint = (x: number, z: number) => edit.splatmapPixels().b!.pixels[((z + size / 2) * count + x + size / 2) * 4 + 3];
        const apply = () => {
            edit.begin();
            gradeLandscapeGround(edit, g, landscapeGradeBrushes(g, edit));
            return edit.end();
        };
        const patch = apply()!;
        expect(height(0, 0)).toBeCloseTo(40);
        expect(paint(0, 0)).toBe(255);
        for (const [x, z] of [
            [0, 10],
            [30, 0],
        ]) {
            expect(height(x!, z!)).toBeCloseTo(30);
            expect(paint(x!, z!)).toBe(128);
        }
        expect(height(0, 14)).toBeCloseTo(20);
        expect(height(36, 0)).toBeCloseTo(20);
        edit.apply(patch, 'before');
        expect(height(0, 0)).toBeCloseTo(20);
        expect(paint(0, 0)).toBe(0);
        edit.apply(patch, 'after');
        expect(height(0, 0)).toBeCloseTo(40);
        expect(paint(0, 0)).toBe(255);
        s.layer = -1;
        s.lower = false;
        a.y = b.y = 8;
        expect(apply()).toBeNull();
        expect(height(0, 0)).toBeCloseTo(40);
    });

    it('grades the eased road width at the narrow and wide ends of a taper', () => {
        const { g, a, b } = road();
        a.width = 52;
        b.width = 4;
        a.sideFalloff = b.sideFalloff = 0;
        const brushes = landscapeGradeBrushes(g, {
            origin: { x: 0, y: 0, z: 0 }, area: { sizeX: 64, sizeZ: 64 },
            samplesX: 65, samplesZ: 65, minHeight: 0, maxHeight: 100,
        });
        const sample = (x: number, z: number) => brushes.map(brush => brush.landscape!(x - brush.x, z - brush.z)).find(Boolean);
        expect(sample(-12, 21)?.weight).toBe(1);
        expect(sample(12, 7)).toBeUndefined();
    });

    it('keeps the graded shoulders on both sides of a smoothly split road', () => {
        const { g, s, a, b } = road();
        a.width = 52;
        b.width = 4;
        a.sideFalloff = b.sideFalloff = 4;
        const ground = {
            origin: { x: 0, y: 0, z: 0 }, area: { sizeX: 64, sizeZ: 64 },
            samplesX: 65, samplesZ: 65, minHeight: 0, maxHeight: 100,
        };
        const before = landscapeGradeBrushes(g, ground);
        const join = splitLandscape(g, s.id, 0.3)!;
        const after = landscapeGradeBrushes(g, ground);
        const weight = (brushes: typeof before, x: number, z: number) =>
            brushes.map(brush => brush.landscape!(x - brush.x, z - brush.z)).find(Boolean)?.weight ?? 0;
        for (const x of [-12, -10, -9.6, -8, -6, -4]) {
            for (const z of [-26, -21, -18, 18, 21, 26]) {
                expect(weight(after, x, z), `at ${x}, ${z}`).toBeCloseTo(weight(before, x, z), 8);
            }
        }
        const branch = landscapePoint(4, { x: join.x, y: join.y, z: 28 }, 8);
        g.points.push(branch);
        connectLandscape(g, join, branch);
        const junction = landscapeGradeBrushes(g, ground);
        expect(weight(junction, -8, -21)).toBeGreaterThan(weight(before, -8, -21));
    });

    it.each([64, 55.4])('paints remapped weight and alpha layers through mixed-grid brush seams (size %s)', (size) => {
        const { g, s, a, b } = road();
        a.z = b.z = 7;
        a.sideFalloff = b.sideFalloff = 2;
        s.layer = 1;
        const middle = splitLandscape(g, s.id, 0.5)!;
        g.segments[1]!.layer = 2;
        middle.layer = -1;
        const origin = { x: 0, y: 0, z: 0 };
        const data = { sizeX: size, sizeZ: size, height: 100, rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 };
        const rows = terrainPaintTargets(['grass', 'road', 'gravel'], [
            { name: 'road', slot: 2, info: 'road.info', blend: 'weight', hardness: 0.5, physicalMaterial: '' },
            { name: 'gravel', slot: 6, info: 'gravel.info', blend: 'alpha', hardness: 0.5, physicalMaterial: '' },
        ]);
        const grade = (reuse: boolean) => {
            const field = { width: 33, height: 33, data: new Float32Array(33 * 33).fill(0.2) };
            const first = { width: 33, height: 33, pixels: new Uint8Array(33 * 33 * 4) };
            for (let i = 0; i < first.pixels.length; i += 4) first.pixels[i] = 255;
            const second = { width: 17, height: 17, pixels: new Uint8Array(17 * 17 * 4) };
            const source = new FieldSource(field, data, first, null, undefined, second, rows);
            const edit = new GroundEdit({ remake: () => {} }, source, new ModifiedSource(source, () => [], origin, 1), size, size);
            const brushes = landscapeGradeBrushes(g, edit);
            edit.begin();
            gradeLandscapeGround(edit, g, reuse ? brushes : brushes.map(brush => ({
                ...brush, landscape: (x, z) => brush.landscape!(x, z),
            })));
            const patch = edit.end()!;
            const painted = [first.pixels.slice(), second.pixels.slice()];
            edit.apply(patch, 'before');
            expect(first.pixels[(16 * 33 + 8) * 4 + 2]).toBe(0);
            expect(second.pixels[(8 * 17 + 12) * 4 + 2]).toBe(0);
            edit.apply(patch, 'after');
            expect([first.pixels, second.pixels]).toEqual(painted);
            return [edit.heightmapPixels().pixels, first.pixels, second.pixels];
        };
        const actual = grade(true);
        expect(actual).toEqual(grade(false));
        // On the bin boundary the shoulder has half weight, applied only once.
        expect(actual[1]![(16 * 33 + 8) * 4 + 2]! / 255).toBeCloseTo(0.5, 2);
        expect(actual[2]![(8 * 17 + 12) * 4 + 2]! / 255).toBeCloseTo(0.5, 2);
        expect(actual[1]![(17 * 33 + 8) * 4 + 2]).toBe(255);
        expect(actual[2]![(9 * 17 + 12) * 4 + 2]).toBe(255);
    });

    it('subdivides a two-triangle road on bends and tapers and keeps a watertight textured centre seam', () => {
        const { g, a, b } = road(),
            entry = landscapeMesh(),
            stride = 24;
        const bytes = new Uint8Array(stride * 4),
            data = new DataView(bytes.buffer);
        for (const [i, [u, v]] of (
            [
                [0, 0],
                [1, 0],
                [0, 1],
                [1, 1],
            ] as const
        ).entries()) {
            data.setFloat32(i * stride, 2 * u - 1, true);
            data.setFloat32(i * stride + 8, 2 * v - 1, true);
            data.setFloat32(i * stride + 12, u, true);
            data.setFloat32(i * stride + 16, v, true);
            bytes[i * stride + 20] = 255 * u;
        }
        const mesh: MeshData = {
            vertices: bytes,
            indices: new Uint32Array([0, 2, 1, 1, 2, 3]),
            vertexCount: 4,
            vertexStride: stride,
            aabbMin: [-1, 0, -1],
            aabbMax: [1, 0, 1],
            channels: [
                { semantic: MeshChannel.Position, type: MeshChannelType.Float32, components: 3, offset: 0 },
                { semantic: MeshChannel.TexCoord0, type: MeshChannelType.Float32, components: 2, offset: 12 },
                { semantic: MeshChannel.Color, type: MeshChannelType.UNorm8, components: 4, offset: 20 },
            ],
        };
        const build = () => {
            const span = landscapeSpans(g)[0]!;
            return deformLandscapeMesh(span, { entry, source: mesh, start: 0, end: span.curve.length })!;
        };
        expect(build().vertexCount).toBe(4);
        a.width = 32;
        expect(build().vertexCount).toBeGreaterThan(4);
        a.width = b.width;
        a.rotation.y = 70;
        b.rotation.y = -70;
        const bent = build(),
            view = new DataView(bent.vertices.buffer),
            curve = landscapeSpans(g)[0]!.curve,
            mid = curve.position(curve.length / 2);
        const middle = Array.from({ length: bent.vertexCount }, (_, i) => i).filter(
            (i) => view.getFloat32(i * stride + 12, true) === 0.5 && view.getFloat32(i * stride + 16, true) === 0.5,
        );
        expect(middle).toHaveLength(1);
        const offset = middle[0]! * stride;
        expect(view.getFloat32(offset, true)).toBeCloseTo(mid[0]);
        expect(view.getFloat32(offset + 8, true)).toBeCloseTo(mid[2]);
        expect(bent.vertices[offset + 20]).toBe(128);
        expect(bent.indices.length).toBeGreaterThan(6);
        expect(bytes.byteLength).toBe(stride * 4);
    });

    it('bends the source vertices down a curved segment while preserving UVs, mesh flip, and seeded variation', () => {
        const { g, s, a, b } = road();
        a.rotation.y = 70;
        b.rotation.y = -70;
        const span = landscapeSpans(g)[0]!;
        const verts = new Float32Array([0, -1, 0, 0, 0, 1, 0, 0, 0.5, 0, 2, 1, 0, 1, 0]);
        const mesh: MeshData = {
            channels: [
                { semantic: MeshChannel.Position, type: MeshChannelType.Float32, components: 3, offset: 0 },
                { semantic: MeshChannel.TexCoord0, type: MeshChannelType.Float32, components: 2, offset: 12 },
            ],
            vertexStride: 20,
            vertexCount: 3,
            indices: new Uint32Array([0, 1, 2]),
            vertices: new Uint8Array(verts.buffer),
            aabbMin: [0, -1, 0],
            aabbMax: [2, 1, 0],
        };
        const entry = { ...landscapeMesh(), mesh: 'road', up: 'Z' as const };
        s.meshes = [entry, { ...entry, mesh: 'bridge' }];
        const sources = new Map([
            ['road', mesh],
            ['bridge', mesh],
        ]);
        const first = landscapePieces(span, sources);
        expect(first.length).toBeGreaterThan(2);
        expect(landscapePieces(span, sources).map((p) => p.entry.mesh)).toEqual(first.map((p) => p.entry.mesh));
        expect(first.at(-1)!.end).toBeCloseTo(span.curve.length);
        const full = { entry, source: mesh, start: 0, end: span.curve.length };
        const values = () => new Float32Array(deformLandscapeMesh(span, full)!.vertices.buffer as ArrayBuffer);
        const front = values(),
            center = span.curve.position(span.curve.length / 2);
        expect(front[5]).toBeCloseTo(center[0]);
        expect(front[7]).toBeCloseTo(center[2]);
        expect(front[8]).toBe(0.5);
        expect(Math.abs(front[7]!)).toBeGreaterThan(2);
        s.flipped = true;
        expect(values()[0]).toBeGreaterThan(front[0]! + 20);
        expect(verts[0]).toBe(0);
    });
});
