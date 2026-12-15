// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { PageJoins, pageJoinRows, PAGE_JOIN_SHADE_ONLY, OVERVIEW_JOIN, OVERVIEW_CONTINUE_END, TERRAIN_JOIN_CLIP_HIGH, TERRAIN_JOIN_CLIP_LOW, TERRAIN_JOIN_RECORDS } from '../src/terrain/pageJoins';
import { PAGE_SIDE, PageTable } from '../src/terrain/pages';
import { nodeKey, terrainDisplacementData, terrainMorphEdges, type TerrainNode } from '../src/terrain/quadtree';

describe('streamed terrain page joins', () => {
    it('packs the coarse edge and midpoint for the fine pages on its negative X side', () => {
        const table = new PageTable(512);
        const node = (level: number, ix: number, iz: number): TerrainNode => {
            const size = 32 * 2 ** level;
            return { level, ix, iz, x0: ix * size, z0: iz * size, size };
        };
        const key = (n: TerrainNode) => nodeKey(n.level, n.ix, n.iz);
        const coarse = node(1, 0, 0), lower = node(0, -1, 0), upper = node(0, -1, 1);
        const drawn = new Map([coarse, lower, upper].map(n => [key(n), n]));
        const owner = table.claim(key(coarse), -4, 60)!;
        const a = table.claim(key(lower), 0, 20)!, b = table.claim(key(upper), 15, 50)!;
        const joins = new PageJoins(table);
        const upload = vi.fn<(y: number, height: number, bytes: Uint8Array) => void>();
        joins.sync(drawn, 0, upload);
        const [y, rows, bytes] = upload.mock.calls[0]!;
        expect(y).toBe(table.perRow * PAGE_SIDE);
        expect(y + rows).toBeLessThan(table.atlasSize);
        expect(joins.bounds.get(key(lower))).toEqual([-4, 60]);

        const entry = (slot: number, record: number) => [...bytes.slice((TERRAIN_JOIN_RECORDS * slot + record) * 4, (TERRAIN_JOIN_RECORDS * slot + record + 1) * 4)];
        // Red/green name the slot, blue is the level delta and alpha packs the offsets (-1, 0) and (-1, 1).
        expect(entry(a.slot, 1)).toEqual([owner.slot, 0, 1, 3 + 4 * 16]);
        expect(entry(a.slot, 7)).toEqual(entry(a.slot, 1));
        expect(entry(b.slot, 5)).toEqual([owner.slot, 0, 1, 3 + 5 * 16]);
        expect(entry(owner.slot, 0)).toEqual([0, 0, 0, 0]);

        joins.sync(new Map(drawn), 0, upload);
        expect(upload).toHaveBeenCalledTimes(1);
        table.claim(key(coarse), -6, 90);
        joins.sync(drawn, 0, upload);
        expect(joins.bounds.get(key(lower))).toEqual([-6, 90]);
        expect(upload).toHaveBeenCalledTimes(1);
        joins.clear();
        joins.sync(drawn, 0, upload);
        expect(upload).toHaveBeenCalledTimes(2);
        joins.sync(drawn, 0.75, upload);
        const transition = upload.mock.calls[2]![2];
        expect(transition[(a.slot * TERRAIN_JOIN_RECORDS + 1) * 4 + 2]).toBe(128 + 64 + 1);
        expect(transition[(a.slot * TERRAIN_JOIN_RECORDS + 7) * 4 + 2]).toBe(1);
    });

    it('joins procedural shading to its coarse neighbour without making a height join', () => {
        const table = new PageTable(512);
        const coarse = { level: 1, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 };
        const fine = { level: 0, ix: -1, iz: 0, x0: -32, z0: 0, size: 32 };
        const beside = { ...fine, iz: 1, z0: 32 };
        const key = (node: TerrainNode) => nodeKey(node.level, node.ix, node.iz);
        const drawn = new Map([coarse, fine, beside].map(node => [key(node), node]));
        const coarsePage = table.claim(key(coarse), -50, 50)!;
        const finePage = table.claim(key(fine), 0, 10)!;
        table.claim(key(beside), 0, 10);
        const joins = new PageJoins(table, true);
        const upload = vi.fn<(y: number, rows: number, bytes: Uint8Array) => void>();
        joins.sync(drawn, 0, upload);

        const edges = joins.edgesFor(drawn);
        for (const [id, node] of drawn) expect(edges?.get(id)).toBe(terrainMorphEdges(node, drawn));
        const expected = terrainDisplacementData(drawn);
        const lookup = vi.spyOn(drawn, 'has');
        expect(terrainDisplacementData(drawn, edges)).toEqual(expected);
        expect(lookup).not.toHaveBeenCalled();
        joins.sync(drawn, 0, upload);
        expect(joins.edgesFor(drawn)).toBe(edges);
        joins.clear();
        expect(joins.edgesFor(drawn)).toBeUndefined();

        const bytes = upload.mock.calls[0]![2];
        const edge = (finePage.slot * TERRAIN_JOIN_RECORDS + 1) * 4;
        expect([...bytes.slice(edge, edge + 4)]).toEqual([
            coarsePage.slot, 0, OVERVIEW_JOIN | OVERVIEW_CONTINUE_END | PAGE_JOIN_SHADE_ONLY | 1, 3 + 4 * 16,
        ]);
        const firstCorner = (finePage.slot * TERRAIN_JOIN_RECORDS + 4) * 4;
        expect(bytes.slice(firstCorner, firstCorner + 16).every(value => value === 0)).toBe(true);
        expect(joins.bounds.size).toBe(0);
    });

    it('continues overview blending across matching coarse pages only while both sides are drawn', () => {
        const table = new PageTable(512);
        const joins = new PageJoins(table);
        const node = (level: number, ix: number, iz: number): TerrainNode => {
            const size = 32 * 2 ** level;
            return { level, ix, iz, x0: ix * size, z0: iz * size, size };
        };
        const key = (p: TerrainNode) => nodeKey(p.level, p.ix, p.iz);
        const near = node(0, -1, -1), beside = node(0, -1, 0);
        const coarse = node(1, 0, -1), coarseBeside = node(1, 0, 0);
        const drawn = new Map([near, beside, coarse, coarseBeside].map(p => [key(p), p]));
        for (const page of drawn.keys()) table.claim(page, 0, 1);
        const upload = vi.fn<(y: number, height: number, bytes: Uint8Array) => void>();
        const flags = (p: TerrainNode) => upload.mock.lastCall![2][(table.get(key(p))!.slot * TERRAIN_JOIN_RECORDS + 1) * 4 + 2];

        joins.sync(drawn, 0.75, upload);
        expect(flags(near)).toBe(128 + 64 + 1);
        expect(flags(beside)).toBe(128 + 32 + 1);

        drawn.delete(key(coarseBeside));
        table.forget(page => page === key(coarseBeside));
        expect(joins.edgesFor(drawn)).toBeUndefined();
        joins.sync(drawn, 0.75, upload);
        expect(flags(near)).toBe(128 + 1);
    });

    it('packs the clipped sample limits of both pages in a fine-to-overview join', () => {
        const table = new PageTable(512);
        const fine = { level: 0, ix: -1, iz: -2, x0: -32, z0: -64, size: 32 };
        const coarse = { level: 1, ix: 0, iz: -1, x0: 0, z0: -64, size: 64 };
        const full = { level: 0, ix: -1, iz: -1, x0: -32, z0: -32, size: 32 };
        const nodeId = (node: TerrainNode) => nodeKey(node.level, node.ix, node.iz);
        const drawn = new Map([fine, coarse, full].map(node => [nodeId(node), node]));
        for (const key of drawn.keys()) table.claim(key, 0, 1);
        const joins = new PageJoins(table);
        const upload = vi.fn<(y: number, rows: number, bytes: Uint8Array) => void>();
        joins.sync(drawn, 0.75, upload, [-64, -61.3, 64, 64]);
        const bytes = upload.mock.calls[0]![2];
        const read = (node: TerrainNode, record: number): number[] => {
            const slot = table.get(nodeId(node))!.slot;
            const at = (TERRAIN_JOIN_RECORDS * slot + record) * 4;
            return [(bytes[at]! + 256 * bytes[at + 1]!) / 65535, (bytes[at + 2]! + 256 * bytes[at + 3]!) / 65535];
        };

        expect(read(fine, TERRAIN_JOIN_CLIP_LOW)[1]).toBeCloseTo(2.7 / 32, 4);
        expect(read(coarse, TERRAIN_JOIN_CLIP_LOW)[1]).toBeCloseTo(2.7 / 64, 4);
        expect(read(fine, TERRAIN_JOIN_CLIP_HIGH)).toEqual([1, 1]);
        expect(read(coarse, TERRAIN_JOIN_CLIP_HIGH)).toEqual([1, 1]);
        expect(read(full, TERRAIN_JOIN_CLIP_HIGH)).toEqual([0, 0]);
    });

    it('fits below the page atlas at every terrain quality size', () => {
        for (const size of [512, 1024, 2048]) {
            const table = new PageTable(size), rows = pageJoinRows(table);
            expect(rows * size).toBeGreaterThanOrEqual(TERRAIN_JOIN_RECORDS * table.capacity);
            expect(table.perRow * PAGE_SIDE + rows).toBeLessThan(size);
        }
    });

    it('retries a failed upload and clears departed joins in just their atlas row', () => {
        const table = new PageTable(2048);
        const joins = new PageJoins(table);
        const coarse: TerrainNode = { level: 1, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 };
        const fine: TerrainNode = { level: 0, ix: -1, iz: 0, x0: -32, z0: 0, size: 32 };
        const drawn = new Map([['1:0:0', coarse], ['0:-1:0', fine]]);
        table.claim('1:0:0', -20, 60);
        const firstSlotInSecondRow = Math.ceil(table.atlasSize / TERRAIN_JOIN_RECORDS);
        for (let slot = 1; slot < firstSlotInSecondRow; slot++) table.claim(`unused-${slot}`, 0, 1);
        table.claim('0:-1:0', 0, 1);
        const upload = vi.fn<(y: number, height: number, bytes: Uint8Array) => void>();
        joins.sync(drawn, 0, upload);
        expect(upload.mock.lastCall?.slice(0, 2)).toEqual([joins.firstRow, pageJoinRows(table)]);
        expect(joins.bounds.get('0:-1:0')).toEqual([-20, 60]);

        const priorEdges = joins.edgesFor(drawn);
        expect(priorEdges?.get('0:-1:0')).toBe(2 << 2);
        const onlyFine = new Map([['0:-1:0', fine]]);
        upload.mockImplementationOnce(() => { throw new Error('upload failed'); });
        expect(() => joins.sync(onlyFine, 0, upload)).toThrow('upload failed');
        expect(joins.edgesFor(onlyFine)).toBeUndefined();
        expect(joins.edgesFor(drawn)).toBe(priorEdges);
        // A camera can return to the cut with resident join records before
        // the failed cut is retried. Its joined heights still count for culling.
        joins.sync(drawn, 0, upload);
        expect(upload).toHaveBeenCalledTimes(2);
        expect(joins.bounds.get('0:-1:0')).toEqual([-20, 60]);
        joins.sync(onlyFine, 0, upload);
        expect(upload).toHaveBeenCalledTimes(3);
        expect(joins.bounds.has('0:-1:0')).toBe(false);
        expect(joins.edgesFor(onlyFine)?.get('0:-1:0')).toBe(0);
        expect(joins.edgesFor(drawn)).toBeUndefined();
        const [row, height, pixels] = upload.mock.lastCall!;
        expect([row, height]).toEqual([joins.firstRow + 1, 1]);
        expect(pixels).toEqual(new Uint8Array(table.atlasSize * 4));
        joins.sync(onlyFine, 0, upload);
        expect(upload).toHaveBeenCalledTimes(3);
    });
});
