// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { MeshChannel } from 'esengine';
import { applyModelEdits, bakeModel, renderModelSheet, renderRigSheet, validateModelSource } from '../src/modeling';
import { collectEdges, faceArea, faceNormal, type PolyMesh, type Vec3 } from '../src/modeling/polyMesh';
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

function projectedArea(mesh: PolyMesh, tag: string) {
    return mesh.faces.filter(f => f.tag === tag)
        .reduce((sum, f) => sum + faceArea(mesh, f) * faceNormal(mesh, f)[2], 0);
}

function pupils(mesh: PolyMesh) {
    // The centre of each pupil is shared by every triangle in its fan.
    const use = new Map<number, number>();
    for (const f of mesh.faces) {
        if (f.tag !== 'eyes' || f.v.length !== 3) continue;
        for (const id of f.v) use.set(id, (use.get(id) ?? 0) + 1);
    }
    const centres = [...use].filter(([, n]) => n > 2).map(([id]) => mesh.positions[id]!);
    expect(centres).toHaveLength(2);
    return centres.sort((a, b) => a[0] - b[0]);
}

function noseSection(mesh: PolyMesh, y: number, width: number) {
    // Compare the ridge against nearby skin. Changing the bridge can also move the eye-plane origin.
    const skin = points(mesh, 'face').filter(p => p[2] > -0.1);
    const depth = (x: number) => {
        const distance = (p: Vec3) => (p[0] - x) ** 2 + (p[1] - y) ** 2;
        return skin.reduce((a, b) => distance(a) < distance(b) ? a : b)[2];
    };
    return depth(0) - depth(width);
}

function lipProfile(mesh: PolyMesh) {
    const lips = [...points(mesh, 'lips'), ...points(mesh, 'lipLight')];
    const centre = lips.filter(([x]) => Math.abs(x) < 1e-6);
    const peak = lips.filter(([x]) => x > 0.01 && x < 0.04);
    const line = points(mesh, 'mouth').filter(([x]) => Math.abs(x) < 1e-6);
    expect(centre.length).toBeGreaterThan(1);
    expect(peak.length).toBeGreaterThan(0);
    expect(line.length).toBeGreaterThan(1);
    const top = Math.max(...centre.map(p => p[1]));
    return {
        top, bottom: Math.min(...centre.map(p => p[1])),
        bow: Math.max(...peak.map(p => p[1])) - top,
        depth: Math.max(...centre.map(p => p[2])),
        part: span(line, 1),
    };
}

/** A vertex outside the projected surface has infinite separation. */
function projectedGaps(mesh: PolyMesh, detail: string, surface: string) {
    const samples = points(mesh, detail), depths = samples.map(() => -Infinity);
    for (const f of mesh.faces) {
        if (f.tag !== surface) continue;
        const a = mesh.positions[f.v[0]!]!;
        for (let j = 1; j + 1 < f.v.length; j++) {
            const b = mesh.positions[f.v[j]!]!, c = mesh.positions[f.v[j + 1]!]!;
            const dx = b[0] - a[0], dy = b[1] - a[1], ex = c[0] - a[0], ey = c[1] - a[1];
            const det = dx * ey - dy * ex;
            if (det <= 0) continue;
            samples.forEach(([x, y], i) => {
                const u = ((x - a[0]) * ey - (y - a[1]) * ex) / det;
                const v = ((y - a[1]) * dx - (x - a[0]) * dy) / det;
                if (u < -1e-7 || v < -1e-7 || u + v > 1.0000001) return;
                depths[i] = Math.max(depths[i]!, a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]));
            });
        }
    }
    return samples.map((p, i) => p[2] - depths[i]!);
}

