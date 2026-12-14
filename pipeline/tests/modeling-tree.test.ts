// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The tree step: one step grows a whole tree, the same numbers the same tree, at three levels of detail.
 */
import { describe, expect, it } from 'vitest';
import { bakeModel, modelMaterialDoc, treeLeafPicture, treeNormalPicture, TREE_HABITS, TREE_LEAVES, TREE_SHAPES, TREE_SPECIES } from '../src/modeling';
import { MeshChannel } from '../../sdk/src/asset/meshFormat';

const grow = (fields: Record<string, unknown>) => bakeModel({ version: 1, steps: [{ op: 'tree', height: 1000, seed: 4, ...fields }] });
const tagged = (m: ReturnType<typeof grow>, tag: string) => m.poly.faces.filter((f) => f.tag === tag);

describe('the tree step', () => {
    it('grows wood and a crown of leaf cards, standing on y 0 and as tall as asked', () => {
        const m = grow({});
        expect(tagged(m, 'bark').length).toBeGreaterThan(50);
        const leaves = tagged(m, 'leaf');
        // Cards: four corners each, mapped into the sprig, and the model says it has them.
        expect(leaves.length).toBeGreaterThan(60);
        expect(leaves.every((f) => f.v.length === 4 && f.cornerUvs?.length === 4)).toBe(true);
        expect(m.leaves).toBe(true);
        // The wood reads the bark along the picture's top (a v near 1: v runs up from the picture's foot), and not one place of it:
        // the grain runs along a limb and round it.
        const bark = tagged(m, 'bark').flatMap((f) => [...(f.cornerUvs ?? [])]);
        expect(bark.length).toBeGreaterThan(150);
        // Along a limb the bark runs on past the picture's side, where it comes round; round it, it stays in its band.
        expect(bark.every((uv) => uv[0] >= 0 && uv[1] > 0.88 && uv[1] < 1)).toBe(true);
        expect(Math.max(...bark.map((uv) => uv[0]))).toBeGreaterThan(1.5);
        // And it holds the frame the relief of its picture is read in.
        expect(m.relief).toBe(true);
        expect(Math.max(...bark.map((uv) => uv[0])) - Math.min(...bark.map((uv) => uv[0]))).toBeGreaterThan(0.5);
        expect(Math.max(...bark.map((uv) => uv[1])) - Math.min(...bark.map((uv) => uv[1]))).toBeGreaterThan(0.07);
        // A card shows the square under it, and nothing of the bark.
        expect(leaves.every((f) => f.cornerUvs!.every((uv) => uv[1] < 0.79 && uv[1] > 0.05 && uv[0] > 0.1))).toBe(true);
        const { min, max } = m.report.bounds;
        expect(min[1]).toBeLessThan(0);
        expect(max[1]).toBeGreaterThan(800);
        expect(max[1]).toBeLessThan(1300);
    });

    it('is the same tree for the same numbers, and another for another seed', () => {
        expect(grow({}).poly.positions).toEqual(grow({}).poly.positions);
        expect(grow({ seed: 5 }).poly.positions).not.toEqual(grow({}).poly.positions);
    });

    it('thins with detail: fewer cards at 1, and at 0 one solid body with no cards', () => {
        const full = grow({}), mid = grow({ detail: 1 }), far = grow({ detail: 0 });
        expect(tagged(mid, 'leaf').length).toBeLessThan(tagged(full, 'leaf').length);
        expect(far.leaves).toBeUndefined();
        expect(far.report.triangles).toBeLessThan(full.report.triangles);
        // Drawn with the near trees' cut-out material, a far tree must not have holes: every face reads what is solid, the
        // bark or the white under it, both in bands right across the picture's top.
        expect(far.poly.faces.every((f) => f.cornerUvs?.every((uv) => uv[1] > 0.8))).toBe(true);
        expect(tagged(far, 'leaf').every((f) => f.cornerUvs!.every((uv) => uv[1] > 0.8 && uv[1] < 0.88))).toBe(true);
        // Thinned, wood keeps each corner's own place in the bark, and a card its light.
        const thin = bakeModel({ version: 1, steps: [{ op: 'tree', height: 1000, seed: 4 }, { op: 'decimate', faces: 'bark', triangles: 120 }] });
        const kept = tagged(thin, 'bark');
        // Not down to what was asked: the bark starts again where a limb leaves the trunk and where its band comes round, and a
        // corner on such a line is kept.
        expect(kept.length).toBeLessThan(1000);
        expect(kept.every((f) => f.cornerUvs?.length === 3 && f.cornerUvs.every((uv) => uv[1] > 0.88))).toBe(true);
        expect(kept.some((f) => f.cornerUvs![0]![0] !== f.cornerUvs![1]![0])).toBe(true);
        expect(tagged(thin, 'leaf').every((f) => f.cornerNormals?.length === 4)).toBe(true);
    });

    it('grows every shape, solid crowns when asked, and refuses what it does not know', () => {
        for (const shape of TREE_SHAPES) expect(grow({ shape, detail: 1 }).report.triangles, shape).toBeGreaterThan(40);
        expect(grow({ leaves: 'solid' }).leaves).toBeUndefined();
        expect(() => grow({ shape: 'palm' })).toThrow(/round, tall, flat, bush, cone/);
        expect(() => grow({ detail: 3 })).toThrow(/detail/);
        expect(() => grow({ height: 0 })).toThrow(/height/);
    });

    it('cuts the skin of a tree by shape where its bark starts again, and leaves it closed', () => {
        for (const shape of ['round', 'flat', 'cone'] as const) {
            const poly = bakeModel({ version: 1, steps: [{ op: 'tree', height: 1000, shape, seed: 2 }] }).poly;
            const bark = poly.faces.filter((f) => f.tag === 'bark');
            // The wood is one closed skin: whatever a cut put on an edge, the face across that edge has too.
            const sides = new Set<string>();
            for (const f of bark) for (let i = 0; i < f.v.length; i++) sides.add(`${f.v[i]}>${f.v[(i + 1) % f.v.length]}`);
            let open = 0;
            for (const side of sides) { const [a, b] = side.split('>'); if (!sides.has(`${b}>${a}`)) open++; }
            expect(open, shape).toBe(0);
            // The band comes round at a line the faces end on: corners lie on its two edges, and no face is drawn out to reach one.
            const top = 1 - 0.012, foot = 1 - 0.12 + 0.012;
            const onEdge = bark.filter((f) => f.cornerUvs!.some((uv) => Math.abs(uv[1] - top) < 1e-9) || f.cornerUvs!.some((uv) => Math.abs(uv[1] - foot) < 1e-9));
            expect(onEdge.length, shape).toBeGreaterThan(40);
            // Each time round, the band is read a third of the picture further along: across a line where it comes round, the two
            // faces on a shared edge read places a third apart (or a whole number of thirds: three bands on it is back in step).
            const sideAt = new Map<string, number>();
            for (const f of bark) for (let i = 0; i < f.v.length; i++) { const j = (i + 1) % f.v.length; if (Math.abs(f.cornerUvs![i]![1] - foot) < 2e-3 && Math.abs(f.cornerUvs![j]![1] - foot) < 2e-3) sideAt.set(`${f.v[i]}>${f.v[j]}`, f.cornerUvs![i]![0]); }
            let stepped = 0, met = 0;
            for (const f of bark) for (let i = 0; i < f.v.length; i++) {
                const j = (i + 1) % f.v.length, other = sideAt.get(`${f.v[j]}>${f.v[i]}`);
                if (other === undefined || Math.abs(f.cornerUvs![i]![1] - top) > 2e-3 || Math.abs(f.cornerUvs![j]![1] - top) > 2e-3) continue;
                met++;
                const thirds = (f.cornerUvs![j]![0] - other) * 3;
                if (Math.abs(thirds - Math.round(thirds)) < 0.05 && Math.abs(Math.round(thirds) - 1) % 3 === 0) stepped++;
            }
            expect(met, shape).toBeGreaterThan(20);
            expect(stepped, shape).toBeGreaterThan(met * 0.9);
            for (const f of bark) {
                const round = f.cornerUvs!.map((uv) => uv[1]), flat = Math.max(...round) - Math.min(...round) < 1e-9;
                // A face with the whole band's edge for every corner has been pressed flat against it.
                expect(flat && f.v.length > 2 && (Math.abs(round[0]! - top) < 1e-9 || Math.abs(round[0]! - foot) < 1e-9) && new Set(f.cornerUvs!.map((uv) => uv[0].toFixed(6))).size > 2, shape).toBe(false);
            }
        }
    });

    it('draws a tuft clear all round, with bark and solid white along the top of the picture', () => {
        const size = 256, p = treeLeafPicture(size), at = (x: number, y: number, k: number) => p[(y * size + x) * 4 + k]!;
        // The square a card shows: x 0.14..0.86, y 0.22..0.94. A leaf on its rim is a leaf cut by a straight line.
        const x0 = Math.round(size * 0.14), x1 = Math.round(size * 0.86), y0 = Math.round(size * 0.22), y1 = Math.round(size * 0.94);
        let clear = 0, solid = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { if (at(x, y, 3) === 0) clear++; else if (at(x, y, 3) > 200) solid++; }
        for (let i = 0; i < x1 - x0; i++) for (let k = 0; k < 4; k++) {
            expect(at(x0 + i, y0 + k, 3) + at(x0 + i, y1 - 1 - k, 3) + at(x0 + k, y0 + i, 3) + at(x1 - 1 - k, y0 + i, 3)).toBe(0);
        }
        expect(clear).toBeGreaterThan((x1 - x0) * (y1 - y0) * 0.3);
        expect(solid).toBeGreaterThan((x1 - x0) * (y1 - y0) * 0.25);
        // Nothing lies along the foot of the picture, which a card reading its lowest row would meet the top band through.
        for (let x = 0; x < size; x++) for (let y = y1 + 2; y < size; y++) expect(at(x, y, 3)).toBe(0);
        // The two bands across the top are solid everywhere a face reads them: bark, which has light and dark in it, and under it white.
        const tones = new Set<number>();
        for (let y = 0; y < size * 0.12 - 1; y++) for (let x = 0; x < size; x++) { expect(at(x, y, 3)).toBe(255); tones.add(at(x, y, 0)); }
        expect(Math.max(...tones) - Math.min(...tones)).toBeGreaterThan(100);
        for (let y = Math.ceil(size * 0.12) + 1; y < size * 0.2 - 1; y++) for (let x = 0; x < size; x++) expect(at(x, y, 0) + at(x, y, 3)).toBe(510);
        // The bark meets itself from one side of the picture to the other, and from the foot of its band to the top a third of the
        // picture further along: it is laid along a stem and round it again and again, each time round moved on by that, so no
        // ridge lies beside itself. The step over either edge is no larger than a step beside it, and in step it is far larger.
        const inset = Math.round(size * 0.012), top = inset, foot = Math.round(size * 0.12) - inset;
        let over = 0, beside = 0;
        for (let y = top; y < foot; y++) { over += Math.abs(at(size - 1, y, 0) - at(0, y, 0)); beside += Math.abs(at(40, y, 0) - at(41, y, 0)); }
        expect(over).toBeLessThan(beside * 2.5 + size);
        // Round the stem, on a picture whose side divides by three, so the step is a whole number of its pixels.
        const wide = 768, big = treeLeafPicture(wide), from = Math.round(wide * 0.012), to = Math.round(wide * 0.12) - from, grey = (x: number, y: number): number => big[(y * wide + x % wide) * 4]!;
        let moved = 0, inStep = 0, next = 0;
        for (let x = 0; x < wide; x++) { moved += Math.abs(grey(x, to - 1) - grey(x + wide / 3, from)); inStep += Math.abs(grey(x, to - 1) - grey(x, from)); next += Math.abs(grey(x, from + 20) - grey(x, from + 21)); }
        expect(moved).toBeLessThan(next * 1.5 + wide);
        expect(inStep).toBeGreaterThan(moved * 2);
        // A birch's bark is pale with dark marks; smooth bark is one tone.
        const tone = (bark: 'banded' | 'smooth') => { const q = treeLeafPicture(size, bark), all: number[] = []; for (let y = 2; y < 34; y++) for (let x = 2; x < 170; x++) all.push(q[(y * size + x) * 4]!); return all; };
        const banded = tone('banded'), smooth = tone('smooth');
        expect(banded.filter((g) => g > 220).length).toBeGreaterThan(banded.length * 0.7);
        expect(Math.min(...banded)).toBeLessThan(140);
        // Smooth bark is nearly one tone: a faint mottle and its pores, and nothing as dark as a birch's marks.
        expect(smooth.filter((g) => g > 200).length).toBeGreaterThan(smooth.length * 0.97);
    });
});

