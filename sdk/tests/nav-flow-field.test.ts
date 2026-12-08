// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { NavGrid } from '../src/ai/nav/NavGrid';
import { FlowField, FLOW_DX, FLOW_DY, type FlowFieldOptions } from '../src/ai/nav/FlowField';

/** A small generator, so a failing case is the same case every run. */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

function grid(w: number, h: number, blocked: (x: number, y: number) => boolean = () => false): NavGrid {
    const walkable = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) walkable[y * w + x] = blocked(x, y) ? 0 : 1;
    return new NavGrid({ width: w, height: h, cellSize: 1, walkable });
}

/** The field a fresh build gives for the grid as it stands now: what a repaired field has to equal. */
function fresh(g: NavGrid, goals: { x: number; y: number }[], options?: FlowFieldOptions): FlowField {
    const f = new FlowField(g, options);
    f.setGoals(goals); f.update();
    return f;
}

function expectSameDistances(a: FlowField, b: FlowField): void {
    for (let i = 0; i < a.distance.length; i++) {
        const x = a.distance[i]!, y = b.distance[i]!;
        if (x === Infinity || y === Infinity) { expect(x, `cell ${i}`).toBe(y); continue; }
        expect(Math.abs(x - y), `cell ${i}: ${x} vs ${y}`).toBeLessThan(1e-3);
    }
}

/** Every reached cell's step leads to a cell strictly nearer a goal: following the field always arrives. */
function expectDescends(f: FlowField): void {
    const w = f.grid.width;
    for (let i = 0; i < f.distance.length; i++) {
        const d = f.toward[i]!;
        if (f.distance[i] === Infinity || f.distance[i] === 0) { expect(d).toBe(-1); continue; }
        expect(d).toBeGreaterThanOrEqual(0);
        const n = ((i / w) | 0) * w + (i % w) + FLOW_DY[d]! * w + FLOW_DX[d]!;
        expect(f.distance[n]!).toBeLessThan(f.distance[i]!);
    }
}

