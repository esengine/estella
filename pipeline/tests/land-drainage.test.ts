// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * Where a land's water goes and what it does: every sample drains off the land, a valley gathers what its slopes shed, `wear` cuts
 * valleys and leaves the edge and the sea bed alone, and a `where` can ask for wet ground, hollows, crests and shaded folds.
 */
import { describe, expect, it } from 'vitest';
import { bakeLand, landHeightAt, landInWorldUnits, probeLand, renderLandSheet, type LandSource, type LandStep } from '../src/land';
import { wornNoise } from '../src/land/landBake';
import { erodeHeightfield } from '../../sdk/src/terrain/heightfield';
import { floodOrder, gatherWater, growGrid, landHollow, landHorizon, landSky, landWater, shrinkGrid, wearLand, workSide } from '../src/land/landDrainage';

// A valley running along z and falling toward +z, with a pit dug in one slope.
function valley(n: number, pit = false): Float32Array {
    const h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const across = Math.abs(i / (n - 1) - 0.5) * 2, along = 1 - j / (n - 1);
        h[j * n + i] = 300 * across + 120 * along;
    }
    if (pit) for (let j = 20; j < 26; j++) for (let i = 10; i < 16; i++) h[j * n + i] = h[j * n + i]! - 90;
    return h;
}
// Lumps: ground with no drainage of its own, for water to make one in.
function lumps(n: number): Float32Array {
    const h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const x = i / (n - 1), z = j / (n - 1);
        h[j * n + i] = 80 + 56 * Math.sin(x * 9.1 + 0.4) * Math.cos(z * 7.3 + 1.1) + 30 * Math.sin((x + z) * 17.7) + 90 * (1 - Math.hypot(x - 0.5, z - 0.5) * 1.6);
    }
    return h;
}
const CELL = 8;
const land = (steps: LandStep[], over: Partial<LandSource> = {}) => bakeLand({ version: 1, size: [1024, 1024], resolution: 129, steps, ...over });