describe('a tree grown by how it branches', () => {
    const top = (m: ReturnType<typeof grow>) => m.report.bounds.max[1];
    const cards = (m: ReturnType<typeof grow>) => tagged(m, 'leaf').filter((f) => f.cornerNormals);

    it('grows every species as tall as asked, wood that reads the bark and cards that read the leaf square', () => {
        for (const species of TREE_SPECIES) {
            const m = grow({ species });
            expect(Math.abs(top(m) - 1000), species).toBeLessThan(10);
            expect(m.report.bounds.min[1], species).toBeLessThan(0);
            const bark = tagged(m, 'bark');
            expect(bark.length, species).toBeGreaterThan(100);
            // Bark runs along a stem past the picture's side, where it comes round, and stays inside its band.
            expect(bark.every((f) => f.smooth && f.cornerUvs!.every((uv) => uv[0] >= 0 && uv[1] > 0.88 && uv[1] < 1)), species).toBe(true);
            expect(Math.max(...bark.flatMap((f) => f.cornerUvs!.map((uv) => uv[0]))), species).toBeGreaterThan(1.5);
            expect(cards(m).length, species).toBeGreaterThan(8);
            expect(cards(m).every((f) => f.cornerUvs!.every((uv) => uv[0] >= 0.14 && uv[0] <= 0.86 && uv[1] >= 0.06 && uv[1] <= 0.78)), species).toBe(true);
            expect(m.leaves, species).toBe(true);
            expect(m.leafShape, species).toBe(TREE_HABITS[species].leafShape);
            expect(m.report.warnings.some((w) => w.includes(`${species} is {`)), species).toBe(true);
        }
        expect(grow({ species: 'birch' }).bark).toBe('banded');
        expect(grow({ species: 'birch', barkStyle: 'smooth', leafShape: 'lobed' })).toMatchObject({ bark: 'smooth', leafShape: 'lobed' });
    });

    it('lays the bark round every stem in step: where the band comes round, a third of the picture on, and nowhere else a break', () => {
        for (const species of ['oak', 'spruce'] as const) for (const detail of [0, 1, 2]) {
            const sides = new Map<string, readonly (readonly [number, number])[]>(), quads = tagged(grow({ species, detail }), 'bark').filter((f) => f.v.length === 4);
            for (const f of quads) for (let i = 0; i < 4; i++) sides.set(`${f.v[i]}>${f.v[(i + 1) % 4]}`, [f.cornerUvs![i]!, f.cornerUvs![(i + 1) % 4]!]);
            let joined = 0, comesRound = 0;
            for (const [side, [a, b]] of sides) {
                const [from, to] = side.split('>'), other = sides.get(`${to}>${from}`);
                if (!other) continue;
                // The face across this side has the same two corners the other way about.
                for (const [mine, theirs] of [[a!, other[1]!], [b!, other[0]!]] as const) {
                    const thirds = (mine[0] - theirs[0]) * 3, whole = Math.round(thirds);
                    expect(Math.abs(thirds - whole), `${species} ${detail}`).toBeLessThan(1e-6);
                    // The same place in the band is the same place along it; the band's other edge is a third on, or two, never none.
                    if (Math.abs(mine[1] - theirs[1]) < 1e-9) expect(whole, `${species} ${detail}`).toBe(0);
                    else { expect(((whole % 3) + 3) % 3, `${species} ${detail}`).not.toBe(0); comesRound++; }
                    joined++;
                }
            }
            expect(joined, `${species} ${detail}`).toBeGreaterThan(30);
            expect(comesRound, `${species} ${detail}`).toBeGreaterThan(8);
        }
    });

    it('is the same tree at every detail: the trunk in one place, half the cards at 1, one solid body at 0', () => {
        const full = grow({ species: 'oak' }), mid = grow({ species: 'oak', detail: 1 }), far = grow({ species: 'oak', detail: 0 });
        expect(grow({ species: 'oak' }).poly.positions).toEqual(full.poly.positions);
        expect(grow({ species: 'oak', seed: 9 }).poly.positions).not.toEqual(full.poly.positions);
        // The first ring of the trunk is the first thing built, whatever else is drawn.
        for (const k of [0, 1, 2]) expect(mid.poly.positions[0]![k]).toBeCloseTo(full.poly.positions[0]![k]!, 6);
        expect(cards(mid).length).toBeGreaterThan(cards(full).length * 0.4);
        expect(cards(mid).length).toBeLessThan(cards(full).length * 0.6);
        expect(tagged(mid, 'bark').length).toBeLessThan(tagged(full, 'bark').length * 0.4);
        expect(far.leaves).toBeUndefined();
        expect(far.report.triangles).toBeLessThan(120);
        expect(far.poly.faces.every((f) => f.cornerUvs?.every((uv) => uv[1] > 0.8))).toBe(true);
        expect(tagged(far, 'leaf').every((f) => f.cornerUvs!.every((uv) => uv[1] > 0.8 && uv[1] < 0.88))).toBe(true);
        // The far crown stands where the near one does.
        expect(Math.abs(far.report.bounds.max[0] - full.report.bounds.max[0])).toBeLessThan(250);
        const solid = grow({ species: 'oak', leaves: 'solid' });
        expect(solid.leaves).toBeUndefined();
        expect(tagged(solid, 'leaf').length).toBeGreaterThan(tagged(far, 'leaf').length);
    });

    it('follows its levels: counts, a cone by lengths, droop that hangs and lifts, rings, and leaves where a level says', () => {
        const said = (m: ReturnType<typeof grow>) => m.report.warnings.find((w) => w.includes('branches by level'))!;
        // Two on each of the five, and one on the leader the trunk goes on as: it bears as a limb does, a little less.
        expect(said(grow({ levels: [{ count: 5, length: 0.3 }, { count: 2 }] }))).toContain('a trunk and 5 + 11 branches');
        expect(said(grow({ levels: [{ count: 5 }], limbs: 9 }))).toContain('a trunk and 9 branches');
        // A short parent carries fewer: a cone's upper limbs have less on them than its lower.
        expect(said(grow({ fork: 1, levels: [{ count: 10, length: [0.3, 0.03] }, { count: 8 }] }))).toMatch(/10 \+ (3\d|4\d|5\d) branches/);
        const lowest = (droop: number) => grow({ fork: 0.9, leaves: 'none', levels: [{ count: 6, from: 0.9, to: 1, angle: 90, length: 0.4, droop, wander: 0 }] }).report.bounds.min[1] + grow({ fork: 0.9, leaves: 'none', levels: [{ count: 6, from: 0.9, to: 1, angle: 90, length: 0.4, droop, wander: 0 }] }).poly.positions.reduce((sum, q) => sum + q[1], 0);
        expect(lowest(150)).toBeLessThan(lowest(-60));
        // Rings: five limbs leave the trunk at one height.
        const ringed = grow({ fork: 1, leaves: 'none', levels: [{ count: 10, whorl: 5, from: 0.3, to: 0.8, angle: 90, wander: 0 }] });
        expect(tagged(ringed, 'leaf').length).toBe(0);
        expect(said(ringed)).toContain('no leaves');
        // Leaves on the level that says, and bands along a twig for what lies along it.
        const both = grow({ levels: [{ count: 4, leaves: 2 }, { count: 3, leaves: 0 }] });
        expect(cards(both).length).toBe(8);
        const fronds = grow({ leafShape: 'frond', levels: [{ count: 4 }] });
        expect(said(fronds)).toContain('4 leaf cards');
        expect(cards(fronds).length).toBeGreaterThan(4 * 8);
    });

    it('refuses what it does not know, naming what it takes', () => {
        expect(() => grow({ species: 'baobab' })).toThrow(/oak, maple, birch/);
        expect(() => grow({ species: 'oak', shape: 'round' })).toThrow(/give one/);
        expect(() => grow({ leafShape: 'needle' })).toThrow(/species/);
        expect(() => grow({ leafShape: 'star' })).toThrow(/tuft, round, lobed, needle, frond, spray/);
        expect(() => grow({ fork: 0.5 })).toThrow(/species/);
        expect(() => grow({ leaves: 'none' })).toThrow(/species/);
        expect(() => grow({ levels: [{ count: 3, sag: 20 }] })).toThrow(/unknown field "sag"; a level takes count, from, to, angle/);
        expect(() => grow({ levels: [] })).toThrow(/1 to 4 levels/);
        expect(() => grow({ levels: [{ count: 200 }, { count: 200 }] })).toThrow(/lower a count/);
    });

    it('draws each leaf inside the square a card shows, and the tuft as it always was', () => {
        const size = 256, x0 = Math.round(size * 0.14), x1 = Math.round(size * 0.86), y0 = Math.round(size * 0.22), y1 = Math.round(size * 0.94);
        expect(treeLeafPicture(size, 'furrowed', 'tuft')).toEqual(treeLeafPicture(size));
        const covers: Record<string, number> = {};
        for (const shape of TREE_LEAVES) {
            const p = treeLeafPicture(size, 'furrowed', shape);
            let solid = 0;
            // Below the two bands across the top.
            for (let y = Math.round(size * 0.2) + 1; y < size; y++) for (let x = 0; x < size; x++) {
                const a = p[(y * size + x) * 4 + 3]!, inside = x >= x0 + 4 && x < x1 - 4 && y >= y0 + 4 && y < y1 - 4;
                if (!inside) expect(a, `${shape} ${x},${y}`).toBe(0);
                else if (a > 90) solid++;
            }
            covers[shape] = solid / ((x1 - x0) * (y1 - y0));
            expect(covers[shape], shape).toBeGreaterThan(0.08);
            expect(covers[shape], shape).toBeLessThan(0.8);
        }
        // What lies along a twig stands on the foot of the square, at its middle, and reaches its top.
        for (const shape of ['needle', 'frond', 'spray'] as const) {
            const p = treeLeafPicture(size, 'furrowed', shape), a = (x: number, y: number) => p[(y * size + x) * 4 + 3]!;
            expect(a(size / 2, y1 - 40), shape).toBeGreaterThan(90);
            expect(a(size / 2, y0 + 30), shape).toBeGreaterThan(90);
            expect(a(x0 + 8, y1 - 20) + a(x1 - 9, y1 - 20), shape).toBe(0);
        }
    });
});

