// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import { describe, expect, it } from 'vitest';
import { PAGE_SIDE, PageTable } from '../src/terrain/pages';
import { canHoldPlanetPageCut, resolvePlanetPageCut } from '../src/terrain/planetPageCut';
import { FACES, sphereNodeKey, type SphereNode } from '../src/terrain/sphere';

const roots = FACES.map((_, face) => ({ face, level: 1, ix: 0, iz: 0 }));
const children = (face: number): SphereNode[] =>
    [0, 1, 2, 3].map(i => ({ face, level: 0, ix: i % 2, iz: i >> 1 }));
const keys = (nodes: readonly SphereNode[]) => new Set(nodes.map(sphereNodeKey));
const load = (table: PageTable, nodes: readonly SphereNode[]): void => {
    for (const key of keys(nodes)) expect(table.claim(key, 0, 1)).not.toBeNull();
};

describe('planet page cuts', () => {
    it('shows complete cuts while one face finishes ahead of its neighbour', () => {
        const table = new PageTable(PAGE_SIDE * 4);
        const chosen = [...roots.filter(r => r.face !== 0 && r.face !== 3), ...children(0), ...children(3)];
        const cache = {};
        const resolve = () => resolvePlanetPageCut(table, chosen, 2, cache);
        load(table, [...roots.filter(r => r.face !== 3), ...children(0)]);
        let cut = resolve();
        expect(cut.ready.size).toBe(0);
        expect(cut.wanted.has(sphereNodeKey(roots[3]!))).toBe(true);

        load(table, [roots[3]!]);
        cut = resolve();
        expect(new Set(cut.ready.keys())).toEqual(keys(roots));
        expect(new Set(cut.wanted.keys())).toEqual(keys(children(3)));
        expect(resolve()).toBe(cut);

        load(table, children(3));
        cut = resolve();
        expect(cut.ready).toBe(cut.target);
        expect(new Set(cut.ready.keys())).toEqual(keys(chosen));
        expect(cut.wanted.size).toBe(0);
    });

    it('keeps a previous complete cut only while its replacement fits beside it', () => {
        const previous = [...roots.filter(r => r.face !== 0), ...children(0)];
        const chosen = [...roots.filter(r => r.face !== 3), ...children(3)];
        for (const [side, canHold] of [[3, false], [4, true]] as const) {
            const table = new PageTable(PAGE_SIDE * side);
            load(table, previous);
            const previousCut = resolvePlanetPageCut(table, previous, 2, {}).ready;
            const nextCut = resolvePlanetPageCut(table, chosen, 2, {});
            expect(canHoldPlanetPageCut(table, nextCut, previousCut)).toBe(canHold);
        }
    });

    it('requests missing coarse coverage even when every visible page is ready', () => {
        const table = new PageTable(PAGE_SIDE * 4);
        const chosen = [...roots.slice(1), ...children(0)];
        load(table, chosen);

        const cut = resolvePlanetPageCut(table, chosen, 2, {});
        expect(cut.ready).toBe(cut.target);
        expect(new Set(cut.wanted.keys())).toEqual(keys([roots[0]!]));
        expect(new Set(cut.roots.keys())).toEqual(keys(roots));
    });
});