describe('where water goes', () => {
    it('finds every sample a way off the land, through a pit as over a rim', () => {
        const n = 65, h = valley(n, true), flood = floodOrder(h, n, -Infinity);
        expect(new Set(flood.order).size).toBe(n * n);
        for (let c = 0; c < n * n; c++) {
            const i = c % n, j = (c - i) / n, edge = i === 0 || j === 0 || i === n - 1 || j === n - 1;
            if (edge) expect(flood.out[c]).toBe(-1);
            else expect(flood.rank[flood.out[c]!]!).toBeLessThan(flood.rank[c]!);
        }
    });

    it('gathers in the valley what the slopes shed, and loses none of it', () => {
        const n = 65, h = valley(n), flood = floodOrder(h, n, -Infinity), water = gatherWater(h, n, CELL, CELL, flood);
        const mid = (n - 1) / 2;
        expect(water[50 * n + mid]!).toBeGreaterThan(water[50 * n + 12]! * 20);
        expect(water[50 * n + mid]!).toBeGreaterThan(water[10 * n + mid]!);
        let left = 0;
        for (let c = 0; c < n * n; c++) if (flood.out[c] === -1) left += water[c]!;
        expect(left).toBeCloseTo(n * n, 0);
    });

    it('reads wet ground 0 to 1: a bed high, a slope near nothing', () => {
        const n = 129, wet = landWater(valley(n), n, CELL, CELL), mid = (n - 1) / 2;
        expect(wet[100 * n + mid]!).toBeGreaterThan(0.6);
        expect(wet[100 * n + 20]!).toBeLessThan(0.45);
        for (const v of wet) expect(v >= 0 && v <= 1).toBe(true);
    });

    it('reads a hollow below the ground about it and a crest above, and an even slope as neither', () => {
        const n = 129, h = new Float32Array(n * n);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = i * 3 + 40 * Math.exp(-(((i - 96) / 5) ** 2 + ((j - 64) / 5) ** 2)) - 40 * Math.exp(-(((i - 32) / 5) ** 2 + ((j - 64) / 5) ** 2));
        const hollow = landHollow(h, n, CELL, CELL, 160);
        expect(hollow[64 * n + 32]!).toBeGreaterThan(20);
        expect(hollow[64 * n + 96]!).toBeLessThan(-20);
        expect(Math.abs(hollow[20 * n + 64]!)).toBeLessThan(0.01);
    });

    it.each([[1, 1], [4, 1], [1, 4]])('measures compass bearings in world space on %d by %d cells', (cx, cz) => {
        const n = 33, mid = 16, h = new Float32Array(n * n);
        // The same plane on every grid rises half a metre east and a quarter south per metre.
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 0.5 * i * cx + 0.25 * j * cz;
        const { ways } = landHorizon(h, n, cx, cz);
        const sine = (azimuth: number) => {
            const slope = Math.max(0, 0.5 * Math.cos(azimuth) + 0.25 * Math.sin(azimuth));
            return slope / Math.hypot(1, slope);
        };
        for (let k = 0; k < 8; k++) {
            const angle = k * Math.PI / 4, offset = Math.PI / 16;
            expect(ways[k]![mid * n + mid]).toBeCloseTo((sine(angle - offset) + sine(angle + offset)) / 2, 5);
        }
    });

    it('reads the horizon toward eight ways, and from it how much sky a place sees', () => {
        // A wall along x = 64 and beyond it high ground, with a valley forty samples wide cut down through it about x = 96.
        const n = 129, h = new Float32Array(n * n);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = Math.abs(i - 96) < 20 ? 0 : i > 64 ? 200 : 0;
        const horizon = landHorizon(h, n, CELL, CELL), sky = landSky(horizon, n), west = 64 * n + 40, valley = 64 * n + 96;
        const [east, southEast, south, southWest, westward, northWest, north, northEast] = horizon.ways as [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];
        // West of the wall, 24 samples off: 200 up over 192 along is 46 degrees to the east, less aslant, and nothing behind.
        expect(east[west]!).toBeGreaterThan(0.6);
        expect(southEast[west]!).toBeGreaterThan(0.3);
        expect(southEast[west]!).toBeLessThan(east[west]!);
        expect(northEast[west]!).toBeCloseTo(southEast[west]!, 2);
        for (const behind of [south, southWest, westward, northWest, north]) expect(behind[west]!).toBeLessThan(0.05);
        // In the valley the walls stand east and west, and it is open along its length, north and south.
        expect(east[valley]!).toBeGreaterThan(0.6);
        expect(westward[valley]!).toBeGreaterThan(0.6);
        expect(north[valley]!).toBeLessThan(0.25);
        expect(south[valley]!).toBeLessThan(0.25);
        expect(sky[valley]!).toBeLessThan(0.65);
        expect(horizon.side).toBe(n);
        expect(sky[west]!).toBeCloseTo(1 - horizon.ways.reduce((sum, way) => sum + way[west]!, 0) / 8, 5);
        // On the top, away from the edge, nothing stands above.
        expect(sky[20 * n + 120]!).toBe(1);
    });

    it('works a large grid at a smaller size and reads it back', () => {
        expect(workSide(4097)).toBe(1025);
        expect(workSide(4097, 513)).toBe(513);
        expect(workSide(257)).toBe(257);
        const n = 65, plane = new Float32Array(n * n);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) plane[j * n + i] = i * 2 + j;
        const small = shrinkGrid(plane, n, 17), back = growGrid(small, 17, n);
        // The mean of a plane about a sample is the sample, away from the edge.
        expect(small[8 * 17 + 8]!).toBeCloseTo(plane[32 * n + 32]!, 4);
        expect(back[30 * n + 30]!).toBeCloseTo(plane[30 * n + 30]!, 3);
    });
});