function clearance(mesh: PolyMesh, detail: string, surface: string) {
    const gaps = projectedGaps(mesh, detail, surface);
    expect(gaps.filter(z => !Number.isFinite(z)).length, detail + ' outside ' + surface).toBe(0);
    return Math.min(...gaps);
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

    it('keeps the head about as deep, nose to back, as it is tall, its back rounded rather than sloping to the chin', () => {
        const skull = points(head(), 'face');
        // A person's is about 0.93; the drawing this head came from had it at 1.14.
        expect(span(skull, 2) / span(skull, 1)).toBeLessThan(1.05);
        // Halfway between the eyes and the chin, the back of the head is still well behind the ears.
        const eyes = points(head(), 'eyes');
        const eyeY = eyes.reduce((sum, p) => sum + p[1], 0) / eyes.length, chinY = Math.min(...skull.map(p => p[1]));
        const band = skull.filter(p => Math.abs(p[1] - (eyeY + chinY) / 2) < 0.01);
        const ears = points(head(), 'ear');
        expect(Math.min(...band.map(p => p[2]))).toBeLessThan(Math.min(...ears.map(p => p[2])) - 0.03);
    });

    it('grows an optional neck out of the same skin, leaving the face above the jaw where it was', () => {
        const bare = head(), mesh = head({ neck: 1 });
        const skin = mesh.faces.filter(f => f.tag === 'face');
        expect([...collectEdges({ positions: mesh.positions, faces: skin }).values()].every(e => e.faces.length === 2)).toBe(true);
        const chinY = Math.min(...points(bare, 'face').map(p => p[1]));
        const lowest = (m: PolyMesh) => Math.min(...points(m, 'face').map(p => p[1]));
        expect(chinY - lowest(mesh)).toBeGreaterThan(0.2);
        expect(chinY - lowest(mesh)).toBeLessThan(0.4);
        expect(lowest(head({ neck: 0.5 }))).toBeGreaterThan(lowest(mesh));
        expect(points(mesh, 'eyes')).toEqual(points(bare, 'eyes'));
        expect(() => validateModelSource(source({ neck: 1.5 }))).toThrow(/neck/);
        expect(bakeModel(source({ neck: 1 })).report).toMatchObject({ nonManifoldEdges: 0, flippedEdges: 0, insideOutShells: 0, degenerateFaces: 0 });
    });

    it('moves toward a person with realism: eyes near the middle of the head, a smaller iris, the same crown and chin', () => {
        const drawn = head(), real = head({ realism: 1 });
        const eyeShare = (m: PolyMesh) => {
            const skull = points(m, 'face').map(p => p[1]), crown = Math.max(...skull), chin = Math.min(...skull);
            const eyes = points(m, 'eyes').map(p => p[1]);
            return (crown - (Math.max(...eyes) + Math.min(...eyes)) / 2) / (crown - chin);
        };
        expect(eyeShare(drawn)).toBeGreaterThan(0.55);
        expect(eyeShare(real)).toBeGreaterThan(0.45);
        expect(eyeShare(real)).toBeLessThan(0.53);
        expect(span(points(real, 'face'), 1)).toBeCloseTo(span(points(drawn, 'face'), 1), 4);
        expect(span(points(real, 'eyes'), 0)).toBeLessThan(span(points(drawn, 'eyes'), 0));
        expect(() => validateModelSource(source({ realism: 2 }))).toThrow(/realism/);
        expect(bakeModel(source({ realism: 1, neck: 1 })).report).toMatchObject({ nonManifoldEdges: 0, flippedEdges: 0, insideOutShells: 0, degenerateFaces: 0 });
    });

    it('gives a realistic head a smaller skull behind the ears, a slimmer neck on asking, and a straighter brow', () => {
        const depth = (m: PolyMesh) => span(points(m, 'face').filter(p => p[1] > 0.05), 2);
        expect(depth(head({ realism: 1 }))).toBeLessThan(depth(head()) * 0.9);
        const neckWidth = (m: PolyMesh) => span(points(m, 'face').filter(p => p[1] < -0.45), 0);
        expect(neckWidth(head({ neck: 1, neckWidth: -1 }))).toBeLessThan(neckWidth(head({ neck: 1 })) * 0.8);
        const arch = (m: PolyMesh) => span(points(m, 'brow'), 1);
        expect(arch(head({ browArch: -1 }))).toBeLessThan(arch(head()));
    });

    it('marks wet lips and an oily nose in the colours\' alpha only when skinGloss asks', () => {
        const alphaOf = (m: PolyMesh, tag: string) => m.faces.filter(f => f.tag === tag).map(f => f.color![3]!);
        expect([...alphaOf(head(), 'lips'), ...alphaOf(head(), 'face')].every(a => a === 1)).toBe(true);
        const wet = head({ skinGloss: 1 });
        expect(Math.max(...alphaOf(wet, 'lips'))).toBeLessThan(1);
        expect(Math.min(...alphaOf(wet, 'face'))).toBeLessThan(1);
        expect(alphaOf(wet, 'face').filter(a => a < 0.95).length).toBeLessThan(alphaOf(wet, 'face').length * 0.05);
    });

    it('draws a real eye for the Eye shader on asking: a white ball mapped with the pupil at the middle, no painted iris', () => {
        const painted = head(), real = head({ eyeballs: 1 });
        expect(painted.faces.some(f => f.tag === 'eyeball')).toBe(false);
        const balls = real.faces.filter(f => f.tag === 'eyeball');
        expect(balls.length).toBeGreaterThan(0);
        expect(real.faces.some(f => f.tag === 'eyes' || f.tag === 'catchlight')).toBe(false);
        expect(balls.every(f => f.color!.every(c => c === 1))).toBe(true);
        const uvs = balls.flatMap(f => f.cornerUvs!);
        expect(uvs.every(([u, v]) => u > 0 && u < 1 && v > 0 && v < 1)).toBe(true);
        // The fan's middle is the pupil, at the middle of the picture.
        expect(uvs.some(([u, v]) => Math.abs(u - 0.5) < 1e-9 && Math.abs(v - 0.5) < 1e-9)).toBe(true);
        expect(bakeModel(source({ eyeballs: 1 })).report).toMatchObject({ nonManifoldEdges: 0, degenerateFaces: 0 });
    });

    it('wears make-up on asking: a shadow over the upper lid and blush on the cheek, the rest of the face as it was', () => {
        const bare = head(), made = head({ makeup: 1 });
        const lid = (m: PolyMesh) => m.faces.filter(f => f.tag === 'eyelid').map(f => f.color![0]! + f.color![1]! + f.color![2]!);
        const sum = (a: number[]) => a.reduce((t, v) => t + v, 0);
        expect(sum(lid(made))).toBeLessThan(sum(lid(bare)));
        const skin = (m: PolyMesh) => m.faces.filter(f => f.tag === 'face');
        const changed = skin(made).filter((f, i) => f.color!.some((c, k) => Math.abs(c - skin(bare)[i]!.color![k]!) > 1e-6));
        expect(changed.length).toBeGreaterThan(0);
        expect(changed.length).toBeLessThan(skin(made).length * 0.6);
        expect(head({ makeup: 0 }).faces.map(f => f.color)).toEqual(bare.faces.map(f => f.color));
    });

    it('covers the crown with a grid, not rings drawn in to a pole', () => {
        const mesh = head();
        const eyeY = Math.max(...points(mesh, 'eyes').map(p => p[1]));
        const around = new Map<number, number>();
        for (const f of mesh.faces) if (f.tag === 'face') for (const i of f.v) around.set(i, (around.get(i) ?? 0) + 1);
        const crown = [...around].filter(([i]) => mesh.positions[i]![1] > eyeY);
        expect(crown.length).toBeGreaterThan(1000);
        expect(Math.max(...crown.map(([, n]) => n))).toBeLessThanOrEqual(4);
    });

    it('draws every polygon edge of a smooth head on a wire sheet', () => {
        const model = bakeModel(source());
        const shaded = renderModelSheet(model, ['front'], 128);
        const wired = renderModelSheet(model, ['front'], 128, undefined, true);
        const dark = (rgba: Uint8Array) => rgba.reduce((n, _, i) => (i % 4 === 0 && rgba[i] === 30 && rgba[i + 1] === 30 && rgba[i + 2] === 30 ? n + 1 : n), 0);
        expect(dark(wired.rgba)).toBeGreaterThan(dark(shaded.rgba) + 500);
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

    it('blinks over the iris without squashing the pupil, reflection or cheek', () => {
        const model = bakeModel({ ...source({ eyeliner: 0.9, faceSoftness: 0.8 }), shapes: [{ name: 'Blink', blink: 'hero' }] });
        const delta = model.shapes!.deltas[0]!;
        const movement = (tag: string) => model.poly.faces.filter(f => f.tag === tag)
            .flatMap(f => f.v.map(i => Math.hypot(delta[i * 3]!, delta[i * 3 + 1]!, delta[i * 3 + 2]!)));
        for (const tag of ['eyes', 'catchlight', 'face', 'brow']) {
            expect(Math.max(...movement(tag))).toBe(0);
        }
        for (const tag of ['lash', 'eyelid']) expect(Math.max(...movement(tag))).toBeGreaterThan(0);
        expect(model.data.morph!.names).toEqual(['Blink']);
        expect(model.shapes!.targetNormals!.get(0)!.size).toBeLessThan(model.poly.faces.length);
        expect(model.shapes!.targetNormals!.get(0)!.size).toBeGreaterThan(0);
        expect(model.data.morph!.deltas.every(Number.isFinite)).toBe(true);
        const view = { views: ['front'] as const, panel: 192 };
        const open = renderRigSheet(model, [], view);
        const shut = renderRigSheet(model, [], { ...view, shape: 'Blink' });
        expect(shut.rgba.some((value, i) => value !== open.rgba[i])).toBe(true);
        expect(renderRigSheet(model, [], view).rgba.every((value, i) => value === open.rgba[i])).toBe(true);
        expect(() => validateModelSource({ ...source(), shapes: [{ name: 'bad', blink: 'hero', moves: [] }] })).toThrow(/blink/);
        expect(() => bakeModel({ ...source(), shapes: [{ name: 'bad', blink: 'missing' }] })).toThrow(/portrait/);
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

    it('accepts eye and nose controls on the native step with neutral defaults', () => {
        const keys = [
            'eyeArc', 'lowerLid', 'gazeX', 'gazeY', 'eyeliner', 'glint',
            'noseBridge', 'noseWidth', 'noseLength', 'tipWidth', 'nostril', 'faceSoftness',
        ] as const;
        const controls = Object.fromEntries(keys.map(k => [k, 0.5]));
        expect(validateModelSource(source(controls)).steps[0]).toMatchObject(controls);
        for (const key of keys) expect(portraitDefaults[key], key).toBe(0);
    });

    it('raises the upper arch and lower lid independently', () => {
        const heights = (options: PortraitParams) => points(head(options), 'eyes').map(p => p[1]);
        const neutral = heights({}), arch = heights({ eyeArc: 1 }), lower = heights({ lowerLid: 1 });
        expect(Math.max(...arch)).toBeGreaterThan(Math.max(...neutral));
        expect(Math.min(...arch)).toBeCloseTo(Math.min(...neutral), 5);
        expect(Math.min(...lower)).toBeGreaterThan(Math.min(...neutral));
        expect(Math.max(...lower)).toBeCloseTo(Math.max(...neutral), 5);
    });

    it('moves both pupils in viewer coordinates without moving either lid', () => {
        const base = head(), right = head({ gazeX: 1 }), up = head({ gazeY: 1 });
        const rest = pupils(base), lookingRight = pupils(right), lookingUp = pupils(up);
        for (const i of [0, 1]) {
            expect(lookingRight[i]![0]).toBeGreaterThan(rest[i]![0]);
            expect(lookingUp[i]![1]).toBeGreaterThan(rest[i]![1]);
            expect(lookingRight[i]![1]).toBeCloseTo(rest[i]![1], 5);
            expect(lookingUp[i]![0]).toBeCloseTo(rest[i]![0], 5);
        }
        const lids = points(base, 'eyelid');
        for (const turned of [right, up]) {
            const other = points(turned, 'eyelid');
            expect(other.length).toBe(lids.length);
            expect(other.every(([x, y], i) => x === lids[i]![0] && y === lids[i]![1])).toBe(true);
        }
    });

    it('keeps the iris facing out at the limits of a narrow eye opening', () => {
        for (const gazeY of [-1, 1]) {
            const mesh = head({
                eyeHeight: -1, eyeWidth: -1, eyeArc: -1, lowerLid: 1, eyeTilt: 1,
                gazeX: 1, gazeY, iris: 1, pupil: 1,
            });
            const eyes = mesh.faces.filter(f => f.tag === 'eyes');
            expect(eyes.length).toBeGreaterThan(0);
            expect(eyes.every(f => faceNormal(mesh, f)[2] > 0), 'gazeY ' + gazeY).toBe(true);
        }
    });

    it('changes liner thickness and glint size without resizing the eye', () => {
        const base = head(), lined = head({ eyeliner: 1 }), bright = head({ glint: 1 });
        expect(projectedArea(lined, 'lash')).toBeGreaterThan(projectedArea(base, 'lash'));
        expect(projectedArea(bright, 'catchlight')).toBeGreaterThan(projectedArea(base, 'catchlight'));
        expect(span(points(lined, 'eyes'), 0)).toBeCloseTo(span(points(base, 'eyes'), 0), 5);
        expect(span(points(bright, 'eyes'), 1)).toBeCloseTo(span(points(base, 'eyes'), 1), 5);
    });

    it('keeps large reflections inside the sloping lid and in front of the eye surface', () => {
        const mesh = head({
            lowerLid: 1, eyeArc: -1, eyeHeight: -1, glint: 1, eyeWidth: -1,
            gazeX: -1, gazeY: -1, eyeTilt: 1, eyeliner: 1, iris: -1,
        });
        expect(clearance(mesh, 'catchlight', 'eyes')).toBeGreaterThan(0);
    });

    it('keeps the lower rim above the cheek surface in a wide eye opening', () => {
        const mesh = head({
            lowerLid: -1, eyeArc: 1, eyeHeight: 1, eyeWidth: 1,
            eyeSpacing: -1, eyeTilt: 1, eyeliner: 1, cheeks: 1,
        });
        expect(clearance(mesh, 'eyes', 'face')).toBeGreaterThan(0);
    });

    it('changes bridge relief, tip roundness and alar span on the sculpted nose', () => {
        const base = head(), bridge = head({ noseBridge: 1 }), tip = head({ tipWidth: 1 });
        expect(noseSection(bridge, -0.05, 0.08)).toBeGreaterThan(noseSection(base, -0.05, 0.08));
        expect(noseSection(tip, -0.125, 0.03)).toBeLessThan(noseSection(base, -0.125, 0.03));
        expect(span(points(head({ noseWidth: 1 }), 'nostril'), 0)).toBeGreaterThan(span(points(base, 'nostril'), 0));
    });

    it('lengthens the nose downwards and adjusts nostril size and contrast', () => {
        const base = head(), long = head({ noseLength: 1 }), defined = head({ nostril: 1 });
        const tip = (mesh: PolyMesh) => points(mesh, 'face').reduce((a, b) => a[2] > b[2] ? a : b);
        expect(tip(long)[1]).toBeLessThan(tip(base)[1]);
        expect(outerY(points(long, 'nostril'))).toBeLessThan(outerY(points(base, 'nostril')));
        expect(projectedArea(defined, 'nostril')).toBeGreaterThan(projectedArea(base, 'nostril'));
        // A more defined nostril deepens its centre while still blending into skin at the rim.
        const greens = (mesh: PolyMesh) => mesh.faces.filter(f => f.tag === 'nostril').map(f => f.color![1]);
        const dark = greens(defined), neutral = greens(base);
        expect(Math.min(...dark)).toBeLessThan(Math.min(...neutral));
        expect(Math.max(...dark) - Math.min(...dark)).toBeGreaterThan(Math.max(...neutral) - Math.min(...neutral));
        const narrowTip = head({ nostril: 1, noseLength: -1, noseWidth: 1, nose: 1, tipWidth: -1 });
        expect(clearance(narrowTip, 'nostril', 'face')).toBeGreaterThan(0);
    });

    it('softens the shading normals across the nose without flattening the geometry in the bake', () => {
        function sample(faceSoftness: number) {
            const { data, poly } = bakeModel(source({ height: 1, faceSoftness }));
            const view = new DataView(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength);
            const offset = (semantic: number) => data.channels.find(c => c.semantic === semantic)!.offset;
            const position = offset(MeshChannel.Position), normal = offset(MeshChannel.Normal);
            const slopes: number[] = [];
            for (let i = 0; i < data.vertexCount; i++) {
                const start = i * data.vertexStride;
                const x = Math.abs(view.getFloat32(start + position, true));
                const y = view.getFloat32(start + position + 4, true), z = view.getFloat32(start + position + 8, true);
                if (x > 0.01 && x < 0.055 && y > -0.145 && y < -0.08 && z > 0) {
                    slopes.push(Math.abs(view.getFloat32(start + normal, true)));
                }
            }
            expect(slopes.length).toBeGreaterThan(0);
            return { slope: slopes.reduce((a, b) => a + b, 0) / slopes.length, shape: noseSection(poly, -0.125, 0.03) };
        }
        const hard = sample(-1), soft = sample(1);
        expect(soft.slope).toBeLessThan(hard.slope);
        expect(soft.shape).toBeCloseTo(hard.shape, 6);
    });

    it('keeps one shading normal per skin vertex across the softened cheek and jaw', () => {
        const { poly } = bakeModel(source({ faceSoftness: 0.82 }));
        const skin = poly.faces.filter(f => f.tag === 'face');
        expect(skin.length).toBeGreaterThan(0);
        const seen = new Map<number, readonly number[]>();
        for (const f of skin) {
            expect(f.cornerNormals).toHaveLength(f.v.length);
            f.v.forEach((id, i) => {
                const normal = f.cornerNormals![i]!;
                if (seen.has(id)) expect(normal).toEqual(seen.get(id));
                seen.set(id, normal);
            });
        }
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

    it('accepts the lip controls on a portrait step with neutral defaults', () => {
        const keys = [
            'mouthY', 'upperLip', 'lowerLip', 'cupidBow', 'lipDepth',
            'lipPart', 'smileBias', 'lipEdge', 'lipGloss', 'lipLine',
        ] as const;
        const controls = Object.fromEntries(keys.map(k => [k, 0.5]));
        expect(validateModelSource(source(controls)).steps[0]).toMatchObject(controls);
        for (const key of keys) expect(portraitDefaults[key], key).toBe(0);
    });

    it('raises the whole mouth and biases the smile to the right in the front view', () => {
        const base = head(), raised = head({ mouthY: 1 });
        for (const tag of ['mouth', 'lips', 'lipLight']) {
            expect(outerY(points(raised, tag))).toBeGreaterThan(outerY(points(base, tag)));
        }
        const corners = (smileBias: number) => {
            const mouth = points(head({ smileBias }), 'mouth');
            const left = outerY(mouth.map(([x, y, z]) => [-x, y, z]));
            return outerY(mouth) - left;
        };
        expect(corners(0)).toBeCloseTo(0, 5);
        expect(corners(1)).toBeGreaterThan(0);
        expect(corners(-1)).toBeLessThan(0);
    });

    it("thickens each lip independently and sharpens the cupid's bow", () => {
        const base = lipProfile(head()), upper = lipProfile(head({ upperLip: 1 })), lower = lipProfile(head({ lowerLip: 1 }));
        expect(upper.top).toBeGreaterThan(base.top);
        expect(upper.bottom).toBeCloseTo(base.bottom, 5);
        expect(lower.bottom).toBeLessThan(base.bottom);
        expect(lower.top).toBeCloseTo(base.top, 5);
        expect(lipProfile(head({ cupidBow: 1 })).bow).toBeGreaterThan(base.bow);
    });

    it('projects the lip surface forwards separately from opening the mouth', () => {
        const base = lipProfile(head()), projected = lipProfile(head({ lipDepth: 1 }));
        expect(projected.depth).toBeGreaterThan(base.depth);
        expect(projected.part).toBeCloseTo(base.part, 5);
        expect(lipProfile(head({ lipPart: 1 })).part).toBeGreaterThan(base.part);
        expect(lipProfile(head({ lipPart: -1 })).part).toBeLessThan(base.part);
    });

    it('fades the lip edge towards the skin, brightens the glints and darkens the mouth line', () => {
        const base = head();
        expect(channel(head({ lipEdge: 1 }), 'lips', 1)).toBeGreaterThan(channel(base, 'lips', 1));
        expect(channel(head({ lipGloss: 1 }), 'lipLight', 1)).toBeGreaterThan(channel(base, 'lipLight', 1));
        expect(channel(head({ lipLine: 1 }), 'mouth', 1)).toBeLessThan(channel(base, 'mouth', 1));
    });

    it('joins the mouth, both lips and the highlight into a single surface without holes', () => {
        const { positions, faces: all } = head({ lipPart: 1, lipGloss: 1 });
        const faces = all.filter(f => ['lips', 'lipLight', 'mouth'].includes(f.tag));
        const edges = collectEdges({ positions, faces });
        const neighbours = faces.map(() => [] as number[]);
        const joined = new Set<string>();
        for (const edge of edges.values()) {
            const [a, b] = edge.faces;
            if (b === undefined) continue;
            neighbours[a!]!.push(b);
            neighbours[b]!.push(a!);
            joined.add([faces[a!]!.tag, faces[b]!.tag].sort().join('/'));
        }
        expect(joined.has('lipLight/lips')).toBe(true);
        expect(joined.has('lips/mouth')).toBe(true);
        const reached = new Set([0]);
        for (const id of reached) for (const next of neighbours[id]!) reached.add(next);
        expect(reached.size).toBe(faces.length);
        // One connected grid, one outer rim and no internal gaps.
        const vertices = new Set(faces.flatMap(f => f.v));
        expect(vertices.size - edges.size + faces.length).toBe(1);
        const shine = faces.filter(f => f.tag === 'lipLight').map(f => f.color![1]);
        expect(faces.every(f => f.tag === 'mouth' || f.smoothColor)).toBe(true);
        expect(Math.max(...shine)).toBeGreaterThan(Math.min(...shine));
    });

    it('keeps the mouth, lip edges and highlight above the skin in a lopsided smile', () => {
        const mesh = head({
            mouthWidth: 1, mouthY: -1, smile: 1, smileBias: 1, cupidBow: 1, lipDepth: -1,
            upperLip: 1, lowerLip: -1, lipPart: 1, lipGloss: 1, chin: -1, jaw: 1,
        });
        for (const tag of ['mouth', 'lips', 'lipLight']) {
            expect(clearance(mesh, tag, 'face'), tag).toBeGreaterThan(0);
        }
    });

    it('keeps the nostrils clear of a raised, full upper lip on a long nose', () => {
        const mesh = head({
            noseLength: 1, noseWidth: -1, nostril: 1, mouthY: 1, mouthWidth: 1,
            upperLip: 1, lipPart: 1, cupidBow: 1, smile: 1, smileBias: -1,
        });
        expect(projectedGaps(mesh, 'nostril', 'lips').every(gap => gap === Infinity)).toBe(true);
    });

    it('keeps both centre rims close to the skin in profile even when the lips project', () => {
        // Use the portrait guide scale so that the clearance is in drawing units.
        const mesh = head({ height: 119.6, lipDepth: 1, lipPart: 1, upperLip: 1, lowerLip: 1 });
        const lips = points(mesh, 'lips'), depths = projectedGaps(mesh, 'lips', 'face');
        const axis = lips.map(([x, y], i) => ({ x, y, gap: depths[i]! }))
            .filter(p => Math.abs(p.x) < 1e-6).sort((a, b) => a.y - b.y);
        expect(axis.length).toBeGreaterThan(1);
        for (const rim of [axis[0]!, axis.at(-1)!]) {
            expect(rim.gap).toBeGreaterThan(0);
            expect(rim.gap).toBeLessThan(0.08);
        }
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
