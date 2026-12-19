// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { fitRange, levelRange, nodeKey, orthographicGroundEye, parentOf, sameTerrainZoomCells, selectNodes, terrainDisplacementData, terrainLevelCount, terrainMorphEdges, terrainZoomBounds, type QuadtreeParams, type TerrainNode } from '../src/terrain/quadtree';
import { makePage, packPageHeightRange, PageRangeRow, pageRangesFit, PageTable, PAGE_SIDE } from '../src/terrain/pages';
import { NoiseSource, noised, type TerrainSource } from '../src/terrain/source';

const area: QuadtreeParams = { leafSize: 32, levels: 5, range0: 80, bounds: [-256, -256, 256, 256], minHeight: 0, maxHeight: 50 };
const covers = (nodes: TerrainNode[], x: number, z: number): number =>
    nodes.filter((n) => x >= n.x0 && x < n.x0 + n.size && z >= n.z0 && z < n.z0 + n.size).length;

describe('the ground\'s quadtree', () => {
    it('spends a small atlas on the sloping camera footprint instead of the ground below the eye', () => {
        const eye = [10, 600, 1250] as const;
        const pitch = 25 * Math.PI / 180, c = Math.cos(pitch), s = Math.sin(pitch);
        const t = Math.tan(Math.PI / 30);
        const bounds = terrainZoomBounds(eye, { x: 0, y: -s, z: -c }, 12, 16 / 9, 3500, 0, 100, { x: 1, y: 0, z: 0 });
        // The top edge meets the lowest terrain furthest away. The bottom edge hits the hilltops first.
        const end = 600 / (s - c * t), start = 500 / (s + c * t);
        expect(bounds[0]).toBeCloseTo(10 - end * t * 16 / 9);
        expect(bounds[1]).toBeCloseTo(1250 - end * (c + s * t));
        expect(bounds[3]).toBeCloseTo(1250 - start * (c - s * t));
        const fit = fitRange(share => ({
            leafSize: 128, levels: 6, range0: 400 * Math.tan(Math.PI / 6) / t * share,
            bounds: null, reach: 4096, minHeight: 0, maxHeight: 100, zoom: { bounds, baseRange: 400 * share },
        }), ...eye, 191);
        expect(fit.nodes.length).toBeLessThanOrEqual(191);
        expect(covers(fit.nodes.filter(n => n.level === 0), 10, 0)).toBe(1);
        expect(covers(fit.nodes, 10, 1250)).toBe(1);
    });

    it('reserves detail for the visible diagonal ridge while keeping the surrounding ground covered', () => {
        const pitch = Math.PI / 15, t = Math.tan(Math.PI / 60), q = Math.SQRT1_2;
        const eye = [10, 550 * Math.sin(pitch) + 50, 1250] as const;
        const forward = { x: -q * Math.cos(pitch), y: -Math.sin(pitch), z: -q * Math.cos(pitch) };
        const bounds = terrainZoomBounds(eye, forward, 6, 16 / 9, 3500, 0, 100, { x: q, y: 0, z: -q });
        const fit = fitRange(share => ({
            leafSize: 32, levels: 8, range0: 100 * Math.tan(Math.PI / 6) / t * share,
            bounds: null, reach: 4096, minHeight: 0, maxHeight: 100, zoom: { bounds, baseRange: 100 * share },
        }), ...eye, 191);
        expect(fit.nodes.length).toBeLessThanOrEqual(191);
        const x = eye[0] + forward.x * 550, z = eye[2] + forward.z * 550;
        expect(covers(fit.nodes.filter(n => n.level <= 1), x, z)).toBe(1);
        expect(covers(fit.nodes, eye[0] + 500, eye[2] + 500)).toBe(1);
    });

    it('keeps the same patches on the next stationary frame at the minimum detail share', () => {
        const eye = [10, 50, 1250] as const;
        const q = Math.SQRT1_2;
        const bounds = terrainZoomBounds(eye, { x: -q, y: 0, z: -q }, 1, 16 / 9, 16000, 0, 100, { x: q, y: 0, z: -q });
        const scale = Math.tan(Math.PI / 6) / Math.tan(Math.PI / 360);
        const tree = (share: number): QuadtreeParams => ({
            leafSize: 32, levels: terrainLevelCount(32, 16384), range0: 320 * scale * share,
            bounds: null, reach: 16384, minHeight: 0, maxHeight: 100, zoom: { bounds, baseRange: 320 * share },
        });
        const first = fitRange(tree, ...eye, 191);
        const next = fitRange(tree, ...eye, 191, first.share);
        expect(first.nodes.length).toBeLessThanOrEqual(191);
        expect(next.share).toBe(first.share);
        expect(next.nodes).toEqual(first.nodes);
    });

    it('invalidates cached zoom splits when only a diagonal limit crosses a parent corner', () => {
        const old = [-100, -100, 100, 100, -65, -80, 80, 80] as const;
        expect(sameTerrainZoomCells(old, [-100, -100, 100, 100, -66, -80, 80, 80], 32)).toBe(true);
        expect(sameTerrainZoomCells(old, [-100, -100, 100, 100, -63, -80, 80, 80], 32)).toBe(false);
        expect(sameTerrainZoomCells(old, [-100, -100, 100, 100], 32)).toBe(false);
    });

    it('clips far edges when a rolled perspective view straddles a thin height slab', () => {
        const s = Math.SQRT1_2;
        const bounds = terrainZoomBounds([0, 0, 0], { x: 0, y: 0, z: -1 }, 40, 2, 100, -1, 1, { x: s, y: s, z: 0 });
        // Neither far corner is in the slab. At y = 0, the vertical FOV limits the rotated diamond.
        const extent = Math.SQRT2 * 100 * Math.tan(Math.PI / 9) + 1;
        expect(bounds[0]).toBeCloseTo(-extent);
        expect(bounds[2]).toBeCloseTo(extent);
        expect(bounds[1]).toBeCloseTo(-100);
        expect(bounds[3]).toBeCloseTo(0);
    });

    it('keeps the ordinary ground cut when a zoomed camera looks entirely above the terrain', () => {
        const eye = [0, 80, 0] as const;
        const bounds = terrainZoomBounds(eye, { x: 0, y: 0.6, z: -0.8 }, 12, 2, 1000, 0, 50, { x: 1, y: 0, z: 0 });
        const zoom = { bounds, baseRange: area.range0 };
        expect(selectNodes({ ...area, range0: 800, zoom }, ...eye)).toEqual(selectNodes(area, ...eye));
    });

    it('preserves the rolled footprint when the terrain is far from the world origin', () => {
        const x = 2 ** 29, z = -x;
        // Looking straight down with 90 degrees of roll exchanges the landscape frame's two extents.
        const bounds = terrainZoomBounds([x, 500, z], { x: 0, y: -1, z: 0 }, 30, 2, 800, 0, 100, { x: 0, y: 0, z: 1 });
        const half = 500 * Math.tan(Math.PI / 12);
        expect(bounds[0] - x).toBeCloseTo(-half, 5);
        expect(bounds[1] - z).toBeCloseTo(-2 * half, 5);
        expect(bounds[2] - x).toBeCloseTo(half, 5);
        expect(bounds[3] - z).toBeCloseTo(2 * half, 5);
    });

    it('limits extra zoom detail to the visible slab while retaining balanced coverage', () => {
        const eye = [0, 850, 0] as const;
        const bounds = terrainZoomBounds(eye, { x: 0, y: -1, z: 0 }, 12, 2, 5000, 0, 100);
        const radius = Math.tan(Math.PI / 30) * Math.sqrt(5) * 850;
        expect(bounds[0]).toBeCloseTo(-radius);
        expect(bounds[3]).toBeCloseTo(radius);
        const tree = { ...area, bounds: null, reach: 4096, levels: 7, range0: 1600, maxHeight: 100 };
        const nodes = selectNodes({ ...tree, zoom: { bounds, baseRange: 300 } }, ...eye);
        expect(nodes.length).toBeLessThan(selectNodes(tree, ...eye).length / 2);
        const at = (x: number, z: number) => nodes.find(n => x >= n.x0 && x < n.x0 + n.size && z >= n.z0 && z < n.z0 + n.size)!;
        expect(at(120, 80).level).toBe(0);
        expect(at(3000, 0).level).toBeGreaterThan(0);
        for (const n of nodes) {
            for (const [x, z] of [[n.x0 - 1, n.z0], [n.x0 + n.size, n.z0], [n.x0, n.z0 - 1], [n.x0, n.z0 + n.size]] as const) {
                if (x >= -4096 && x < 4096 && z >= -4096 && z < 4096) {
                    expect(at(x, z).level).toBeLessThanOrEqual(n.level + 1);
                }
            }
        }
    });

    it('covers every place in the area exactly once', () => {
        const nodes = selectNodes(area, 10, 20, -30);
        for (let x = -250; x < 256; x += 17) for (let z = -250; z < 256; z += 19) expect(covers(nodes, x, z)).toBe(1);
    });

    it('is finest at the eye and coarsens with distance', () => {
        const nodes = selectNodes(area, 0, 5, 0);
        const at = (x: number, z: number) => nodes.find((n) => x >= n.x0 && x < n.x0 + n.size && z >= n.z0 && z < n.z0 + n.size)!;
        expect(at(1, 1).level).toBe(0);
        expect(at(250, 250).level).toBeGreaterThan(at(60, 60).level);
    });

    it('never puts two nodes more than a level apart side by side, so the morph closes every seam', () => {
        const nodes = selectNodes(area, 40, 10, 70);
        for (const a of nodes) for (const b of nodes) {
            const touch = a.x0 <= b.x0 + b.size && b.x0 <= a.x0 + a.size && a.z0 <= b.z0 + b.size && b.z0 <= a.z0 + a.size;
            if (touch) expect(Math.abs(a.level - b.level)).toBeLessThanOrEqual(1);
        }
    });

    it.each([false, true])('balances shared edges at low detail within the page budget (endless: %s)', (infinite) => {
        const tree = (share: number): QuadtreeParams => ({
            ...area, bounds: infinite ? null : [-121, -111, 116, 123], range0: 20 * share,
        });
        const fitted = fitRange(tree, 43, 24, 22, 80);
        expect(fitted.share).toBe(1);
        expect(fitted.nodes.length).toBeLessThanOrEqual(80);
        expect(fitted.nodes.some(n => n.level === 0)).toBe(true);
        for (const a of fitted.nodes) for (const b of fitted.nodes) {
            const touchesX = a.x0 + a.size === b.x0 && a.z0 < b.z0 + b.size && b.z0 < a.z0 + a.size;
            const touchesZ = a.z0 + a.size === b.z0 && a.x0 < b.x0 + b.size && b.x0 < a.x0 + a.size;
            if (touchesX || touchesZ) expect(Math.abs(a.level - b.level)).toBeLessThanOrEqual(1);
        }
        for (let x = -120; x < 116; x += 7) for (let z = -110; z < 123; z += 7) {
            expect(covers(fitted.nodes, x, z)).toBe(1);
        }
    });

    it('goes on round the eye for ground without end, as far as its top range', () => {
        const nodes = selectNodes({ ...area, bounds: null }, 5000, 10, -9000);
        expect(covers(nodes, 5000, -9000)).toBe(1);
        expect(covers(nodes, 5000 + levelRange(area, 4) * 0.9, -9000)).toBe(1);
        expect(nodes.every((n) => n.size === 32 * 2 ** n.level)).toBe(true);
    });

    it('fits and stitches the union of separate and overlapping camera regions', () => {
        const tree = (share: number): QuadtreeParams => ({
            ...area, bounds: null, reach: 260, range0: 64 * share,
            otherEyes: [[-6960, 5, 32], [7000, 5, 12]],
        });
        const { nodes } = fitRange(tree, -7000, 5, 12, 160);
        expect(nodes.length).toBeLessThanOrEqual(160);
        expect(covers(nodes, 0, 12)).toBe(0);
        const points = [-7000, -6960, 7000];
        for (const x of points) {
            expect(covers(nodes, x, 12)).toBe(1);
            expect(covers(nodes, x + 250, 12)).toBe(1);
            expect(nodes.some(node => node.level === 0 && covers([node], x, 12))).toBe(true);
        }
        for (const a of nodes) for (const b of nodes) {
            const touchesX = a.x0 + a.size === b.x0 && a.z0 < b.z0 + b.size && b.z0 < a.z0 + a.size;
            const touchesZ = a.z0 + a.size === b.z0 && a.x0 < b.x0 + b.size && b.x0 < a.x0 + a.size;
            if (touchesX || touchesZ) expect(Math.abs(a.level - b.level)).toBeLessThanOrEqual(1);
        }
    });

    it('anchors orthographic LOD to the terrain seen along the center ray', () => {
        const forward = { x: 0, y: -0.8, z: -0.6 };
        expect(orthographicGroundEye([5, 40, 20], forward, 0, 16, 24, area.bounds)).toEqual([5, 40, -4]);
        expect(orthographicGroundEye([5, 120, 80], forward, 0, 16, 24, area.bounds)).toEqual([5, 40, -4]);
    });

    it('keeps the LOD anchor finite when the view ray is parallel to the ground', () => {
        const forward = { x: 0, y: 0, z: -1 };
        const offset = [1000, 1200, 1200, 1400] as const;
        expect(orthographicGroundEye([1005, 12, 1400], forward, 0, 16, 24, offset)).toEqual([1005, 40, 1300]);
        expect(orthographicGroundEye([1005, 12, 900], forward, 0, 16, 24, offset)).toEqual([1005, 40, 1300]);
    });

    it('moves the shallow orthographic cut with the camera on endless terrain', () => {
        const forward = { x: 0, y: -0.05, z: -Math.sqrt(1 - 0.05 ** 2) };
        const origin = orthographicGroundEye([0, 12, 0], forward, 0, 16, 24, null);
        const moved = orthographicGroundEye([1000, 12, -8000], forward, 0, 16, 24, null);
        expect(moved[0] - origin[0]).toBe(1000);
        expect(moved[2] - origin[2]).toBeCloseTo(-8000, 9);
    });

    it.each([-16, 16])('keeps the terrain cut inside the orthographic depth interval at height %s', height => {
        const forward = { x: 0, y: -0.12, z: -Math.sqrt(1 - 0.12 ** 2) };
        const [, , z] = orthographicGroundEye([0, height, 0], forward, 0, 0, 24, null, 40);
        expect(z).toBeCloseTo(forward.z * Math.sign(height) * 40, 9);
    });

    it('finds a node\'s parent', () => {
        expect(parentOf({ level: 0, ix: 3, iz: -1, x0: 96, z0: -32, size: 32 }, 32)).toEqual({ level: 1, ix: 1, iz: -1, x0: 64, z0: -64, size: 64 });
    });

    it('keeps a coarse edge in place and snaps the two adjacent fine edges, including at negative coordinates', () => {
        const node = (level: number, ix: number, iz: number): TerrainNode => {
            const size = 32 * 2 ** level;
            return { level, ix, iz, size, x0: ix * size, z0: iz * size };
        };
        const coarse = node(1, -2, -2);
        const fineA = node(0, -2, -4), fineB = node(0, -2, -3);
        const levelMatch = node(1, -2, -1);
        const drawn = new Map([coarse, fineA, fineB, levelMatch].map(n => [nodeKey(n.level, n.ix, n.iz), n]));
        expect(terrainMorphEdges(coarse, drawn)).toBe(1 << 2);
        expect(terrainMorphEdges(fineA, drawn)).toBe(2);
        expect(terrainMorphEdges(fineB, drawn)).toBe(2);
        expect(terrainMorphEdges(levelMatch, drawn)).toBe(0);
    });

    it('uses the coarsest displacement footprint at diagonal joins and coarse edge midpoints', () => {
        const node = (level: number, ix: number, iz: number): TerrainNode => {
            const size = 32 * 2 ** level;
            return { level, ix, iz, size, x0: ix * size, z0: iz * size };
        };
        const key = (n: TerrainNode) => nodeKey(n.level, n.ix, n.iz);
        const coarse = node(2, 0, 0);
        const west = node(1, -1, 0), westHalf = node(1, -1, 1), north = node(1, 0, -1);
        const diagonal = node(0, -1, -1);
        const data = terrainDisplacementData(new Map([coarse, west, westHalf, north, diagonal].map(n => [key(n), n])));
        const corner = (n: TerrainNode, index: number) => (data.get(key(n))!.corners >> (2 * index)) & 3;
        expect(corner(coarse, 0)).toBe(1);
        expect(corner(west, 1)).toBe(2);
        expect(corner(north, 2)).toBe(2);
        expect(corner(diagonal, 3)).toBe(3);
        expect(corner(west, 3)).toBe(2);
        expect(corner(westHalf, 1)).toBe(2);
        expect(corner(coarse, 3)).toBe(0);
    });

    it.each([false, true])('covers a large terrain with fine cells within a small page budget (endless: %s)', (infinite) => {
        const leafSize = 0.32, range0 = 0.2, reach = 1_000_000;
        const bounds = infinite ? null : [-reach / 2, -reach / 2, reach / 2, reach / 2] as const;
        const result = fitRange(share => ({ leafSize, range0: range0 * share, bounds, minHeight: 0, maxHeight: 0,
            levels: terrainLevelCount(infinite ? range0 * share : leafSize, reach) }), 0, reach, 0, 32);
        expect(result.nodes.length).toBeLessThanOrEqual(32);
        expect(result.nodes.some(n => n.level > 15)).toBe(true);
        const edge = (infinite ? reach : reach / 2) - 1;
        for (const x of [-edge, 0, edge]) for (const z of [-edge, 0, edge]) expect(covers(result.nodes, x, z)).toBe(1);
    });
});