describe('wearing a land', () => {
    const n = 129, wear = (h: Float32Array, amount = 0.6, seed = 3, more: object = {}) => wearLand(h, n, CELL, CELL, { amount, repose: 38, seed, ...more });

    it('wears the same ground the same way from the same seed, another way from another, and not at all with no time', () => {
        const a = wear(lumps(n)), b = wear(lumps(n)), c = wear(lumps(n), 0.6, 4);
        expect(Array.from(a)).toEqual(Array.from(b));
        expect(Array.from(a)).not.toEqual(Array.from(c));
        expect(Array.from(wear(lumps(n), 0))).toEqual(Array.from(lumps(n)));
    });

    it('cuts valleys, and leaves the edge of the land where it was', () => {
        const before = lumps(n), after = wear(before);
        let deepest = 0, cut = 0;
        for (let k = 0; k < before.length; k++) { const d = before[k]! - after[k]!; if (d > deepest) deepest = d; if (d > 5) cut++; }
        expect(deepest).toBeGreaterThan(15);
        // Valleys are a part of the land, not the whole of it lowered.
        expect(cut / before.length).toBeGreaterThan(0.05);
        expect(cut / before.length).toBeLessThan(0.9);
        for (let i = 0; i < n; i++) for (const k of [i, (n - 1) * n + i, i * n, i * n + n - 1]) expect(after[k]).toBe(before[k]);
    });

    it('drains the hollows the lumps held water in', () => {
        const before = lumps(n), after = wear(before, 1);
        const pits = (h: Float32Array): number => {
            let count = 0;
            for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
                const k = j * n + i, v = h[k]!;
                if (v < h[k - 1]! && v < h[k + 1]! && v < h[k - n]! && v < h[k + n]! && v < h[k - n - 1]! && v < h[k - n + 1]! && v < h[k + n - 1]! && v < h[k + n + 1]!) count++;
            }
            return count;
        };
        expect(pits(before)).toBeGreaterThan(0);
        expect(pits(after)).toBeLessThan(pits(before));
    });

    it('gives a river a floor: the more its banks are worn back, the more level ground lies along the beds', () => {
        // A long even valley with a stream down it: ground that gathers water and is level enough to stand on is its floor.
        const h = new Float32Array(n * n);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 40 * Math.abs(i / (n - 1) - 0.5) * 2 + 120 * (1 - j / (n - 1)) + 6 * Math.sin(i * 0.9) * Math.cos(j * 0.7);
        const floors = (floor: number): number => {
            const worn = wearLand(h, n, CELL, CELL, { amount: 1, repose: 38, seed: 3, floor }), wet = landWater(worn, n, CELL, CELL);
            let count = 0;
            for (let j = 2; j < n - 2; j++) for (let i = 2; i < n - 2; i++) {
                const k = j * n + i, across = Math.abs(worn[k + 1]! - worn[k - 1]!) / (2 * CELL);
                if (wet[k]! > 0.45 && across < 0.05) count++;
            }
            return count;
        };
        const none = floors(0), half = floors(0.5), whole = floors(1);
        expect(half).toBeGreaterThan(none * 1.2);
        expect(whole).toBeGreaterThan(half);
    });

    it('leaves what lies under the sea', () => {
        const before = lumps(n), after = wear(before, 1, 3, { sea: 60 });
        let under = 0;
        for (let k = 0; k < before.length; k++) if (before[k]! < 60) { under++; expect(after[k]).toBe(before[k]); }
        expect(under).toBeGreaterThan(100);
    });

    it('lets the sides of what it cuts stand no steeper than their repose, give or take the rock', () => {
        const h = new Float32Array(n * n);
        // A table with a notch in its rim: water cuts back from the notch, and the cut has sides.
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = 200 - 0.2 * j * CELL * 0.1 - (Math.abs(i - 64) < 2 && j > 110 ? 150 : 0) - (j > 122 ? 150 : 0);
        const after = wearLand(h, n, CELL, CELL, { amount: 1, repose: 30, seed: 2 });
        let steepest = 0;
        for (let j = 20; j < 100; j++) for (let i = 20; i < 108; i++) {
            const k = j * n + i;
            steepest = Math.max(steepest, Math.hypot((after[k + 1]! - after[k - 1]!) / (2 * CELL), (after[k + n]! - after[k - n]!) / (2 * CELL)));
        }
        // 30 degrees, and the quarter more the hardest rock stands at.
        expect(Math.atan(steepest) * 180 / Math.PI).toBeLessThan(37);
    });

    it('keeps a larger land\'s own fine ground on the slopes between its valleys', { timeout: 60_000 }, () => {
        const big = 1025, h = new Float32Array(big * big);
        for (let j = 0; j < big; j++) for (let i = 0; i < big; i++) {
            const x = i / (big - 1), z = j / (big - 1);
            h[j * big + i] = 300 * x + 60 * Math.sin(z * 12) + ((i + j) % 2 ? 0.5 : -0.5);
        }
        const after = wearLand(h, big, 2, 2, { amount: 0.4, repose: 38, seed: 1 });
        let kept = 0, cut = 0;
        for (let j = 200; j < 800; j += 7) for (let i = 200; i < 800; i += 7) {
            const k = j * big + i;
            // The ripple one sample wide is the land's own: what the water laid over it is smooth beside it.
            if (Math.abs((after[k]! - after[k + 1]!) - (h[k]! - h[k + 1]!)) < 0.6) kept++;
            if (h[k]! - after[k]! > 2) cut++;
        }
        expect(kept).toBeGreaterThan(3000);
        expect(cut).toBeGreaterThan(200);
    });
});

