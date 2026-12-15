// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The rock step: one step makes a whole stone, the same numbers the same stone, at four levels of detail and one size.
 */
import { describe, expect, it } from 'vitest';
import { bakeModel, modelMaterialDoc, treeFarMaterialDoc, OUTCROP_FORMS, ROCK_HABITS, ROCK_KINDS, rockGrainOf, rockGrainPicture, rockMaterialSource, validateModelSource } from '../src/modeling';

const make = (fields: Record<string, unknown> = {}) => bakeModel({ version: 1, steps: [{ op: 'rock', size: 200, seed: 4, ...fields }] });
const span = (m: ReturnType<typeof make>) => m.report.bounds.size;

describe('the rock step', () => {
    it('makes a closed stone of every kind, as long as asked and part under y 0', () => {
        for (const kind of ROCK_KINDS) {
            const m = make({ kind });
            expect(m.report.openEdges, kind).toBe(0);
            expect(Math.max(...span(m)), kind).toBeGreaterThan(196);
            expect(Math.max(...span(m)), kind).toBeLessThan(206);
            // What is under the ground is the share its kind sinks, of its own height.
            const { min, size } = m.report.bounds;
            expect(-min[1] / size[1], kind).toBeGreaterThan(ROCK_HABITS[kind].sink * 0.6);
            expect(-min[1] / size[1], kind).toBeLessThan(ROCK_HABITS[kind].sink * 1.5 + 0.02);
            expect(m.poly.faces.every((f) => f.tag === 'rock' && f.color), kind).toBe(true);
        }
    });

    it('is the same stone for the same numbers, and another for another seed', () => {
        expect(make().poly.positions).toEqual(make().poly.positions);
        expect(make({ seed: 5 }).poly.positions).not.toEqual(make().poly.positions);
    });

    it('takes its build from three sizes, each side as long as asked', () => {
        const [w, h, d] = span(make({ size: [300, 80, 150] }));
        expect(Math.abs(w - 300)).toBeLessThan(8);
        expect(Math.abs(h - 80)).toBeLessThan(5);
        expect(Math.abs(d - 150)).toBeLessThan(6);
    });

    it('coarsens to the same stone at the same size, four times over', () => {
        const all = [0, 1, 2, 3].map((detail) => make({ detail }));
        const counts = all.map((m) => m.report.triangles);
        expect(counts[0]).toBeLessThan(450);
        expect(counts[1]).toBeLessThan(1600);
        expect(counts[2]).toBeGreaterThan(3000);
        expect(counts[2]).toBeLessThan(11000);
        expect(counts[3]).toBeGreaterThan(40000);
        for (let i = 1; i < 4; i++) expect(counts[i]).toBeGreaterThan(counts[i - 1]! * 2);
        // A far rock that stood taller or lower than the near one would jump as it swapped.
        const near = all[2]!.report.bounds;
        for (const m of all) {
            for (let k = 0; k < 3; k++) {
                expect(Math.abs(m.report.bounds.min[k]! - near.min[k]!)).toBeLessThan(200 * 0.035);
                expect(Math.abs(m.report.bounds.max[k]! - near.max[k]!)).toBeLessThan(200 * 0.035);
            }
        }
    });

    it('breaks along flat faces: fresh from the quarry it has edges, and worn to a river stone it has none', () => {
        // An edge is where two neighbouring triangles turn sharply from each other.
        const sharp = (m: ReturnType<typeof make>): number => {
            const P = m.poly.positions, normal = (v: number[]) => {
                const [a, b, c] = [P[v[0]!]!, P[v[1]!]!, P[v[2]!]!];
                const n = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
                const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
                return [n[0]! / l, n[1]! / l, n[2]! / l];
            };
            const first = new Map<string, number[]>();
            let turned = 0;
            for (const f of m.poly.faces) {
                const n = normal(f.v);
                for (let i = 0; i < 3; i++) {
                    const [a, b] = [f.v[i]!, f.v[(i + 1) % 3]!], key = a < b ? `${a}:${b}` : `${b}:${a}`, other = first.get(key);
                    if (!other) first.set(key, n);
                    else if (n[0]! * other[0]! + n[1]! * other[1]! + n[2]! * other[2]! < Math.cos(Math.PI / 4)) turned++;
                }
            }
            return turned;
        };
        const plain = { chips: 0, rough: 0, lumps: 0, strata: 0, cuts: 12 };
        expect(sharp(make({ ...plain, wear: 0 }))).toBeGreaterThan(60);
        expect(sharp(make({ ...plain, wear: 1 }))).toBe(0);
    });

    it('grows moss on what faces the sky, tagged for a later step to name', () => {
        const m = make({ moss: 0.6 });
        const moss = m.poly.faces.filter((f) => f.tag === 'moss');
        expect(moss.length).toBeGreaterThan(100);
        expect(moss.length).toBeLessThan(m.poly.faces.length * 0.6);
        expect(moss.every((f) => f.color![1] > f.color![0] && f.color![1] > f.color![2])).toBe(true);
        expect(make().poly.faces.some((f) => f.tag === 'moss')).toBe(false);
    });

    it('is thinned and its chips kept in a normal map, as a game draws it', () => {
        const m = bakeModel({ version: 1, normalBake: { size: 128 }, steps: [{ op: 'rock', size: 2, detail: 3, seed: 2 }, { op: 'decimate', triangles: 1200 }] });
        expect(m.report.triangles).toBeLessThan(1300);
        expect(m.detail?.high.faces.length).toBeGreaterThan(40000);
    });

    it('says what is wrong with what it was given', () => {
        const bad = (fields: Record<string, unknown>) => () => make(fields);
        expect(bad({ kind: 'granite' })).toThrow(/boulder, slab, pebble, shard, column, crag/);
        expect(bad({ size: 0 })).toThrow(/above 0/);
        expect(bad({ wear: 2 })).toThrow(/wear 2 must be 0..1/);
        expect(bad({ detail: 4 })).toThrow(/detail is 3/);
        expect(bad({ cuts: 100 })).toThrow(/0..64/);
        expect(() => validateModelSource({ version: 1, steps: [{ op: 'rock' }] })).toThrow(/size/);
    });
});