describe('what a tree tells the wind', () => {
    const secondUv = (m: ReturnType<typeof grow>) => m.data.channels.find((c) => c.semantic === MeshChannel.TexCoord1);

    it('says of every corner how high it is, which limb it is on and how far it swings, and which flutter', () => {
        const m = grow({ species: 'oak' });
        const of = (tag: string) => tagged(m, tag).flatMap((f) => [...f.cornerSway!]);
        const bark = of('bark'), leaf = of('leaf');
        expect(m.poly.faces.every((f) => f.cornerSway?.length === f.v.length)).toBe(true);
        // Wood does not flutter and leaves do; how high is a share of the tree, from its foot to its top.
        expect(bark.every(([up]) => up >= 0 && up <= 1)).toBe(true);
        expect(leaf.every(([up]) => up >= 2 && up <= 3)).toBe(true);
        expect(Math.min(...bark.map(([up]) => up))).toBe(0);
        expect(Math.max(...leaf.map(([up]) => up))).toBeGreaterThan(2.95);
        // The trunk is limb 0 and swings with none; every other stem is on one of the six limbs or on the leader the trunk goes on
        // as, which is a seventh, further along the further out it is.
        const limbs = new Set([...bark, ...leaf].map(([, code]) => Math.floor(code)));
        expect([...limbs].sort((x, y) => x - y)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(bark.filter(([, code]) => code < 1).every(([, code]) => code === 0)).toBe(true);
        const swing = (list: (readonly [number, number])[]) => list.map(([, code]) => code - Math.floor(code));
        expect(Math.max(...swing(bark))).toBeLessThan(1);
        expect(Math.max(...swing(leaf))).toBeGreaterThan(0.7);
        expect(swing(leaf).reduce((x, y) => x + y, 0) / leaf.length).toBeGreaterThan(swing(bark).reduce((x, y) => x + y, 0) / bark.length);
        // A band along a twig holds its rib to the twig and lets its edges flutter.
        const fronds = tagged(grow({ species: 'palm' }), 'leaf').flatMap((f) => [...f.cornerSway!]);
        expect(fronds.some(([up]) => up < 1.5)).toBe(true);
        expect(fronds.some(([up]) => up >= 2)).toBe(true);
    });

    it('bakes it as the second uv in place of a lightmap, and says how tall the tree is', () => {
        const m = grow({ species: 'birch' });
        expect(secondUv(m)).toMatchObject({ components: 2 });
        expect(m.sway!.height).toBeGreaterThan(990);
        expect(m.sway!.wind).toBe(1);
        expect(m.report.warnings.some((w) => w.includes('lightmap'))).toBe(false);
        // The far tree and the thinned one hold it too: they are drawn with the near tree's material.
        expect(secondUv(grow({ species: 'birch', detail: 0 }))).toBeDefined();
        const thin = bakeModel({ version: 1, steps: [{ op: 'tree', height: 1000, species: 'birch' }, { op: 'decimate', faces: 'bark', ratio: 0.3 }] });
        expect(tagged(thin, 'bark').every((f) => f.cornerSway?.length === 3)).toBe(true);
        expect(thin.sway).toBeDefined();
        // Asked to stand still it keeps a lightmap's uv, and what else wants the second uv is said.
        const still = bakeModel({ version: 1, material: { wind: 0 }, steps: [{ op: 'tree', height: 1000, species: 'birch' }] });
        expect(still.sway).toBeUndefined();
        const atlas = bakeModel({ version: 1, uvAtlas: true, steps: [{ op: 'tree', height: 1000, species: 'birch', detail: 0 }] });
        expect(atlas.sway).toBeUndefined();
        expect(atlas.report.warnings.some((w) => w.includes('will not sway'))).toBe(true);
        // A tree by `shape` is as it was.
        expect(grow({}).sway).toBeUndefined();
    });

    it('writes a Tree material that knows the height and how far a vertex may go', () => {
        const doc = modelMaterialDoc({ version: 1, steps: [], material: { alpha: 'cutout', wind: 0.5 } }, false, { sway: { height: 1200, wind: 0.5 } })!;
        expect(doc.shader).toBe('builtin:tree');
        expect(doc.properties).toMatchObject({ u_treeHeight: 1200, u_vertexReach: 180, u_windStrength: 0.5, u_alphaCutoff: 0.5 });
        expect(modelMaterialDoc({ version: 1, steps: [] }, false, { sway: { height: 10, wind: 1 } })!.shader).toBe('builtin:tree');
        expect(modelMaterialDoc({ version: 1, steps: [], material: { roughness: 1 } }, false, {})!.shader).toBe('builtin:model');
    });
});

describe('a tree for the far distance', () => {
    it('is two cards crossed through the trunk, each with two sides, and one level across the crown, as tall and as wide as the tree, told to the wind', () => {
        const m = grow({ species: 'oak' }), far = m.far!;
        expect(far.data.indices.length / 3).toBe(26);
        expect(far.data.channels.some((c) => c.semantic === MeshChannel.TexCoord1)).toBe(true);
        // The frame its normal map is read in.
        expect(far.data.channels.some((c) => c.semantic === MeshChannel.Tangent)).toBe(true);
        // As tall as the tree, and as wide as its widest reach from the trunk, in both planes.
        expect(far.data.aabbMax[1]).toBeCloseTo(m.report.bounds.max[1], 3);
        expect(far.data.aabbMin[1]).toBeCloseTo(m.report.bounds.min[1], 3);
        const reach = Math.max(...m.poly.positions.map((q) => Math.max(Math.abs(q[0]), Math.abs(q[2]))));
        expect(far.data.aabbMax[0]).toBeCloseTo(reach, 3);
        expect(far.data.aabbMin[2]).toBeCloseTo(-reach, 3);
    });

    it('shows the tree from the front, the side and above: leaves cut out, sky between them, a trunk under the crown', () => {
        const { width, height, rgba } = grow({ species: 'birch' }).far!;
        expect([width, height]).toEqual([512, 512]);
        const alpha = (x: number, y: number) => rgba[(y * width + x) * 4 + 3]!;
        for (const view of [0, 1]) {
            let solid = 0, clear = 0;
            for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { if (alpha(view * 256 + x, y) > 200) solid++; else if (alpha(view * 256 + x, y) === 0) clear++; }
            // A tree, not a slab: a good share of the square is tree and a good share is sky.
            expect(solid, `view ${view}`).toBeGreaterThan(256 * 256 * 0.08);
            expect(clear, `view ${view}`).toBeGreaterThan(256 * 256 * 0.4);
            // The trunk stands at the middle of the foot of its view, pale as a birch is, and the crown above it is green.
            const foot = (240 * width + view * 256 + 128) * 4;
            expect(rgba[foot + 3]).toBeGreaterThan(200);
            expect(rgba[foot]! + rgba[foot + 2]!).toBeGreaterThan(rgba[foot + 1]! * 1.6);
        }
        const greens = [];
        for (let y = 20; y < 120; y++) for (let x = 60; x < 200; x++) if (alpha(x, y) > 200) greens.push([rgba[(y * width + x) * 4]!, rgba[(y * width + x) * 4 + 1]!]);
        expect(greens.length).toBeGreaterThan(500);
        expect(greens.filter(([r, g]) => g > r).length).toBeGreaterThan(greens.length * 0.9);
        // From above the crown is round the trunk, at the middle of its square, and the square's corners are sky; the fourth square is empty.
        let over = 0, corners = 0, spare = 0;
        for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
            if (Math.hypot(x - 128, y - 128) < 40 && alpha(x, 256 + y) > 200) over++;
            if (Math.hypot(x - 128, y - 128) > 170 && alpha(x, 256 + y) > 0) corners++;
            if (alpha(256 + x, 256 + y) > 0) spare++;
        }
        expect(over).toBeGreaterThan(40 * 40 * Math.PI * 0.3);
        expect(corners + spare).toBe(0);
        // What is clear beside the tree holds the tree's colour, so a filtered edge does not fade to black.
        let fringed = 0;
        for (let y = 1; y < 255; y++) for (let x = 1; x < 255; x++) if (alpha(x, y) === 0 && alpha(x + 1, y) > 200 && rgba[(y * width + x) * 4 + 1]! > 0) fringed++;
        expect(fringed).toBeGreaterThan(50);
    });

    it('says which way the tree faces at every pixel, so the sun lights the side it is on', () => {
        const { width, rgba, normal } = grow({ species: 'oak' }).far!;
        const at = (x: number, y: number) => (y * width + x) * 4, way = (k: number) => [normal[k]! / 127.5 - 1, normal[k + 1]! / 127.5 - 1, normal[k + 2]! / 127.5 - 1];
        // Nothing drawn is flat, and every pixel faces out of its card.
        expect([...normal.subarray(at(2, 2), at(2, 2) + 4)]).toEqual([128, 128, 255, 255]);
        const sides = { left: [0, 0, 0], right: [0, 0, 0], top: [0, 0, 0], foot: [0, 0, 0] }, counts = { left: 0, right: 0, top: 0, foot: 0 };
        for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
            if (rgba[at(x, y) + 3]! < 200) continue;
            const n = way(at(x, y));
            expect(n[2]).toBeGreaterThan(0.1);
            expect(Math.hypot(n[0]!, n[1]!, n[2]!)).toBeCloseTo(1, 1);
            // The crown only: above its lowest boughs.
            if (y > 150) continue;
            const side = x < 96 ? 'left' : x >= 160 ? 'right' : null, level = y < 50 ? 'top' : y > 110 ? 'foot' : null;
            if (side) { counts[side]++; for (let k = 0; k < 3; k++) sides[side][k]! += n[k]!; }
            if (level) { counts[level]++; for (let k = 0; k < 3; k++) sides[level][k]! += n[k]!; }
        }
        // The left of the crown faces left and its right faces right; its top faces the sky more than its underside does.
        expect(sides.left[0]! / counts.left).toBeLessThan(-0.2);
        expect(sides.right[0]! / counts.right).toBeGreaterThan(0.2);
        expect(sides.top[1]! / counts.top).toBeGreaterThan(sides.foot[1]! / counts.foot + 0.3);
    });

    it('is made for every species and for a bare tree, the same for the same numbers, and not for a solid crown', () => {
        for (const species of TREE_SPECIES) expect(grow({ species }).far, species).toBeDefined();
        expect(grow({ species: 'oak' }).far!.rgba).toEqual(grow({ species: 'oak' }).far!.rgba);
        expect(grow({}).far).toBeDefined();
        expect(grow({ species: 'oak', detail: 0 }).far).toBeUndefined();
        expect(grow({ species: 'oak', leaves: 'solid' }).far).toBeUndefined();
        // A bare tree is its branches against the sky: far less of the square than the tree in leaf.
        const bare = grow({ species: 'oak', leaves: 'none' }), covered = (rgba: Uint8Array) => { let n = 0; for (let i = 3; i < 256 * 512 * 4; i += 4) if (rgba[i]! > 90) n++; return n; };
        expect(bare).toMatchObject({ bare: true, bark: 'furrowed' });
        expect(bare.leaves).toBeUndefined();
        expect(covered(bare.far!.rgba)).toBeGreaterThan(1500);
        expect(covered(bare.far!.rgba)).toBeLessThan(covered(grow({ species: 'oak' }).far!.rgba) * 0.5);
        expect(bakeModel({ version: 1, steps: [{ op: 'box', size: 1 }] }).far).toBeUndefined();
    });
});