describe('a land that is worn, and laid by its water', () => {
    const mountains: LandStep[] = [{ op: 'fill', height: 20 }, { op: 'noise', amplitude: 300, scale: 400, seed: 5 }];

    it('runs wear as a step: valleys cut, measured in the report, and held to its `where`', () => {
        const raw = land(mountains), worn = land([...mountains, { op: 'wear', amount: 0.6, silt: 0, seed: 2 }]);
        const step = worn.report.steps[2]!;
        expect(step.op).toBe('wear');
        expect(step.lowered).toBeGreaterThan(20);
        // With no silt nothing is laid: all that rises is the little that creeps into a fold.
        expect(step.raised).toBeLessThan(step.lowered / 4);
        expect(worn.report.max).toBeLessThanOrEqual(raw.report.max);
        // With it the basins the noise left fill toward flats.
        expect(land([...mountains, { op: 'wear', amount: 0.6, seed: 2 }]).report.steps[2]!.raised).toBeGreaterThan(step.raised * 3);
        const half = land([...mountains, { op: 'wear', amount: 0.6, seed: 2, where: { within: { at: [-300, -300], radius: 150 } } }]);
        expect(landHeightAt(half, 350, 350)).toBeCloseTo(landHeightAt(raw, 350, 350), 4);
    });

    it('lays a layer where water gathers, in the hollows, on the crests and in the shade', () => {
        const steps: LandStep[] = [...mountains, { op: 'wear', amount: 0.8, seed: 2 }];
        const l = land(steps, {
            layers: [{ name: 'grass' }, { name: 'silt', where: { wetter: 0.5 } }, { name: 'rock', where: { crest: { across: 120 } } }],
            maps: [{ name: 'dells', where: { hollow: { across: 120 } } }, { name: 'shade', where: { shaded: 0.2 } }, { name: 'dry', where: { drier: 0.5 } }, { name: 'open', where: { open: 0.2 } }],
        });
        const cover = Object.fromEntries(l.report.layers.map((c) => [c.name, c.cover]));
        expect(cover.silt).toBeGreaterThan(0.005);
        expect(cover.silt).toBeLessThan(0.3);
        expect(cover.rock).toBeGreaterThan(0.02);
        const share = (name: string): number => { let sum = 0; const v = l.maps.find((m) => m.name === name)!.values; for (const b of v) sum += b; return sum / 255 / v.length; };
        expect(share('dells')).toBeGreaterThan(0.02);
        expect(share('shade')).toBeGreaterThan(0.01);
        // What is not wet is dry, and what is not shaded is open: each pair covers the land between them.
        expect(share('dry') + cover.silt!).toBeGreaterThan(0.9);
        expect(share('open') + share('shade')).toBeCloseTo(1, 1);
        // Silt lies in the beds: lower ground than the rock on the crests.
        const mean = (values: Uint8Array): number => { let sum = 0, weight = 0; for (let j = 0; j < l.m; j++) for (let i = 0; i < l.m; i++) { const w = values[j * l.m + i]!; sum += w * l.heights[j * l.n + i]!; weight += w; } return sum / weight; };
        expect(mean(l.weights[1]!.values)).toBeLessThan(mean(l.weights[2]!.values) - 20);
    });

    it('makes rivers of its own beds when a stream is given no place to rise: the longest first, each running down into the next', () => {
        const worn: LandStep[] = [...mountains, { op: 'wear', amount: 0.8, seed: 2 }];
        const l = land([...worn, { op: 'stream', width: 6, wetter: 0.55, most: 5 }]);
        const rivers = l.report.rivers;
        expect(rivers.length).toBeGreaterThan(1);
        expect(rivers.length).toBeLessThanOrEqual(5);
        expect(rivers.map((r) => r.name)).toEqual(rivers.map((_, i) => `stream${i + 1}`));
        expect(rivers[0]!.length).toBeGreaterThanOrEqual(Math.max(...rivers.map((r) => r.length)) * 0.6);
        for (const river of rivers) {
            expect(river.length).toBeGreaterThanOrEqual(6 * 20 * 0.8);
            for (let k = 1; k < river.points.length; k++) expect(river.points[k]!.y).toBeLessThanOrEqual(river.points[k - 1]!.y + 1e-6);
            // It ends where the water leaves the land, or on another of them.
            const end = river.points[river.points.length - 1]!, edge = Math.max(Math.abs(end.x), Math.abs(end.z)) > 512 - 24;
            const met = rivers.some((o) => o !== river && o.points.some((p) => Math.hypot(p.x - end.x, p.z - end.z) < 40));
            expect(edge || met).toBe(true);
            // More water lower down, and a wider river for it.
            expect(river.points[river.points.length - 1]!.width).toBeGreaterThanOrEqual(river.points[0]!.width);
        }
        expect(l.report.warnings.filter((w) => /rises|banks the ground up/.test(w))).toEqual([]);
        // The same land the same way, and a stream with a place to rise is still one stream from there.
        expect(land([...worn, { op: 'stream', width: 6, wetter: 0.55, most: 5 }]).report.rivers).toEqual(rivers);
        const one = land([...worn, { op: 'stream', from: [0, 0], width: 6 }]).report.rivers;
        expect(one).toHaveLength(1);
        // With no sea it runs off the edge of the land, at a height that is a number.
        expect(Number.isFinite(one[0]!.points[one[0]!.points.length - 1]!.y)).toBe(true);
        // Ground with no bed to find says so and is left alone.
        const level = land([{ op: 'fill', height: 5 }, { op: 'stream', width: 6, wetter: 0.9 }]);
        expect(level.report.rivers).toEqual([]);
        expect(level.report.warnings.join(' ')).toMatch(/found no bed that gathers that much water/);
    });

    it('measures a hollow in the unit the source is written in', () => {
        const world = landInWorldUnits({ version: 1, unit: 100, size: [10, 10], resolution: 129, steps: [{ op: 'fill', height: 1, where: { hollow: { across: 2, by: 0.1 }, crest: { across: 3 }, wetter: 0.4 } }] });
        expect(world.steps[0]!.where).toEqual({ hollow: { across: 200, by: 10 }, crest: { across: 300 }, wetter: 0.4 });
        expect(() => land([{ op: 'fill', height: 1, where: { hollow: { across: 0 } } }])).toThrow(/where.hollow wants `across`/);
    });

    it('centres horizon and occlusion texels on the cells of a symmetrical hill', () => {
        const { m, occlusion, horizon } = land([
            { op: 'fill', height: 0 }, { op: 'hill', at: [0, 0], radius: 96, height: 62 },
        ], { occlusion: 1 });
        // The summit lies between four texels. Opposite faces at equal distances
        // see the same amount of sky and the same rise towards the summit.
        for (let i = 0; i < 16; i++) {
            const lo = m / 2 - 1 - i, hi = m / 2 + i;
            const west = 4 * (m / 2 * m + lo), east = 4 * (m / 2 * m + hi);
            const north = 4 * (lo * m + m / 2), south = 4 * (hi * m + m / 2);
            expect(occlusion![west]).toBe(occlusion![east]);
            expect(occlusion![north]).toBe(occlusion![south]);
            expect(occlusion![west + 1]).toBe(horizon![east + 1]);
            expect(occlusion![north + 3]).toBe(horizon![south + 3]);
        }
    });

    it.each([
        { name: 'rolling terrain', steps: mountains },
        { name: 'an isolated hill', steps: [{ op: 'hill', at: [0, 0], radius: 96, height: 62 }] as LandStep[] },
    ])('bounds the rounding error of every packed horizon bearing on $name', ({ steps }) => {
        const { heights, n, m, occlusion, horizon } = land(steps, { occlusion: 1 });
        const { ways } = landHorizon(heights, n, CELL, CELL);
        let worst = 0, min = 255, max = 0;
        for (let z = 0; z < m; z++) for (let x = 0; x < m; x++) {
            const o = (z * m + x) * 4, k = z * n + x;
            const stored = [...occlusion!.subarray(o + 1, o + 4), ...horizon!.subarray(o, o + 4)];
            // Same reconstruction as tnHorizon. Keep the raw value in range so
            // filtering neighbouring texels before decoding cannot lose a ridge.
            stored.push(8 * (255 - occlusion![o]!) - stored.reduce((sum, v) => sum + v, 0));
            for (let i = 0; i < ways.length; i++) {
                const h = ways[i]!;
                const target = Math.round((h[k]! + h[k + 1]! + h[k + n]! + h[k + n + 1]!) * 255 / 4);
                min = Math.min(min, stored[i]!);
                max = Math.max(max, stored[i]!);
                worst = Math.max(worst, Math.abs(stored[i]! - target));
            }
        }
        expect(min).toBeGreaterThanOrEqual(0);
        expect(max).toBeLessThanOrEqual(255);
        expect(worst).toBeLessThanOrEqual(1);
    });

    it('writes how much sky the ground sees when asked to, and not otherwise', () => {
        const steps: LandStep[] = [{ op: 'fill', height: 100 }, { op: 'valley', path: [[-400, 0, 0], [400, 0, 0]], width: 60, walls: 3, straight: true }];
        expect(land(steps).occlusion).toBeNull();
        const l = land(steps, { occlusion: 0.8 });
        expect(l.occlusion).toHaveLength(l.m * l.m * 4);
        expect(l.horizon).toHaveLength(l.m * l.m * 4);
        expect(land(steps).horizon).toBeNull();
        const at = (x: number, z: number): number[] => { const o = (Math.round((z / 1024 + 0.5) * (l.m - 1)) * l.m + Math.round((x / 1024 + 0.5) * (l.m - 1))) * 4; return [...l.occlusion!.subarray(o, o + 4), ...l.horizon!.subarray(o, o + 4)]; };
        expect(at(0, 350)[0]).toBeGreaterThan(240);
        // In the canyon (it runs along x): its walls stand south and north, and red hides an eighth of the eight horizons together.
        const [red, east, southEast, south, southWest, west, northWest, north] = at(0, 0) as [number, number, number, number, number, number, number, number];
        const northEast = 8 * (255 - red) - east - southEast - south - southWest - west - northWest - north;
        expect(red).toBeLessThan(200);
        expect(south).toBeGreaterThan(150);
        expect(north).toBeGreaterThan(150);
        expect(Math.abs(north - south)).toBeLessThan(40);
        expect(east).toBeLessThan(south - 100);
        expect(west).toBeLessThan(south - 100);
        // What is left over is the eighth way, to within the rounding of the seven written.
        expect(Math.abs(northEast - southEast)).toBeLessThan(40);
    });

    it('shows its water and its shade, and reads both at a place', () => {
        const l = land([...mountains, { op: 'wear', amount: 0.8, seed: 2 }]);
        const sheet = renderLandSheet(l, ['water', 'sky'], { size: 128 });
        expect(sheet.width).toBe(128 * 2 + 6);
        const water = landWater(l.heights, l.n, 8, 8);
        let wettest = 0;
        for (let k = 0; k < water.length; k++) if (water[k]! > water[wettest]!) wettest = k;
        const i = wettest % l.n, j = (wettest - i) / l.n;
        const [bed] = probeLand(l, [[(i / (l.n - 1) - 0.5) * 1024, (j / (l.n - 1) - 0.5) * 1024]]);
        expect(bed!.water).toBeGreaterThan(0.5);
        expect(bed!.shaded).toBeGreaterThanOrEqual(0);
    });
});