describe('rock of several stones', () => {
    const form = (name: string, fields: Record<string, unknown> = {}) => bakeModel({ version: 1, steps: [{ op: 'rock', size: 600, form: name, seed: 4, detail: 1, ...fields }] });
    /** Whether the model is solid at a place: a ray up from it leaves through the skin an odd number of times. */
    const solidAt = (m: ReturnType<typeof form>, at: readonly [number, number, number]): boolean => {
        let crossings = 0;
        const P = m.poly.positions;
        for (const f of m.poly.faces) {
            for (let i = 1; i + 1 < f.v.length; i++) {
                const [a, b, c] = [P[f.v[0]!]!, P[f.v[i]!]!, P[f.v[i + 1]!]!];
                const d = (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
                if (Math.abs(d) < 1e-12) continue;
                const u = ((at[0] - a[0]) * (c[2] - a[2]) - (at[2] - a[2]) * (c[0] - a[0])) / d;
                const v = ((b[0] - a[0]) * (at[2] - a[2]) - (b[2] - a[2]) * (at[0] - a[0])) / d;
                if (u < 0 || v < 0 || u + v > 1) continue;
                if (a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]) > at[1]) crossings++;
            }
        }
        return crossings % 2 === 1;
    };

    it('makes one closed skin of every form, as long as asked', () => {
        for (const name of OUTCROP_FORMS) {
            const m = form(name);
            expect(m.report.openEdges, name).toBe(0);
            expect(Math.abs(Math.max(...m.report.bounds.size) - 600), name).toBeLessThan(6);
            expect(m.report.bounds.min[1], name).toBeLessThan(0);
            expect(m.poly.faces.every((f) => f.tag === 'rock'), name).toBe(true);
        }
    });

    it('is made at every detail, the far one leaving out the stones too small to see', () => {
        for (const name of OUTCROP_FORMS) for (const detail of [0, 2]) {
            const m = form(name, { detail });
            expect(m.report.openEdges, `${name} ${detail}`).toBe(0);
        }
        expect(form('pile', { count: 16, detail: 0 }).report.openEdges).toBe(0);
    });

    it('keeps the edges its stones broke along: a pile of fresh blocks has arrises, where a skin of clay would have none', () => {
        // Faces that meet at more than forty-five degrees, as a share of all that meet.
        const creased = (m: ReturnType<typeof form>): number => {
            const P = m.poly.positions, first = new Map<string, number[]>();
            let sharp = 0, all = 0;
            for (const f of m.poly.faces) {
                const [a, b, c] = [P[f.v[0]!]!, P[f.v[1]!]!, P[f.v[f.v.length - 1]!]!];
                const n = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
                const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
                for (let i = 0; i < f.v.length; i++) {
                    const [p, q] = [f.v[i]!, f.v[(i + 1) % f.v.length]!], key = p < q ? `${p}:${q}` : `${q}:${p}`, other = first.get(key);
                    if (!other) { first.set(key, [n[0]! / l, n[1]! / l, n[2]! / l]); continue; }
                    all++;
                    if ((n[0]! * other[0]! + n[1]! * other[1]! + n[2]! * other[2]!) / l < Math.cos(Math.PI / 4)) sharp++;
                }
            }
            return sharp / all;
        };
        const plain = { chips: 0, rough: 0, lumps: 0, strata: 0, detail: 2 };
        expect(creased(form('pile', { ...plain, wear: 0, blocky: 1 }))).toBeGreaterThan(creased(form('pile', { ...plain, wear: 1 })) * 2);
        expect(form('pile', plain).poly.faces.some((f) => f.smooth)).toBe(false);
    });

    it('has a way through an arch and air under an overhang, which one stone cannot have', () => {
        const arch = form('arch', { size: [600, 420, 240] });
        // Low in the middle is the opening, and over it the span.
        expect(solidAt(arch, [0, 60, 0])).toBe(false);
        expect(solidAt(arch, [0, 370, 0])).toBe(true);
        expect(solidAt(arch, [-250, 60, 0])).toBe(true);
        const over = form('overhang', { size: [600, 480, 420] });
        // Out under the cap there is nothing, and the cap is over it.
        expect(solidAt(over, [200, 80, 0])).toBe(false);
        expect(solidAt(over, [150, 380, 0])).toBe(true);
    });

    it('stands a stack under a cap wider than the worn bed beneath it, not stones of one width piled', () => {
        // Tiers all one width with the cap the same again read as boxes stacked, and from afar as a box hanging in the air.
        const ratios = [1, 2, 3, 4, 5, 6].map((seed) => {
            const P = form('stack', { size: [800, 2400, 800], count: 5, seed }).poly.positions;
            const top = Math.max(...P.map((p) => p[1]));
            const width = (from: number, to: number): number => {
                const at = P.filter((p) => p[1] > from * top && p[1] < to * top);
                const span = (k: number) => Math.max(...at.map((p) => p[k]!)) - Math.min(...at.map((p) => p[k]!));
                return (span(0) + span(2)) / 2;
            };
            return width(0.86, 0.97) / width(0.6, 0.76);
        });
        for (const ratio of ratios) expect(ratio).toBeGreaterThan(1.15);
        expect(ratios.reduce((a, b) => a + b) / ratios.length).toBeGreaterThan(1.3);
    });

    it('is the same outcrop for the same numbers and at every detail the same size', () => {
        expect(form('pile').poly.positions).toEqual(form('pile').poly.positions);
        expect(form('pile', { seed: 9 }).poly.positions).not.toEqual(form('pile').poly.positions);
        const far = form('stack', { detail: 0 }), near = form('stack', { detail: 2 });
        expect(far.report.triangles).toBeLessThan(near.report.triangles / 4);
        for (let k = 0; k < 3; k++) expect(Math.abs(far.report.bounds.size[k]! - near.report.bounds.size[k]!)).toBeLessThan(600 * 0.04);
    });

    it('heaps as many stones as asked, and more stones is more rock', () => {
        const few = form('pile', { count: 3 }), many = form('pile', { count: 12 });
        expect(many.report.warnings.join(' ')).toMatch(/12 stones of boulder/);
        expect(few.report.warnings.join(' ')).toMatch(/3 stones of boulder/);
    });

    it('takes a stone as a part of an organic body, to be set and carved by hand', () => {
        const m = bakeModel({ version: 1, steps: [{ op: 'organic', resolution: 40, parts: [
            { shape: 'rock', size: [4, 3, 2], kind: 'crag', seed: 2 },
            { shape: 'sphere', radius: 0.8, at: [0, -0.6, 0], subtract: true },
        ] }] });
        expect(m.report.openEdges).toBe(0);
        expect(m.report.bounds.size[0]).toBeGreaterThan(3.6);
        expect(solidAt(m, [0, -0.6, 0])).toBe(false);
        expect(() => validateModelSource({ version: 1, steps: [{ op: 'organic', parts: [{ shape: 'rock', size: [1, 1, 1], kind: 'granite' }] }] })).not.toThrow();
        expect(() => bakeModel({ version: 1, steps: [{ op: 'organic', parts: [{ shape: 'rock', size: [1, 1, 1], kind: 'granite' }] }] })).toThrow(/boulder, slab/);
    });

    it('beds and chips a stone part as the rock step does, from the numbers written on the part', () => {
        // A hoodoo built by hand (a column under a cap) was clay: its stones took only a kind and a seed.
        const column = (stone: Record<string, unknown>) => bakeModel({ version: 1, steps: [{ op: 'organic', resolution: 48, parts: [
            { shape: 'rock', size: [2, 6, 2], kind: 'column', seed: 4, ...stone },
        ] }] });
        const plain = column({ strata: 0, chips: 0 }), bedded = column({ strata: 1, layers: 10, chips: 0 });
        expect(bedded.report.openEdges).toBe(0);
        const widths = (m: ReturnType<typeof column>) => {
            const out = new Map<number, number>();
            for (const [x, y, z] of m.poly.positions) { const band = Math.round(y * 4); out.set(band, Math.max(out.get(band) ?? 0, Math.hypot(x, z))); }
            return [...out.values()];
        };
        const spread = (w: number[]) => Math.max(...w) - Math.min(...w);
        expect(spread(widths(bedded))).toBeGreaterThan(spread(widths(plain)));
        expect(() => validateModelSource({ version: 1, steps: [{ op: 'organic', parts: [{ shape: 'rock', size: [1, 1, 1], strata: 0.8, layers: 6, wear: 0.3, chips: 0.4 }] }] })).not.toThrow();
        expect(() => validateModelSource({ version: 1, steps: [{ op: 'organic', parts: [{ shape: 'rock', size: [1, 1, 1], cuts: 2.5 }] }] })).toThrow(/cuts must be a whole number/);
    });

    it('says what does not go together', () => {
        expect(() => form('heap')).toThrow(/pile, arch, overhang, stack, wall/);
        expect(() => form('arch', { count: 3 })).toThrow(/an arch is one piece/);
        expect(() => form('pile', { opening: 0.5 })).toThrow(/arch or an overhang/);
        expect(() => form('pile', { flat: 0.5 })).toThrow(/one stone's/);
        expect(() => bakeModel({ version: 1, steps: [{ op: 'rock', size: 2, count: 4 }] })).toThrow(/goes with `form`/);
    });
});

