// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { PageJoins, pageJoinRows } from '../src/terrain/pageJoins';
import { PAGE_SIDE, PageTable } from '../src/terrain/pages';
import { nodeKey, type TerrainNode } from '../src/terrain/quadtree';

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

        const entry = (slot: number, record: number) => [...bytes.slice((8 * slot + record) * 4, (8 * slot + record + 1) * 4)];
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
        expect(transition[(a.slot * 8 + 1) * 4 + 2]).toBe(128 + 64 + 1);
        expect(transition[(a.slot * 8 + 7) * 4 + 2]).toBe(1);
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
        const flags = (p: TerrainNode) => upload.mock.lastCall![2][(table.get(key(p))!.slot * 8 + 1) * 4 + 2];

        joins.sync(drawn, 0.75, upload);
        expect(flags(near)).toBe(128 + 64 + 1);
        expect(flags(beside)).toBe(128 + 32 + 1);

        drawn.delete(key(coarseBeside));
        table.forget(page => page === key(coarseBeside));
        joins.sync(drawn, 0.75, upload);
        expect(flags(near)).toBe(128 + 1);
    });

    it('fits below the page atlas at every terrain quality size', () => {
        for (const size of [512, 1024, 2048]) {
            const table = new PageTable(size), rows = pageJoinRows(table);
            expect(rows * size).toBeGreaterThanOrEqual(8 * table.capacity);
            expect(table.perRow * PAGE_SIDE + rows).toBeLessThan(size);
        }
    });
});