describe('rain on a land of any resolution', () => {
    const hills: LandStep[] = [{ op: 'fill', height: 20 }, { op: 'noise', amplitude: 300, scale: 700, seed: 7, ridged: 0.3 }];
    const at = (resolution: number, more: LandStep[]) => bakeLand({ version: 1, size: [2048, 2048], resolution, steps: [...hills, ...more] });
    // How far erode moved the ground, read at the same places whatever the grid.
    const moved = (resolution: number): number => {
        const raw = at(resolution, []), worn = at(resolution, [{ op: 'erode', amount: 1, seed: 2 }]);
        let sum = 0;
        for (let j = 0; j < 60; j++) for (let i = 0; i < 60; i++) { const x = -1000 + i * 33.3, z = -1000 + j * 33.3; sum += Math.abs(landHeightAt(worn, x, z) - landHeightAt(raw, x, z)); }
        return sum / 3600;
    };

    it('wears a land raised to a finer grid as it was worn when it was shaped', { timeout: 60_000 }, () => {
        const shaped = moved(513), raised = moved(1025);
        expect(shaped).toBeGreaterThan(2);
        // Twice the samples to a side must not thin the rain: the two grids are worn alike.
        expect(raised).toBeGreaterThan(shaped * 0.8);
        expect(raised).toBeLessThan(shaped * 1.2);
    });

    it('leaves a land of 513 samples or fewer worn exactly as before', () => {
        const worn = at(257, [{ op: 'erode', amount: 0.5, seed: 4 }]), raw = at(257, []);
        let lo = Infinity, hi = -Infinity;
        for (const v of raw.heights) { if (v < lo) lo = v; if (v > hi) hi = v; }
        const span = hi - lo, data = new Float32Array(raw.heights.length);
        for (let k = 0; k < data.length; k++) data[k] = (raw.heights[k]! - lo) / span;
        const direct = erodeHeightfield({ width: 257, height: 257, data }, { amount: 0.5, seed: 4 + 2 * 101, sizeX: 2048, sizeZ: 2048, height: span });
        for (const k of [1000, 20000, 40000, 66000]) expect(worn.heights[k]!).toBeCloseTo(lo + direct.field.data[k]! * span, 3);
    });
});

