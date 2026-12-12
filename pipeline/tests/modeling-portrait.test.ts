// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { MeshChannel } from 'esengine';
import { applyModelEdits, bakeModel, validateModelSource } from '../src/modeling';
import { collectEdges, faceNormal, type PolyMesh, type Vec3 } from '../src/modeling/polyMesh';
import { buildPortrait, portraitDefaults, type PortraitParams } from '../src/modeling/portrait';

const source = (fields: Record<string, unknown> = {}) => ({ version: 1, steps: [{ op: 'portrait', id: 'hero', ...fields }] });
const head = (fields: PortraitParams = {}) => buildPortrait({ height: 1, at: [0, 0, 0], ...fields });

function points(mesh: PolyMesh, tag: string): Vec3[] {
    const ids = new Set(mesh.faces.filter(f => f.tag === tag).flatMap(f => f.v));
    expect(ids.size, tag).toBeGreaterThan(0);
    return Array.from(ids, i => mesh.positions[i]!);
}

function span(p: Vec3[], axis: number) {
    const values = p.map(v => v[axis]!);
    return Math.max(...values) - Math.min(...values);
}

function outerY(p: Vec3[]) {
    const x = Math.max(...p.map(v => v[0]));
    const edge = p.filter(v => v[0] >= x - 1e-6);
    return edge.reduce((sum, v) => sum + v[1], 0) / edge.length;
}

function channel(mesh: PolyMesh, tag: string, component: 0 | 1 | 2) {
    const faces = mesh.faces.filter(f => f.tag === tag);
    expect(faces.length, tag).toBeGreaterThan(0);
    return faces.reduce((sum, f) => sum + f.color![component], 0) / faces.length;
}