describe('ground without end', () => {
    const ground = new NoiseSource({ seed: 4, frequency: 3, octaves: 5, persistence: 0.5, ridged: 0.3, warp: 0.3, erosion: 1, sizeX: 1000, height: 200,
        rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 });

    it('is the same ground for the same seed anywhere, as far out as it is asked', () => {
        const a = ground.height(123456.5, -98765.25), b = new NoiseSource({ ...(ground as unknown as { p: object }).p } as ConstructorParameters<typeof NoiseSource>[0]).height(123456.5, -98765.25);
        expect(a).toBe(b);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(200);
    });

    it.each([
        { warp: 0, erosion: 0, ridged: 0, height: 66.2799973006219 },
        { warp: 0.3, erosion: 0, ridged: 0.3, height: 74.27881659146016 },
        { warp: 0.3, erosion: 1, ridged: 0.3, height: 70.74069597860378 },
        { warp: 0, erosion: 4, ridged: 1, height: 65.05441845559717 },
    ])('keeps version 1 heights with warp=$warp, erosion=$erosion, ridged=$ridged', ({ warp, erosion, ridged, height }) => {
        const source = new NoiseSource({ ...ground.toData(), warp, erosion, ridged });
        expect(source.height(123456.5, -98765.25)).toBe(height);
        for (const [x, z] of [[123456.5, -98765.25], [0, 0], [-1000, 4000], [-0.25, 1.75]] as const) {
            expect(source.height(x, z)).toBe(source.sample(x, z)[0] * source.maxHeight);
        }
    });

    it('has a slope that is the derivative of its noise', () => {
        const e = 1e-4;
        for (const [x, y] of [[0.3, 0.7], [5.5, -3.2], [-12.1, 9.9]] as const) {
            const [, dx, dy] = noised(x, y, 7);
            expect(dx).toBeCloseTo((noised(x + e, y, 7)[0] - noised(x - e, y, 7)[0]) / (2 * e), 4);
            expect(dy).toBeCloseTo((noised(x, y + e, 7)[0] - noised(x, y - e, 7)[0]) / (2 * e), 4);
        }
    });
});