describe('noise as worn ground', () => {
    // How rough the ground is at a place: how far it stands from the mean of the ground a fine fold to each side.
    const rough = (worn: number, steep: boolean): number => {
        let sum = 0, count = 0;
        const at = (x: number, z: number): number => wornNoise(x, z, 5, 6, worn), d = 0.04;
        for (let j = 0; j < 120; j++) for (let i = 0; i < 120; i++) {
            const x = i * 0.05, z = j * 0.05;
            // The lie of the broad hills alone says where the slopes are, the same for either noise.
            const slope = Math.hypot(wornNoise(x + 0.2, z, 5, 1, 0) - wornNoise(x - 0.2, z, 5, 1, 0), wornNoise(x, z + 0.2, 5, 1, 0) - wornNoise(x, z - 0.2, 5, 1, 0));
            if (steep ? slope < 0.25 : slope > 0.08) continue;
            sum += Math.abs(at(x, z) - (at(x + d, z) + at(x - d, z) + at(x, z + d) + at(x, z - d)) / 4);
            count++;
        }
        return sum / count;
    };

    it('lays the fine folds thinner on the slopes and leaves them on the flats', () => {
        expect(rough(1, true)).toBeLessThan(rough(0, true) * 0.6);
        // The flats lose some too (their own smaller hills have slopes), but less: the slopes are the smoother of the two.
        expect(rough(1, true) / rough(1, false)).toBeLessThan((rough(0, true) / rough(0, false)) * 0.85);
    });

    it('is what the noise step runs when asked, the same every time, and the old noise when not', () => {
        const hills = (more: object) => land([{ op: 'fill', height: 0 }, { op: 'noise', amplitude: 200, scale: 300, seed: 4, ...more } as LandStep]);
        expect(Array.from(hills({ worn: 0.8 }).heights)).toEqual(Array.from(hills({ worn: 0.8 }).heights));
        expect(Array.from(hills({ worn: 0 }).heights)).toEqual(Array.from(hills({}).heights));
        expect(Array.from(hills({ worn: 0.8 }).heights)).not.toEqual(Array.from(hills({}).heights));
        for (const v of hills({ worn: 1 }).heights) expect(Math.abs(v)).toBeLessThanOrEqual(200);
    });
});