describe("a tree's picture and its relief", () => {
    const size = 256;
    it('turns some leaves toward yellow and leaves the tone a far card reads alone', () => {
        const p = treeLeafPicture(size, 'furrowed', 'round');
        let leaves = 0, turned = 0;
        for (let k = Math.round(size * 0.22) * size * 4; k < p.length; k += 4) {
            if (p[k + 3]! < 200) continue;
            leaves++;
            // Green and blue are never above red, and blue falls well under it on a leaf that has turned.
            expect(p[k + 1]!).toBeLessThanOrEqual(p[k]!);
            if (p[k + 2]! < p[k]! * 0.85) turned++;
        }
        expect(turned).toBeGreaterThan(leaves * 0.08);
        expect(turned).toBeLessThan(leaves * 0.6);
    });

    it('draws a furrow as bark in shade and leaves its depth to the relief', () => {
        const p = treeLeafPicture(size, 'furrowed');
        let least = 255, most = 0;
        for (let y = 2; y < size * 0.12 - 2; y++) for (let x = 0; x < size; x++) { const tone = p[(y * size + x) * 4]!; least = Math.min(least, tone); most = Math.max(most, tone); }
        // Near black it is dark in full sun as well, and the trunk is a net of ink lines.
        expect(least).toBeGreaterThan(90);
        expect(most - least).toBeGreaterThan(80);
    });

    it('gives a tuft an uneven rim, deeper at its heart', () => {
        const big = 512, p = treeLeafPicture(big, 'furrowed', 'tuft'), cx = big / 2, cy = big * 0.6;
        const rims: number[] = [];
        for (let i = 0; i < 48; i++) {
            const a = (i / 48) * Math.PI * 2; let rim = 0;
            for (let d = 1; d < big * 0.38; d++) if (p[(Math.round(cy + Math.sin(a) * d) * big + Math.round(cx + Math.cos(a) * d)) * 4 + 3]! > 128) rim = d;
            rims.push(rim);
        }
        rims.sort((a, b) => a - b);
        expect(rims[42]! / rims[5]!).toBeGreaterThan(1.12);
        const tone = (from: number, to: number) => { let sum = 0, n = 0; for (let y = 0; y < big; y++) for (let x = 0; x < big; x++) { const d = Math.hypot(x - cx, y - cy) / big, k = (y * big + x) * 4; if (d >= from && d < to && p[k + 3]! > 200) { sum += p[k]!; n++; } } return sum / n; };
        expect(tone(0, 0.08)).toBeLessThan(tone(0.2, 0.32) * 0.92);
    });

    it('has a relief laid the same way: flat where there is nothing, ridged on the bark, and each leaf folded', () => {
        const n = treeNormalPicture(size, 'furrowed', 'lobed'), p = treeLeafPicture(size, 'furrowed', 'lobed');
        const tilt = (k: number): number => Math.hypot(n[k]! - 128, n[k + 1]! - 128);
        let bark = 0, steep = 0, leaf = 0, folded = 0;
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
            const k = (y * size + x) * 4;
            expect(n[k + 2]!).toBeGreaterThan(128);
            if (y < Math.round(size * 0.12)) { bark++; if (tilt(k) > 12) steep++; }
            else if (y < size * 0.2 || p[k + 3]! === 0) expect(tilt(k)).toBeLessThan(2);
            else if (p[k + 3]! > 200) { leaf++; if (tilt(k) > 12) folded++; }
        }
        // Furrowed bark is ridge and furrow all over, with no flat top to a ridge: most of it leans; so does most of a leaf, one way or the other from its rib.
        expect(steep).toBeGreaterThan(bark * 0.5);
        expect(folded).toBeGreaterThan(leaf * 0.5);
        // Smooth bark has next to none.
        const flat = treeNormalPicture(size, 'smooth');
        let rough = 0;
        for (let y = 0; y < size * 0.12 - 1; y++) for (let x = 0; x < size; x++) if (Math.hypot(flat[(y * size + x) * 4]! - 128, flat[(y * size + x) * 4 + 1]! - 128) > 12) rough++;
        expect(rough).toBeLessThan(steep * 0.5);
    });

    it('gives a tree that sways the frame its relief is read in, and a tree with a picture of its own none', () => {
        const swaying = bakeModel({ version: 1, steps: [{ op: 'tree', height: 10, species: 'oak' }] });
        expect(swaying.data.channels.some((c) => c.semantic === MeshChannel.Tangent)).toBe(true);
        const own = bakeModel({ version: 1, material: { texture: 'assets/leaf.png', alpha: 'cutout' }, steps: [{ op: 'tree', height: 10, species: 'oak' }] });
        expect(own.data.channels.some((c) => c.semantic === MeshChannel.Tangent)).toBe(false);
    });
});