describe('a wall of cliff', () => {
    const [w, h, d] = [800, 600, 240];
    const wall = (fields: Record<string, unknown> = {}) => bakeModel({ version: 1, steps: [{ op: 'rock', form: 'wall', size: [w, h, d], seed: 4, detail: 1, sink: 0, ...fields }] });
    /** How far forward the rock reaches at a place along the wall and up it: the furthest vertex near that place. */
    const front = (m: ReturnType<typeof wall>, x: number, y: number, within = 30): number => {
        let most = -Infinity;
        for (const p of m.poly.positions) if (Math.abs(p[0] - x) < within && Math.abs(p[1] - y) < within) most = Math.max(most, p[2]);
        return most;
    };

    it('is a face with its back flat to the hill, as tall as asked along its middle and turned back at its ends', () => {
        const m = wall();
        expect(m.report.openEdges).toBe(0);
        const P = m.poly.positions, back = m.report.bounds.min[2];
        // The face stands well forward of that in the middle, and has come back to it by the ends.
        expect(front(m, 0, h * 0.5) - back).toBeGreaterThan(d * 0.3);
        expect(front(m, w * 0.49, h * 0.3, 12) - back).toBeLessThan(d * 0.25);
        // It keeps its height along the wall: no dome, as a single stone would be.
        const top = (x: number) => Math.max(...P.filter((p) => Math.abs(p[0] - x) < 30).map((p) => p[1]));
        for (const x of [-w * 0.25, 0, w * 0.25]) expect(top(x)).toBeGreaterThan(h * 0.72);
    });

    it('steps out and back along its beds, more the stronger they are', () => {
        // Up one line of the face, how much it moves in and out from one height to the next.
        const steps = (m: ReturnType<typeof wall>): number => {
            let sum = 0, last = NaN;
            for (let y = h * 0.2; y < h * 0.7; y += 12) {
                const z = front(m, 40, y, 14);
                if (Number.isFinite(last) && Number.isFinite(z)) sum += Math.abs(z - last);
                last = z;
            }
            return sum;
        };
        const plain = { lumps: 0, chips: 0, rough: 0 };
        expect(steps(wall({ ...plain, strata: 1 }))).toBeGreaterThan(steps(wall({ ...plain, strata: 0 })) * 1.8);
    });

    it('spends no triangles on its back or its underside, each one flat face', () => {
        const m = wall({ detail: 2 }), back = m.report.bounds.min[2], floor = m.report.bounds.min[1];
        const lying = (axis: number, at: number) => m.poly.faces.filter((f) => f.v.every((v) => Math.abs(m.poly.positions[v]![axis]! - at) < 3));
        // One face of many corners in each, and beside it only the small ones along its rim, where thousands lay before.
        for (const [axis, at] of [[2, back], [1, floor]] as const) {
            const faces = lying(axis, at);
            expect(faces.filter((f) => f.v.length > 50).length).toBe(1);
            expect(faces.length).toBeLessThan(400);
        }
        expect(m.report.openEdges).toBe(0);
    });

    it('leaves what fell from it at its foot', () => {
        expect(wall().report.warnings.join(' ')).toMatch(/6 buttresses and 5 fallen blocks/);
        expect(wall({ count: 10 }).report.warnings.join(' ')).toMatch(/10 buttresses and 7 fallen blocks/);
    });
});