describe('what the water lays down', () => {
    // A block of hills standing on a plain: the cut ground of the hills has somewhere flat to come to rest.
    const n = 129;
    const range = (): Float32Array => {
        const h = lumps(n);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = j < n / 2 ? h[j * n + i]! * 3 : 20 - (j - n / 2) * 0.05;
        return h;
    };
    const worn = (deposit?: number): Float32Array => wearLand(range(), n, CELL, CELL, { amount: 1, repose: 38, seed: 3, ...(deposit === undefined ? {} : { deposit }) });
    const meanOfPlain = (h: Float32Array): number => h.subarray(n * Math.ceil(n / 2 + 2)).reduce((s, v) => s + v, 0) / (n * Math.floor(n / 2 - 2));

    it('is nothing unless asked for', () => {
        expect(worn(0)).toEqual(worn());
    });

    it('raises the plain below the hills, the more the more is asked, and no sample over the highest there was', () => {
        const none = meanOfPlain(worn()), half = meanOfPlain(worn(0.5)), all = meanOfPlain(worn(1));
        expect(half).toBeGreaterThan(none + 0.5);
        expect(all).toBeGreaterThan(half);
        const top = Math.max(...range());
        for (const v of worn(1)) expect(v).toBeLessThanOrEqual(top);
    });

    it('lays the same ground every time', () => {
        expect(worn(0.7)).toEqual(worn(0.7));
    });
});