describe('a portrait fitted to a character', () => {
    it('bakes a closed skull and ears beneath the separate eye and lip surfaces', () => {
        const { poly, report } = bakeModel(source({ height: 0.21, at: [0, 1.575, 0.1] }));
        expect(report).toMatchObject({ nonManifoldEdges: 0, flippedEdges: 0, insideOutShells: 0, degenerateFaces: 0 });
        for (const tag of ['face', 'ear']) {
            const faces = poly.faces.filter(f => f.tag === tag);
            expect(faces.length).toBeGreaterThan(0);
            const edges = collectEdges({ positions: poly.positions, faces });
            expect([...edges.values()].every(e => e.faces.length === 2)).toBe(true);
        }
        expect(span(points(poly, 'face'), 1)).toBeCloseTo(0.21, 3);
        const eyes = points(poly, 'eyes');
        expect(Math.min(...eyes.map(p => p[1]))).toBeLessThan(1.575);
        expect(Math.max(...eyes.map(p => p[1]))).toBeGreaterThan(1.575);
    });

    it('edits the named portrait without shifting the mesh it follows or losing its tag prefix', () => {
        const before = validateModelSource({ version: 1, steps: [
            { op: 'box', tag: 'body', size: 1 },
            { op: 'portrait', id: 'hero', tag: 'hero', at: [2, 3, 0], height: 0.2 },
        ] });
        const edited = applyModelEdits(before, [{ op: 'set', step: 'hero', fields: { smile: 0.7, eyeWidth: 0.6 } }]);
        expect(before.steps[1]!.smile).toBeUndefined();
        expect(edited.steps[1]).toMatchObject({ smile: 0.7, eyeWidth: 0.6 });
        const { poly } = bakeModel(edited);
        expect(span(points(poly, 'body'), 0)).toBeCloseTo(1);
        const face = poly.faces.filter(f => f.tag !== 'body');
        expect(face.some(f => f.tag === 'hero.eyes')).toBe(true);
        expect(face.every(f => f.tag.startsWith('hero.') && f.v.every(i => poly.positions[i]![0] > 1))).toBe(true);
    });

    it('controls eye width, opening, spacing, tilt and brow height in the drawing plane', () => {
        const eye = (fields: PortraitParams) => points(head(fields), 'eyes').filter(p => p[0] > 0);
        const neutral = eye({});
        expect(span(eye({ eyeWidth: 1 }), 0)).toBeGreaterThan(span(neutral, 0));
        expect(span(eye({ eyeHeight: 1 }), 1)).toBeGreaterThan(span(neutral, 1));
        expect(Math.min(...eye({ eyeSpacing: 1 }).map(p => p[0]))).toBeGreaterThan(Math.min(...neutral.map(p => p[0])));
        expect(outerY(eye({ eyeTilt: 1 }))).toBeGreaterThan(outerY(neutral));
        expect(outerY(points(head({ brow: 1 }), 'brow'))).toBeGreaterThan(outerY(points(head(), 'brow')));
    });

    it('adjusts cheek and jaw widths independently', () => {
        const width = (mesh: PolyMesh, y: number) => span(points(mesh, 'face').filter(p => Math.abs(p[1] - y) < 0.02), 0);
        const neutral = head(), fuller = head({ cheeks: 1, jaw: -1 });
        expect(width(fuller, -0.1)).toBeGreaterThan(width(neutral, -0.1));
        expect(width(fuller, -0.3)).toBeLessThan(width(neutral, -0.3));
    });

    it('scales the iris and pupil inside the same eye opening', () => {
        const right = (mesh: PolyMesh) => points(mesh, 'eyes').filter(p => p[0] > 0);
        // The pupil is a triangle fan. Identify iris faces by their response to a colour change,
        // so shadows on the white of the eye cannot change the measured iris diameter.
        const width = (mesh: PolyMesh, recoloured?: PolyMesh) => span(right({
            positions: mesh.positions,
            faces: mesh.faces.filter((f, i) => recoloured
                ? f.color![0] !== recoloured.faces[i]!.color![0]
                : f.v.length === 3),
        }), 0);
        const neutral = head(), iris = head({ iris: 1 }), pupil = head({ pupil: 1 });
        const irisColor = [0.9, 0.35, 0.2];
        expect(width(iris, head({ iris: 1, irisColor }))).toBeGreaterThan(width(neutral, head({ irisColor })));
        expect(width(pupil)).toBeGreaterThan(width(neutral));
        expect(span(right(iris), 0)).toBeCloseTo(span(right(neutral), 0));
        expect(span(right(pupil), 0)).toBeCloseTo(span(right(neutral), 0));
    });

    it('blends the complexion at shared skin vertices, including across UV seams', () => {
        const { data, poly } = bakeModel(source({ blush: 0.75 }));
        const view = new DataView(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength);
        const offset = (semantic: number) => data.channels.find(c => c.semantic === semantic)!.offset;
        const pos = offset(MeshChannel.Position), green = offset(MeshChannel.Color) + 1;
        const cheek = poly.positions.findIndex(([x, y, z]) => x > 0.034 && x < 0.047 && y < -0.023 && z > -0.03);
        expect(cheek).toBeGreaterThan(-1);
        const faces = poly.faces.filter(f => f.tag === 'face' && f.v.includes(cheek));
        const expected = Math.round(255 * faces.reduce((sum, f) => sum + f.color![1], 0) / faces.length);
        expect(new Set(faces.map(f => Math.round(255 * f.color![1]))).size).toBeGreaterThan(1);
        const actual = new Set<number>();
        for (let i = 0; i < data.vertexCount; i++) {
            const start = i * data.vertexStride;
            if (poly.positions[cheek]!.every((x, j) => Math.abs(x - view.getFloat32(start + pos + 4 * j, true)) < 1e-7)) {
                actual.add(view.getUint8(start + green));
            }
        }
        expect([...actual]).toEqual([expected]);
    });

    it('paints the complexion, lip and eye colours independently', () => {
        const neutral = head(), painted = head({ blush: 1, lipColor: 1, irisTone: 1 });
        expect(channel(painted, 'face', 1)).toBeLessThan(channel(neutral, 'face', 1));
        expect(channel(painted, 'lips', 1)).toBeLessThan(channel(neutral, 'lips', 1));
        expect(channel(painted, 'eyes', 1)).toBeGreaterThan(channel(neutral, 'eyes', 1));
        const tinted = head({ skin: [0.4, 0.2, 0.1], irisColor: [0.8, 0.2, 0.1] });
        expect(channel(tinted, 'face', 0)).toBeLessThan(channel(neutral, 'face', 0));
        expect(channel(tinted, 'eyes', 0)).toBeGreaterThan(channel(neutral, 'eyes', 0));
    });

    it('keeps blush on the same cheeks when placing a character off centre', () => {
        const painted = head({ blush: 1 }), moved = head({ blush: 1, at: [2, 3, -4], height: 0.21 });
        const change = painted.faces.map((f, i) =>
            Math.max(...f.color!.map((c, k) => Math.abs(c - moved.faces[i]!.color![k]!))));
        expect(Math.max(...change)).toBeLessThan(1e-8);
    });

    it('changes the profile and smile while preserving the head scale above the eyes', () => {
        const base = head(), sculpted = head({ chin: 1, nose: 1, smile: 1, mouthWidth: 1 });
        const a = points(base, 'face'), b = points(sculpted, 'face');
        expect(Math.min(...b.map(v => v[1]))).toBeLessThan(Math.min(...a.map(v => v[1])));
        expect(Math.max(...b.map(v => v[1]))).toBeCloseTo(Math.max(...a.map(v => v[1])));
        expect(Math.max(...b.map(v => v[2]))).toBeGreaterThan(Math.max(...a.map(v => v[2])));
        const lips = points(base, 'mouth'), smile = points(sculpted, 'mouth');
        expect(span(smile, 0)).toBeGreaterThan(span(lips, 0));
        expect(outerY(smile)).toBeGreaterThan(outerY(lips));
    });

    it.each([-1, 0, 1])('keeps facial details facing out and colours finite with all sliders at %i', value => {
        const controls = Object.fromEntries(Object.keys(portraitDefaults).map(k => [k, value]));
        const mesh = head(controls);
        expect(mesh.positions.every(p => p.every(Number.isFinite))).toBe(true);
        expect(mesh.faces.every(f => f.color?.every(c => Number.isFinite(c) && c >= 0 && c <= 1))).toBe(true);
        const reversed = mesh.faces.filter(f => f.tag !== 'face' && f.tag !== 'ear' && faceNormal(mesh, f)[2] <= 0);
        expect([...new Set(reversed.map(f => f.tag))]).toEqual([]);
    });

    it('rejects settings outside the authoring range on the named step', () => {
        for (const key of Object.keys(portraitDefaults)) {
            for (const value of [-1.01, 1.01, NaN, '0']) {
                expect(() => validateModelSource(source({ [key]: value })), key).toThrow(/hero/);
            }
            expect(() => buildPortrait({ [key]: 1.01 })).toThrow(key);
        }
    });

    it.each([
        { height: 0 }, { height: -1 }, { height: Infinity }, { at: [0, 1] }, { tag: 7 },
        { skin: [-0.1, 0.5, 0.5] }, { irisColor: [0.5, 1.1, 0.4] }, { irisColor: [0.5, 0.4] },
    ])('refuses invalid placement, size or colour, case %#', fields => {
        expect(() => validateModelSource(source(fields))).toThrow(/hero/);
    });
});