describe('the pages', () => {
    const ground = new NoiseSource({ seed: 2, frequency: 2, octaves: 4, persistence: 0.5, ridged: 0, warp: 0, erosion: 0, sizeX: 500, height: 100,
        rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 });

    it('hold a node\'s heights to a 65535th of the ground\'s range, with a border, and its box', async () => {
        const page = await makePage(ground, 64, -32, 32);
        const n = PAGE_SIDE;
        // The first sample past the border is the node's corner.
        const k = (1 * n + 1) * 4;
        const h = ((page.heights[k]! * 256 + page.heights[k + 1]!) / 65535) * 100;
        expect(h).toBeCloseTo(ground.height(64, -32), 1);
        expect(page.min).toBeLessThanOrEqual(page.max);
        expect(page.heights.length).toBe(n * n * 4);
    });

    it.each(['points', 'region'] as const)('uses a single height range for a page sampled by %s', async kind => {
        let lowerReads = 0, upperReads = 0;
        const source: TerrainSource = {
            infinite: true, bounds: null,
            get minHeight() { lowerReads++; return -20; },
            get maxHeight() { upperReads++; return 60; },
            height: (x) => x < 0 ? null : 20,
            normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        if (kind === 'region') source.region = (_x, _z, _step, count) => ({
            heights: Float32Array.from({ length: count * count }, (_, i) => i % count === 0 ? -20 : 20),
        });
        const page = await makePage(source, 0, 0, 64);
        const decoded = -20 + 32768 / 65535 * 80;
        expect([page.min, page.max]).toEqual([decoded, decoded]);
        expect([...page.heights.slice(0, 2)]).toEqual([0, 0]);
        expect([...page.heights.slice(4, 6)]).toEqual([128, 0]);
        expect([lowerReads, upperReads]).toEqual([1, 1]);
    });

    it('keeps page heights decodable after the source range expands and contracts', async () => {
        let minHeight = -20, maxHeight = 60;
        const source: TerrainSource = {
            infinite: true, bounds: null, get minHeight() { return minHeight; }, get maxHeight() { return maxHeight; },
            height: () => 20, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const before = await makePage(source, 0, 0, 64);
        minHeight = -40; maxHeight = 160;
        const after = await makePage(source, 64, 0, 64);
        minHeight = -20; maxHeight = 60;
        expect(before.heightRange).toEqual([-20, 80]);
        expect(after.heightRange).toEqual([-40, 200]);
        for (const page of [before, after]) {
            const bytes = packPageHeightRange(page.heightRange!);
            const packed = new DataView(bytes.buffer);
            const min = packed.getFloat32(0, true), span = packed.getFloat32(4, true);
            const actual = min + (page.heights[0]! * 256 + page.heights[1]!) / 65535 * span;
            expect([page.min, page.max]).toEqual([actual, actual]);
            expect(Math.abs(actual - 20)).toBeLessThan(span / 65535);
        }
        for (const atlasSize of [512, 1024, 2048]) expect(pageRangesFit(new PageTable(atlasSize))).toBe(true);
    });

    it('uploads shared height ranges once and refills them after atlas storage is lost', () => {
        const ranges = new PageRangeRow(4);
        const row = new Uint8Array(32);
        const writes: [number, number][] = [];
        const put = (x: number, width: number, bytes: Uint8Array) => {
            writes.push([x, width]);
            row.set(bytes, x * 4);
        };
        const common = [-20, 80] as const;
        const changed = [-40, 200] as const;
        const packed = (slot: number) => row.slice(slot * 8, slot * 8 + 8);
        ranges.write(2, common, put);
        ranges.write(1, common, put);
        expect(writes).toEqual([[0, 8]]);
        for (let slot = 0; slot < 4; slot++) expect(packed(slot)).toEqual(packPageHeightRange(common));

        ranges.write(1, changed, put);
        ranges.write(1, changed, put);
        expect(packed(1)).toEqual(packPageHeightRange(changed));
        expect(packed(2)).toEqual(packPageHeightRange(common));
        ranges.write(1, common, put);
        expect(packed(1)).toEqual(packPageHeightRange(common));
        expect(writes).toEqual([[0, 8], [2, 2], [2, 2]]);

        ranges.clear();
        row.fill(0);
        ranges.write(3, common, put);
        expect(writes.at(-1)).toEqual([0, 8]);
        expect(packed(3)).toEqual(packPageHeightRange(common));
    });

    it('give a full atlas\'s oldest page up for a new one, but not one drawn this frame', () => {
        const table = new PageTable(PAGE_SIDE * 2);
        expect(table.capacity).toBe(4);
        for (let i = 0; i < 4; i++) expect(table.claim(`p${i}`, 0, 1)).not.toBeNull();
        expect(table.claim('fresh', 0, 1)).toBeNull();
        table.tick();
        table.touch('p2'); table.touch('p3');
        const page = table.claim('fresh', 0, 1)!;
        expect(table.get('p0')).toBeUndefined();
        expect(table.get('p1')).toBeDefined();
        expect(page.slot).toBe(0);
    });

    it('keeps a page the ground changed under, drawn as it was, until it is made again in its own slot', () => {
        const table = new PageTable(PAGE_SIDE * 2);
        const slot = table.claim('a', 0, 1)!.slot;
        table.claim('b', 0, 1);
        table.markStale((key) => key === 'a');
        // Still there to draw: an edit leaves no hole while its pages are rebuilt.
        expect(table.get('a')).toBeDefined();
        expect(table.isStale('a')).toBe(true);
        expect(table.isStale('b')).toBe(false);
        const again = table.claim('a', 0.25, 2)!;
        expect(again.slot).toBe(slot);
        expect(again.min).toBe(0.25);
        expect(again.max).toBe(2);
        expect(table.isStale('a')).toBe(false);
        expect(table.size).toBe(2);
    });

    it('preserves a visible page and queued GPU slot until another slot can hold the CPU upload', () => {
        const table = new PageTable(PAGE_SIDE * 2);
        const live = table.claim('live', 0, 1)!;
        table.claim('other', 0, 1);
        table.claim('visible', 0, 1);
        const reserved = table.hold('gpu')!;
        table.markStale(key => key === 'live');
        const write = vi.fn();
        expect(table.upload('live', 2, 3, write)).toBeNull();
        expect(table.upload('gpu', 2, 3, write)).toBeNull();
        expect(write).not.toHaveBeenCalled();

        table.tick();
        table.touch('live');
        table.touch('visible');
        const oldSlot = live.slot;
        const replaced = table.upload('live', 2, 3, slot => {
            expect(slot).not.toBe(oldSlot);
            expect(slot).not.toBe(reserved);
            expect(table.get('live')).toMatchObject({ slot: oldSlot, min: 0, stale: true });
        });
        expect(replaced).toMatchObject({ min: 2, max: 3, stale: false });
        expect(table.get('other')).toBeUndefined();
        expect(table.claim('gpu', 0, 1)?.slot).toBe(reserved);
        expect(table.claim('new', 0, 1)?.slot).toBe(oldSlot);
    });
});

describe('a tree fitted to the pages there are', () => {
    // Six kilometres of ground on 1.5 m cells at a detail of 4: what a fjord's cliffs cracked at, wanting 1153 pages of 900.
    const island = (share: number): QuadtreeParams => ({ leafSize: 48, levels: 8, range0: 480 * share, bounds: [-3072, -3072, 3072, 3072], minHeight: 0, maxHeight: 528 });

    it('keeps its whole range where the nodes fit', () => {
        const fitted = fitRange(island, -300, 119, -640, 5000);
        expect(fitted.share).toBe(1);
        expect(fitted.nodes).toEqual(selectNodes(island(1), -300, 119, -640));
    });

    it('gives up range until the nodes fit, and no more than that', () => {
        expect(selectNodes(island(1), -300, 119, -640).length).toBeGreaterThan(900);
        const fitted = fitRange(island, -300, 119, -640, 765);
        expect(fitted.nodes.length).toBeLessThanOrEqual(765);
        expect(fitted.share).toBeLessThan(1);
        expect(selectNodes(island(fitted.share / 0.9), -300, 119, -640).length).toBeGreaterThan(765);
        expect(fitted.nodes).toEqual(selectNodes(island(fitted.share), -300, 119, -640));
    });

    it('coarsens the endless terrain on its original atlas lattice when reducing detail range is insufficient', () => {
        const leafSize = 768;
        const tree = (share: number): QuadtreeParams => {
            const range0 = 12000 * share;
            return { leafSize, range0, levels: terrainLevelCount(range0, 22000), bounds: null, minHeight: 0, maxHeight: 100 };
        };
        const eye = [920, 116, -5800] as const;
        const budget = 41;
        const fitted = fitRange(tree, ...eye, budget);
        expect(selectNodes(tree(fitted.share), ...eye).length).toBeGreaterThan(budget);
        expect(fitted.nodes.length).toBeLessThanOrEqual(budget);
        expect(fitted.nodes.some(node => node.level < tree(fitted.share).levels - 1)).toBe(true);
        expect(fitRange(tree, ...eye, budget, fitted.share).nodes).toEqual(fitted.nodes);
        for (const node of fitted.nodes) {
            expect(node.size).toBe(leafSize * 2 ** node.level);
            expect([node.x0, node.z0]).toEqual([node.ix * node.size, node.iz * node.size]);
        }
        const params = tree(fitted.share);
        const reach = levelRange(params, params.levels - 1);
        for (const dx of [-0.999, -0.5, 0, 0.5, 0.999]) {
            for (const dz of [-0.999, -0.5, 0, 0.5, 0.999]) {
                const x = eye[0] + dx * reach, z = eye[2] + dz * reach;
                expect(fitted.nodes.filter(node => x >= node.x0 && x < node.x0 + node.size &&
                    z >= node.z0 && z < node.z0 + node.size)).toHaveLength(1);
            }
        }
    });

    it('keeps the authored reach and finer ground under the eye on a small atlas', () => {
        const leafSize = 768;
        const reach = 22000;
        const levels = terrainLevelCount(leafSize, reach);
        const eye = [920, 150, -5800] as const;
        const fitted = fitRange(share => ({
            leafSize, reach, levels, range0: 12000 * share, bounds: null, minHeight: 0, maxHeight: 100,
        }), ...eye, 41);

        expect(fitted.nodes.length).toBeLessThanOrEqual(41);
        const at = (x: number, z: number) => fitted.nodes.filter(node =>
            node.x0 <= x && node.x0 + node.size > x && node.z0 <= z && node.z0 + node.size > z);
        expect(at(eye[0], eye[2])).toEqual([expect.objectContaining({ level: 2 })]);
        for (const dx of [-0.999, 0, 0.999]) for (const dz of [-0.999, 0, 0.999]) {
            expect(at(eye[0] + dx * reach, eye[2] + dz * reach)).toHaveLength(1);
        }
        for (const node of fitted.nodes) {
            expect(node.x0).toBeLessThan(eye[0] + reach);
            expect(node.x0 + node.size).toBeGreaterThan(eye[0] - reach);
            expect(node.z0).toBeLessThan(eye[2] + reach);
            expect(node.z0 + node.size).toBeGreaterThan(eye[2] - reach);
        }
    });

    it('keeps complete root coverage when the atlas could not even hold the roots', () => {
        const fitted = fitRange(island, -300, 119, -640, 1);
        expect(fitted.share).toBeLessThanOrEqual(0.01);
        expect(fitted.nodes).toHaveLength(4);
        expect(fitted.nodes.every(node => node.level === island(fitted.share).levels - 1)).toBe(true);
        expect(fitRange(island, -300, 119, -640, 1, fitted.share).nodes).toEqual(fitted.nodes);
    });

    it('holds what it settled on, and takes range back only with room to spare', () => {
        const settled = fitRange(island, -300, 119, -640, 765).share;
        expect(fitRange(island, -300, 119, -640, 765, settled).share).toBe(settled);
        // A budget just over what the next step up wants is not room: one far over it is.
        const next = selectNodes(island(settled / 0.9), -300, 119, -640).length;
        expect(fitRange(island, -300, 119, -640, next + 1, settled).share).toBe(settled);
        const expanded = fitRange(island, -300, 119, -640, next * 2, settled);
        expect(expanded.share).toBeCloseTo(settled / 0.9, 9);
        expect(expanded.nodes).toEqual(selectNodes(island(expanded.share), -300, 119, -640));
    });
});