describe('FlowField', () => {
    it('counts steps on open ground, straight and diagonal', () => {
        const f = fresh(grid(8, 8), [{ x: 0, y: 0 }]);
        expect(f.distanceAt(3, 0)).toBeCloseTo(3);
        expect(f.distanceAt(3, 3)).toBeCloseTo(3 * Math.SQRT2);
        expect(f.distanceAt(5, 2)).toBeCloseTo(3 + 2 * Math.SQRT2);
        expect(f.next(0, 0)).toBe(-1);
        expect(f.next(3, 3)).toBe(2 * 8 + 2);
        expect(f.settled).toBe(true);
    });

    it('goes round a wall, never through a corner', () => {
        // A wall across column 3 with one gap at the top.
        const g = grid(8, 8, (x, y) => x === 3 && y < 7);
        const f = fresh(g, [{ x: 0, y: 0 }]);
        expect(f.distanceAt(4, 0)).toBeGreaterThan(14);
        expectDescends(f);
        // Beside the wall's end the step is straight: the diagonal would cut the corner.
        expect(f.next(4, 7)).toBe(7 * 8 + 3);
        const none = fresh(grid(8, 8, (x) => x === 3), [{ x: 0, y: 0 }]);
        expect(none.distanceAt(5, 5)).toBe(Infinity);
        expect(none.next(5, 5)).toBe(-1);
    });

    it('without diagonals every step is straight', () => {
        const f = fresh(grid(6, 6), [{ x: 0, y: 0 }], { diagonals: false });
        expect(f.distanceAt(3, 3)).toBe(6);
        for (const d of f.toward) expect(d).toBeLessThan(4);
    });

    it('prices a blocked cell with breach, and names it as the next step', () => {
        const g = grid(9, 5, (x) => x === 4);
        const f = fresh(g, [{ x: 0, y: 2 }], { breach: 10 });
        // Through the wall: four steps to it, eleven into it, four beyond.
        expect(f.distanceAt(8, 2)).toBeCloseTo(4 + 11 + 3);
        const into = f.next(5, 2);
        expect(into).toBe(2 * 9 + 4);
        expect(g.isWalkable(into % 9, (into / 9) | 0)).toBe(false);
        // No diagonal into or out of the wall.
        expect(f.toward[2 * 9 + 5]).toBeLessThan(4);
        expect(f.toward[2 * 9 + 4]).toBeLessThan(4);
    });

    it('takes the detour when it is cheaper than the breach', () => {
        const g = grid(9, 9, (x, y) => x === 4 && y > 0);
        const cheap = fresh(g, [{ x: 0, y: 8 }], { breach: 3 });
        const dear = fresh(g, [{ x: 0, y: 8 }], { breach: 100 });
        expect(g.isWalkable(4, 8)).toBe(false);
        expect(cheap.next(5, 8)).toBe(8 * 9 + 4);
        expect(dear.next(5, 8)).not.toBe(8 * 9 + 4);
        expect(dear.distanceAt(5, 8)).toBeLessThan(30);
    });

    it('reaches a goal in a blocked cell from beside it', () => {
        const g = grid(7, 7, (x, y) => x === 3 && y === 3);
        const f = fresh(g, [{ x: 3, y: 3 }]);
        expect(f.distanceAt(3, 3)).toBe(0);
        expect(f.distanceAt(2, 3)).toBe(1);
        expect(f.next(2, 3)).toBe(3 * 7 + 3);
        // Not diagonally into what stands there.
        expect(f.distanceAt(2, 2)).toBeCloseTo(2);
    });

    it('honours the cost of a cell', () => {
        const g = grid(7, 3);
        for (let y = 0; y < 3; y++) g.setCost(3, y, 5);
        const f = fresh(g, [{ x: 0, y: 1 }]);
        expect(f.distanceAt(6, 1)).toBeCloseTo(2 + 5 + 3);
    });

    it('builds in slices, nearest the goals first, to the same field', () => {
        const g = grid(96, 96, (x, y) => (x * 7 + y * 13) % 11 === 0);
        const whole = fresh(g, [{ x: 48, y: 48 }]);
        const sliced = new FlowField(g);
        sliced.setGoals([{ x: 48, y: 48 }]);
        expect(sliced.settled).toBe(false);
        let calls = 0;
        while (!sliced.update(0.05) && calls < 100000) calls++;
        expect(sliced.settled).toBe(true);
        expectSameDistances(sliced, whole);
    });

    it('a wall that falls is repaired to what a fresh build gives', () => {
        const g = grid(40, 40, (x, y) => x === 20 && y !== 39);
        const f = fresh(g, [{ x: 2, y: 2 }], { breach: 50 });
        const before = f.distanceAt(30, 2);
        g.setWalkable(20, 2, true);
        expect(f.settled).toBe(false);
        f.update();
        expect(f.distanceAt(30, 2)).toBeLessThan(before);
        expectSameDistances(f, fresh(g, [{ x: 2, y: 2 }], { breach: 50 }));
        expectDescends(f);
    });

    it('a wall that goes up is repaired to what a fresh build gives', () => {
        const g = grid(40, 40, (x, y) => x === 20 && y > 4);
        const f = fresh(g, [{ x: 2, y: 20 }]);
        for (let y = 0; y <= 4; y++) g.setWalkable(20, y, false);
        f.update();
        expect(f.distanceAt(30, 20)).toBe(Infinity);
        g.setWalkable(20, 39, true);
        f.update();
        expectSameDistances(f, fresh(g, [{ x: 2, y: 20 }]));
        expectDescends(f);
    });

    it('any run of changes ends where a fresh build does', () => {
        for (const options of [{}, { breach: 6 }, { diagonals: false, breach: 2 }] as FlowFieldOptions[]) {
            const random = rng(20261208);
            const w = 28, h = 22;
            const g = grid(w, h, () => random() < 0.25);
            const goals = [{ x: 3, y: 3 }, { x: 24, y: 18 }];
            const f = fresh(g, goals, options);
            for (let round = 0; round < 60; round++) {
                const edits = 1 + Math.floor(random() * 4);
                for (let k = 0; k < edits; k++) {
                    const x = Math.floor(random() * w), y = Math.floor(random() * h);
                    if (random() < 0.3) { g.setCost(x, y, 1 + Math.floor(random() * 4)); f.cellChanged(x, y); }
                    else g.setWalkable(x, y, !g.isWalkable(x, y));
                }
                // Sometimes a slice between rounds, so a repair lands on a field that has not settled.
                if (random() < 0.5) f.update(); else f.update(0);
            }
            f.update();
            expectSameDistances(f, fresh(g, goals, options));
            expectDescends(f);
        }
    });

    it('repairs a fallen wall by touching the cells that gain, not the map', () => {
        const g = grid(128, 128, (x, y) => x === 100 && y > 2);
        const f = fresh(g, [{ x: 10, y: 64 }]);
        const before = Float32Array.from(f.distance);
        g.setWalkable(100, 120, true);
        f.update();
        let changed = 0;
        for (let i = 0; i < before.length; i++) if (before[i] !== f.distance[i]) changed++;
        expect(changed).toBeGreaterThan(0);
        expect(changed).toBeLessThan(128 * 128 / 4);
        expectSameDistances(f, fresh(g, [{ x: 10, y: 64 }]));
    });

    it('more changes than the grid remembers by cell, and obstacles lifted at once, still end where a fresh build does', () => {
        const random = rng(7);
        const g = grid(48, 48, () => random() < 0.2);
        const goals = [{ x: 5, y: 5 }];
        const f = fresh(g, goals, { breach: 8 });
        for (let k = 0; k < 300; k++) {
            const x = Math.floor(random() * 48), y = Math.floor(random() * 48);
            g.setWalkable(x, y, !g.isWalkable(x, y));
        }
        f.update();
        expectSameDistances(f, fresh(g, goals, { breach: 8 }));
        for (let x = 10; x < 30; x++) g.setObstructed(x, 20, true);
        f.update();
        expectSameDistances(f, fresh(g, goals, { breach: 8 }));
        g.clearObstructions();
        f.update();
        expectSameDistances(f, fresh(g, goals, { breach: 8 }));
        expectDescends(f);
    });

    it('points a walker at the next cell in world space', () => {
        const g = new NavGrid({ width: 8, height: 8, cellSize: 16, origin: { x: 100, y: -50 } });
        const f = new FlowField(g);
        f.setGoals([{ x: 0, y: 0 }]); f.update();
        const out = { x: 0, y: 0 };
        expect(f.directionAt({ x: 100 + 16 * 5, y: -50 }, out)).toBe(true);
        expect(out.x).toBeCloseTo(-1); expect(out.y).toBeCloseTo(0);
        expect(f.directionAt({ x: 100, y: -50 }, out)).toBe(false);
        expect(out).toEqual({ x: 0, y: 0 });
    });

    it('rises its revision when goals move or a cell is repaired, and not otherwise', () => {
        const g = grid(8, 8);
        const f = fresh(g, [{ x: 0, y: 0 }]);
        const r = f.revision;
        f.update(); f.cellChanged(4, 4);
        expect(f.revision).toBe(r);
        g.setWalkable(4, 4, false); f.update();
        expect(f.revision).toBeGreaterThan(r);
    });
});