describe('crests and beds of rock', () => {
    const n = 129;
    const steepness = (h: Float32Array): number[] => {
        const out: number[] = [];
        for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) out.push(Math.hypot(h[j * n + i + 1]! - h[j * n + i - 1]!, h[(j + 1) * n + i]! - h[(j - 1) * n + i]!) / (2 * CELL));
        return out;
    };
    const spread = (v: number[]): number => { const mean = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) / mean; };
    const hills = (): Float32Array => lumps(n).map((v) => v * 3);
    const worn = (strata?: { thickness: number; contrast?: number }): Float32Array => wearLand(hills(), n, CELL, CELL, { amount: 0.6, repose: 38, seed: 3, ...(strata ? { strata } : {}) });

    it('stands hard beds in faces and lays soft ones back', () => {
        expect(spread(steepness(worn({ thickness: 40, contrast: 0.9 })))).toBeGreaterThan(spread(steepness(worn())) * 1.1);
        expect(worn({ thickness: 40 })).toEqual(worn({ thickness: 40 }));
    });

    it('breaks a range into sharper ground with `craggy`, and leaves a noise without it as it was', () => {
        const noise = (over: object): Float32Array => land([{ op: 'noise', amplitude: 100, scale: 500, seed: 2, ...over }]).heights;
        expect(noise({ craggy: 0 })).toEqual(noise({}));
        expect(noise({ craggy: 1 })).not.toEqual(noise({}));
    });
});

describe('snow', () => {
    // A cone: its flanks steeper than snow rests near the top and laid back toward its foot.
    const cone: LandStep[] = [{ op: 'fill', height: 0 }, { op: 'hill', at: [0, 0], radius: 420, height: 320 }];
    const snowed = (over: object = {}) => land([...cone, { op: 'snow', above: 60, depth: 8, ...over } as LandStep]);

    it('lies above its line, on ground that holds it, and is read by `snowy`', () => {
        const bare = land(cone), white = snowed();
        expect(bare.snow).toBeNull();
        expect(white.snow!.some((v) => v > 0.9)).toBe(true);
        // Nothing falls below the line but what slid there, and nothing reaches the edge of the land.
        expect(white.snow![0]).toBe(0);
        for (let k = 0; k < white.heights.length; k++) expect(white.heights[k]!).toBeGreaterThanOrEqual(bare.heights[k]! - 1e-3);
        const painted = bakeLand({ version: 1, size: [1024, 1024], resolution: 129, steps: white.source.steps, layers: [{ name: 'rock' }, { name: 'snow', where: { snowy: 0.5 } }] } as LandSource);
        expect(painted.report.layers).toContainEqual(expect.objectContaining({ name: 'snow' }));
    });

    it('keeps less where the ground is steeper than it rests', () => {
        const held = (slide: number): number => snowed({ slide }).snow!.reduce((a, b) => a + b, 0);
        expect(held(15)).not.toBe(held(70));
    });

    it('cannot be asked about before any has fallen', () => {
        expect(() => land([...cone, { op: 'flatten', at: [0, 0], radius: 50, where: { snowy: 0.5 } }])).toThrow(/snow/);
    });
});

describe('what a bake keeps for the next', () => {
    const work = (seed: number): LandStep[] => [{ op: 'fill', height: 0 }, { op: 'noise', amplitude: 90, scale: 300, seed }, { op: 'wear', amount: 0.6 }, { op: 'erode', amount: 0.5 }];

    it('gives the same ground the second time, whatever was done with the first', () => {
        const first = land(work(11)).heights, copy = Float32Array.from(first);
        first.fill(0);
        expect(land(work(11)).heights).toEqual(copy);
    });

    it('works again where the ground or the numbers differ', () => {
        const one = land(work(12)).heights;
        expect(land(work(13)).heights).not.toEqual(one);
        expect(land([...work(12).slice(0, 2), { op: 'wear', amount: 0.9 }, { op: 'erode', amount: 0.5 }]).heights).not.toEqual(one);
    });
});

describe('beds seen', () => {
    const steps: LandStep[] = [{ op: 'fill', height: 0 }, { op: 'hill', at: [0, 0], radius: 420, height: 320 }, { op: 'wear', amount: 0.3, strata: { thickness: 40 } }];
    const share = (source: Partial<LandSource>): number => {
        const report = bakeLand({ version: 1, size: [1024, 1024], resolution: 129, steps, layers: [{ name: 'base' }, { name: 'bed', where: { above: 10, hard: 0.5 } }], ...source } as LandSource).report;
        return report.layers.find((l) => l.name === 'bed')!.cover;
    };

    it('are asked for by `hard`, hard and soft by turns up a slope', () => {
        expect(share({})).toBeGreaterThan(0.05);
        expect(() => land([{ op: 'fill', height: 1 }, { op: 'flatten', at: [0, 0], radius: 40, where: { hard: 0.5 } }])).toThrow(/strata/);
    });

    it('are as thick in a source written in another unit', () => {
        const small: Partial<LandSource> = { unit: 100 };
        expect(share(small)).toBeCloseTo(share({}), 2);
    });
});