describe("the grain of a rock's stone", () => {
    it('is a grey picture that repeats with no seam and leaves the paint as it was on the whole', () => {
        for (const kind of ROCK_KINDS) {
            const size = 128, rgba = rockGrainPicture(size, rockGrainOf({ op: 'rock', kind, seed: 2 }, 2));
            const at = (x: number, y: number): number => rgba[(((y + size) % size) * size + ((x + size) % size)) * 4]!;
            let sum = 0, across = 0, within = 0;
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) sum += at(x, y);
                // The step over the picture's edge is no larger than a step anywhere else in it.
                across += Math.abs(at(-1, y) - at(0, y)) + Math.abs(at(y, -1) - at(y, 0));
                within += Math.abs(at(40, y) - at(41, y)) + Math.abs(at(y, 40) - at(y, 41));
            }
            expect(Math.abs(sum / (size * size) - 128), kind).toBeLessThan(4);
            expect(across, kind).toBeLessThan(within * 1.6 + size);
            expect(rgba.every((v, n) => n % 4 === 3 ? v === 255 : v === rgba[n - (n % 4)]), kind).toBe(true);
        }
    });

    it('is laminated where the stone is bedded, and not where it is not', () => {
        // Laminations run along the picture: it changes more from row to row than from column to column.
        const lean = (kind: string): number => {
            const size = 128, rgba = rockGrainPicture(size, rockGrainOf({ op: 'rock', kind, seed: 2 }, 2));
            let rows = 0, columns = 0;
            for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
                rows += Math.abs(rgba[((y + 1) * size + x) * 4]! - rgba[(y * size + x) * 4]!);
                columns += Math.abs(rgba[(y * size + x + 1) * 4]! - rgba[(y * size + x) * 4]!);
            }
            return rows / columns;
        };
        expect(lean('slab')).toBeGreaterThan(lean('pebble') * 1.15);
        expect(lean('pebble')).toBeLessThan(1.1);
    });

    it('comes with a rock, sized to it, and stands aside for a grain the source lays itself', () => {
        const m = bakeModel({ version: 1, steps: [{ op: 'rock', size: 300, kind: 'slab' }] });
        expect(m.grain).toMatchObject({ kind: 'slab', bedded: 1 });
        expect(m.grain!.size).toBeGreaterThan(90);
        expect(m.grain!.size).toBeLessThan(150);
        const doc = modelMaterialDoc(rockMaterialSource({ version: 1, steps: [] }, m.grain!, 'slab_grain.png'), true, {})!;
        expect(doc.properties).toMatchObject({ u_detailMap: 'slab_grain.png', u_detailSize: m.grain!.size });
        expect(bakeModel({ version: 1, steps: [{ op: 'rock', size: 300, form: 'wall' }] }).grain).toMatchObject({ kind: 'crag', bedded: 0.8 });
        expect(bakeModel({ version: 1, material: { detail: { texture: 'assets/mine.png', size: 50 } }, steps: [{ op: 'rock', size: 300 }] }).grain).toBeUndefined();
        expect(bakeModel({ version: 1, steps: [{ op: 'box', size: 1 }] }).grain).toBeUndefined();
    });

    it('is tuned by a strength and a bump the source gives alone, which a rebake keeps', () => {
        const source = { version: 1, material: { detail: { strength: 0.8, bump: 1.2 } }, steps: [{ op: 'rock', size: 300, kind: 'slab' }] };
        const m = bakeModel(source);
        expect(m.grain).toMatchObject({ kind: 'slab' });
        const doc = modelMaterialDoc(rockMaterialSource(source as never, m.grain!, 'slab_grain.png'), true, {})!;
        expect(doc.properties).toMatchObject({ u_detailMap: 'slab_grain.png', u_detailSize: m.grain!.size, u_detailStrength: 0.8, u_detailBump: 1.2 });
        // One of the two alone leaves the other as the stone's.
        const half = modelMaterialDoc(rockMaterialSource({ version: 1, material: { detail: { bump: 1.5 } }, steps: [] }, m.grain!, 'slab_grain.png'), true, {})!;
        expect(half.properties).toMatchObject({ u_detailStrength: m.grain!.strength, u_detailBump: 1.5 });
        // With no rock there is no grain to tune, and half a picture is no picture.
        expect(() => bakeModel({ version: 1, material: { detail: { strength: 0.8 } }, steps: [{ op: 'box', size: 100 }] })).toThrow(/has no rock/);
        expect(() => bakeModel({ version: 1, material: { detail: { texture: 'assets/mine.png' } }, steps: [{ op: 'rock', size: 300 }] })).toThrow(/material.detail must be/);
    });

    it('fades into the ground it stands on when the source asks, by the Ground Blend shader, and keeps its grain', () => {
        const source = { version: 1, material: { ground: { blend: 60, noise: 0.4 } }, steps: [{ op: 'rock', size: 300, kind: 'slab' }] };
        const m = bakeModel(source);
        const doc = modelMaterialDoc(rockMaterialSource(source as never, m.grain!, 'slab_grain.png'), true, {})!;
        expect(doc.shader).toBe('builtin:ground-blend');
        expect(doc.properties).toMatchObject({ u_blendDistance: 60, u_blendNoise: 0.4, u_blendNoiseScale: 40, u_detailMap: 'slab_grain.png' });
        // Without it a rock is the Model shader's, with no fade written.
        const plain = modelMaterialDoc(rockMaterialSource({ version: 1, steps: [] }, m.grain!, 'slab_grain.png'), true, {})!;
        expect(plain.shader).toBe('builtin:model');
        expect(plain.properties).not.toHaveProperty('u_blendDistance');
        // A fade needs a height, and a blended or swaying surface cannot have one.
        expect(() => validateModelSource({ version: 1, material: { ground: {} }, steps: [] })).toThrow(/material.ground must be/);
        expect(() => validateModelSource({ version: 1, material: { ground: { blend: 40 }, alpha: 'blend' }, steps: [] })).toThrow(/opaque surface/);
        // A tree's foot fades by Tree Ground, which keeps its sway; its far cards stay plain Tree.
        const tree = modelMaterialDoc({ version: 1, material: { ground: { blend: 40 } }, steps: [] } as never, true, { sway: { height: 500, wind: 1 } })!;
        expect(tree.shader).toBe('builtin:tree-ground');
        expect(tree.properties).toMatchObject({ u_blendDistance: 40, u_treeHeight: 500 });
        const far = treeFarMaterialDoc({ version: 1, material: { ground: { blend: 40 } }, steps: [] } as never, {}, 'far_normal.png');
        expect(far.shader).toBe('builtin:model');
        expect((far.properties as Record<string, unknown>).u_blendDistance).toBeUndefined();
        const farSway = treeFarMaterialDoc({ version: 1, material: { ground: { blend: 40 } }, steps: [] } as never, { sway: { height: 500, wind: 1 } }, 'far_normal.png');
        expect(farSway.shader).toBe('builtin:tree');
        expect(() => modelMaterialDoc({ version: 1, material: { ground: { blend: 40 } }, steps: [] } as never, true, { emissive: 'glow.png' })).toThrow(/no texture for a painted glow/);
    });
});

describe('how a stone has weathered', () => {
    it('is pale along the edges it broke on and dark in its hollows, and one flat grey when told not to tone it', () => {
        const plain = { chips: 0, rough: 0, lumps: 0, strata: 0, wear: 0, cuts: 12, color: [0.4, 0.4, 0.4] };
        const reds = (m: ReturnType<typeof make>) => m.poly.faces.map((f) => f.color![0]);
        const toned = reds(make({ ...plain, tones: 1 })), flat = reds(make({ ...plain, tones: 0 }));
        expect(Math.max(...flat) - Math.min(...flat)).toBeLessThan(1e-6);
        // An arris is well lighter than the paint; most of a flat face is near it.
        expect(Math.max(...toned)).toBeGreaterThan(0.4 * 1.3);
        expect(toned.filter((r) => r > 0.4 * 1.25).length).toBeLessThan(toned.length * 0.3);
        // Where stone meets stone in a pile is darker than anywhere on a stone alone.
        const pile = bakeModel({ version: 1, steps: [{ op: 'rock', form: 'pile', size: 600, seed: 4, detail: 1, color: [0.4, 0.4, 0.4], tones: 1 }] });
        expect(Math.min(...pile.poly.faces.map((f) => f.color![0]))).toBeLessThan(0.4 * 0.6);
    });

    it('gives stones joined by hand their grey and the model their grain', () => {
        const m = bakeModel({ version: 1, steps: [{ op: 'organic', resolution: 32, parts: [{ shape: 'rock', size: [4, 3, 2], kind: 'slab', seed: 2 }, { shape: 'rock', size: [2, 2, 2], at: [1.5, 1, 0] }] }] });
        expect(m.poly.faces.every((f) => f.color && Math.abs(f.color[0] - 0.34) < 1e-6)).toBe(true);
        expect(m.grain).toMatchObject({ kind: 'slab', bedded: 1 });
    });
});
