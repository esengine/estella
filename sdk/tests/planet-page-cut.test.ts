// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import { describe, expect, it, vi } from 'vitest';
import type { App } from '../src/app/app';
import { Material } from '../src/render/material';
import { Planet, PlanetPlugin } from '../src/terrain/planetPlugin';
import { PlanetPageJoins } from '../src/terrain/planetPageJoins';
import { orderPageRequests, PAGE_SIDE, PageTable } from '../src/terrain/pages';
import { PAGE_SHARE } from '../src/terrain/pageFit';
import { canHoldPlanetPageCut, resolvePlanetPageCut, type PlanetPageCutCache, type PlanetPageSelection } from '../src/terrain/planetPageCut';
import { sphereEdgeMorph } from '../src/terrain/planetEdgeStitch';
import { FACES, direction, fitSphereRange, levelsFor, nodeRect, selectSphereNodes, sphereNodeKey, type SphereNode } from '../src/terrain/sphere';

const roots = FACES.map((_, face) => ({ face, level: 1, ix: 0, iz: 0 }));
const children = (face: number): SphereNode[] =>
    [0, 1, 2, 3].map(i => ({ face, level: 0, ix: i % 2, iz: i >> 1 }));
const keys = (nodes: readonly SphereNode[]) => new Set(nodes.map(sphereNodeKey));
const selection = (nodes: readonly SphereNode[]): PlanetPageSelection => ({
    tree: { radius: 1, minHeight: 0, maxHeight: 0, leafSize: 1, range0: 1 },
    eye: [10, 0, 0], levels: 2, finest: 0, share: 1, nodes,
});
const load = (table: PageTable, nodes: readonly SphereNode[]): void => {
    for (const key of keys(nodes)) expect(table.claim(key, 0, 1)).not.toBeNull();
};

describe('planet page cuts', () => {
    it('keeps the placed planet cut and its atlas slots until new edge records upload', () => {
        const plugin = new PlanetPlugin();
        const table = new PageTable(512);
        const joins = PlanetPageJoins.create(table)!;
        const first = selection([...roots.slice(1), ...children(0)]);
        const next = { ...selection([...roots.filter(node => node.face !== 1), ...children(1)]), share: 1.5 };
        load(table, [...roots, ...children(0), ...children(1)]);
        const built = {
            table, joins, tree: first.tree, instance: 1, drawRoot: 1, wanted: new Map(), data: Planet._default,
            visibleCut: undefined as Parameters<typeof canHoldPlanetPageCut>[2] | undefined,
        };
        const demand = { request: vi.fn() };
        const app = { pipeline: { demand } } as unknown as App;
        let selected = first;
        plugin['eye'] = () => [...selected.eye];
        plugin['cutOf'] = () => ({ ...selected, budget: table.capacity, requestedFinest: 0, held: 1 });
        plugin['makePages'] = () => {};
        plugin['pack'] = () => {};
        plugin['setGroundCentre'] = () => {};
        const place = vi.fn();
        plugin['place'] = (_app, _root, _built, cut) => place(cut);
        const publish = vi.spyOn(table, 'publishDrawn');
        const sync = vi.spyOn(joins, 'sync').mockImplementation(() => {});
        const uniform = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        const draw = () => plugin['draw'](app, 1 as never, built as never, { x: 0, y: 0, z: 0 });
        const rejectUpload = () => { throw new Error('join upload rejected'); };
        try {
            sync.mockImplementationOnce(rejectUpload);
            draw();
            expect(new Set(built.visibleCut?.nodes.keys())).toEqual(keys(roots));
            expect(uniform).toHaveBeenCalledWith(1, 'u_planetPageJoins', 0);
            expect(demand.request).toHaveBeenCalledOnce();
            place.mockClear();
            publish.mockClear();
            demand.request.mockClear();
            uniform.mockClear();

            draw();
            const original = built.visibleCut;
            expect(original?.nodes.size).toBe(9);
            expect(publish.mock.calls).toEqual([[original!.nodes]]);
            expect(uniform).toHaveBeenCalledWith(1, 'u_planetPageJoins', joins.firstRow);
            uniform.mockClear();
            selected = next;
            sync.mockImplementationOnce(rejectUpload);

            draw();
            expect(built.visibleCut).toBe(original);
            expect(place).toHaveBeenCalledTimes(1);
            expect(publish).toHaveBeenCalledTimes(1);
            expect(uniform).not.toHaveBeenCalled();
            expect(demand.request).toHaveBeenCalledOnce();

            draw();
            expect(built.visibleCut?.nodes.has(sphereNodeKey(children(1)[0]!))).toBe(true);
            expect(publish).toHaveBeenLastCalledWith(built.visibleCut!.nodes);
            expect(place).toHaveBeenCalledTimes(2);
            expect(uniform).toHaveBeenCalledWith(1, 'u_lodRange0', 1.5);
        } finally {
            uniform.mockRestore();
        }
    });

    it('requests a stitchable cut even when the atlas forces a very short LOD range', () => {
        const table = new PageTable(512);
        const tree = { radius: 1024, minHeight: 0, maxHeight: 20, leafSize: 1.6, range0: 1 };
        const eye = [690.3990820569355, 632.6896222512513, -463.764972147002] as const;
        const levels = levelsFor(tree.radius, tree.leafSize);
        const budget = Math.floor(table.capacity * PAGE_SHARE);
        const chosen = { tree, eye, levels, ...fitSphereRange(tree, eye, levels, 0, budget, 1) };
        const cache = {};
        const cut = resolvePlanetPageCut(table, chosen, cache);

        expect(chosen.nodes).toContainEqual({ face: 0, level: 4, ix: 56, iz: 63 });
        expect(cut.target.has('0:4:56:63')).toBe(false);
        expect(cut.target.has('0:5:28:31')).toBe(true);
        expect(cut.target.has(sphereNodeKey({ face: 1, level: levels - 1, ix: 0, iz: 0 }))).toBe(true);
        expect(cut.wanted.size).toBeLessThanOrEqual(budget);
        for (const node of cut.target.values()) {
            const edges = sphereEdgeMorph(levels, node, cut.target);
            for (let shift = 0; shift < 12; shift += 3) expect((edges >> shift) & 7).toBeLessThanOrEqual(6);
        }
        for (let face = 0; face < FACES.length; face++) {
            const area = [...cut.target.values()].filter(node => node.face === face)
                .reduce((sum, node) => sum + nodeRect(levels, node).span ** 2, 0);
            expect(area).toBe(4);
        }

        load(table, [...cut.wanted.values()]);
        const settled = resolvePlanetPageCut(table, chosen, cache);
        expect(settled.ready).toBe(settled.target);
        expect(settled.wanted.size).toBe(0);
    });

    it('keeps a resident cut across camera moves while refreshing its range and page state', () => {
        const table = new PageTable(PAGE_SIDE * 4);
        const cache: PlanetPageCutCache = {};
        const chosen = selection([...roots.slice(1), ...children(0)]);
        load(table, [...roots, ...chosen.nodes]);
        const first = resolvePlanetPageCut(table, chosen, cache);
        const moved: PlanetPageSelection = { ...chosen, eye: [10, 0.01, 0], share: 0.9,
            nodes: chosen.nodes.map(node => ({ ...node })) };
        const second = resolvePlanetPageCut(table, moved, cache);
        expect(second.target).toBe(first.target);
        expect(second.ready).toBe(first.ready);
        expect(second.range0).toBe(0.9);

        const missing = sphereNodeKey(children(0)[0]!);
        table.forget(key => key === missing);
        const pending = resolvePlanetPageCut(table, moved, cache);
        expect(new Set(pending.ready.keys())).toEqual(keys(roots));
        expect(pending.wanted.has(missing)).toBe(true);

        const empty = new PageTable(PAGE_SIDE * 4);
        expect(resolvePlanetPageCut(empty, moved, cache).ready.size).toBe(0);
    });

    it('shows complete cuts while one face finishes ahead of its neighbour', () => {
        const table = new PageTable(PAGE_SIDE * 4);
        const chosen = selection([...roots.filter(r => r.face !== 0 && r.face !== 3), ...children(0), ...children(3)]);
        const cache = {};
        const resolve = () => resolvePlanetPageCut(table, chosen, cache);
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
        expect(new Set(cut.ready.keys())).toEqual(keys(chosen.nodes));
        expect(cut.wanted.size).toBe(0);
    });

    it('reserves scarce pages for the target and the roots while streaming a small atlas', () => {
        const table = new PageTable(512);
        const tree = { radius: 2 ** 21, minHeight: 0, maxHeight: 0.12, leafSize: 16, range0: 30 };
        const eye = [(tree.radius + 8) * Math.SQRT1_2, 0, (tree.radius + 8) * Math.SQRT1_2] as const;
        const levels = levelsFor(tree.radius, tree.leafSize);
        const budget = Math.floor(table.capacity * PAGE_SHARE);
        const chosen = { tree, eye, levels, ...fitSphereRange(tree, eye, levels, levels - 12, budget, 1) };
        const cache = {};
        const cold = resolvePlanetPageCut(table, chosen, cache);

        const needed = new Set([...cold.target.keys(), ...cold.roots.keys()]);
        expect(needed.size).toBeLessThanOrEqual(budget);
        expect(new Set(cold.wanted.keys())).toEqual(needed);
        load(table, [...cold.roots.values()]);
        const waiting = resolvePlanetPageCut(table, chosen, cache);
        expect(waiting.ready).toBe(waiting.roots);

        load(table, [...waiting.wanted.values()]);
        const settled = resolvePlanetPageCut(table, chosen, cache);
        expect(settled.ready).toBe(settled.target);
        expect(settled.wanted.size).toBe(0);
    });

    it('draws the ground under the eye finer and finer while its pages arrive, long before the far side has its own', () => {
        const table = new PageTable(2048);
        const tree = { radius: 1_000_000, minHeight: 0, maxHeight: 0, leafSize: 4800, range0: 24000 };
        const eye = [30_000, 1_000_300, 20_000] as const;
        const levels = levelsFor(tree.radius, tree.leafSize);
        const chosen = { tree, eye, levels, ...fitSphereRange(tree, eye, levels, 0, Math.floor(table.capacity * PAGE_SHARE), 1) };
        const cache: PlanetPageCutCache = {};
        const total = resolvePlanetPageCut(table, chosen, cache).wanted.size;
        const drawn: { pages: number; finest: number }[] = [];
        let pages = 0;
        for (;;) {
            const cut = resolvePlanetPageCut(table, chosen, cache);
            const finest = Math.min(...[...cut.ready.values()].map(node => node.level));
            if (cut.ready.size && finest < (drawn[drawn.length - 1]?.finest ?? Infinity)) drawn.push({ pages, finest });
            const next = orderPageRequests(cut.wanted, new Set(), () => 0, cut.stages).next().value;
            if (!next) break;
            load(table, [next.node]);
            pages++;
        }
        expect(drawn[0]).toEqual({ pages: FACES.length, finest: levels - 1 });
        // Every level on the way down is drawn, and the finest is there for a small share of what the whole view takes.
        expect(drawn.map(d => d.finest)).toEqual(Array.from({ length: levels }, (_, i) => levels - 1 - i));
        expect(drawn[drawn.length - 1]!.pages).toBeLessThan(total / 3);
        expect(pages).toBeLessThanOrEqual(total);
    });

    it('queues only the target and roots while an earlier atlas is still displayed', () => {
        const table = new PageTable(PAGE_SIDE * 30);
        const tree = { radius: 1024, minHeight: 0, maxHeight: 20, leafSize: 32, range0: 400 };
        const eye = [1080, 26, 9] as const;
        const levels = levelsFor(tree.radius, tree.leafSize);
        const chosen = { tree, eye, levels, ...fitSphereRange(tree, eye, levels, 0, 765, 1) };
        const cache: PlanetPageCutCache = {};
        const initial = resolvePlanetPageCut(table, chosen, cache);
        const needed = new Set([...initial.target.keys(), ...initial.roots.keys()]);
        expect(initial.wanted.size).toBeGreaterThan(needed.size);

        const hidden = resolvePlanetPageCut(table, chosen, cache, false);
        expect(hidden.target).toBe(initial.target);
        expect(new Set(hidden.wanted.keys())).toEqual(needed);
        expect(resolvePlanetPageCut(table, chosen, cache, false)).toBe(hidden);
        expect(new Set(resolvePlanetPageCut(table, chosen, cache).wanted.keys())).toEqual(new Set(initial.wanted.keys()));

        const movedEye = [-1080, 26, 9] as const;
        const moved = { tree, eye: movedEye, levels, ...fitSphereRange(tree, movedEye, levels, 0, 765, chosen.share) };
        const next = resolvePlanetPageCut(table, moved, cache, false);
        expect(new Set(next.target.keys())).not.toEqual(new Set(hidden.target.keys()));
        expect(new Set(next.wanted.keys())).toEqual(new Set([...next.target.keys(), ...next.roots.keys()]));

        load(table, [...next.wanted.values()]);
        const ready = resolvePlanetPageCut(table, moved, cache, false);
        expect(ready.ready).toBe(ready.target);
        expect(ready.wanted.size).toBe(0);
    });

    it('does not display a cached fallback that would block the next cut from loading', () => {
        const table = new PageTable(PAGE_SIDE * 4);
        const chosen: PlanetPageSelection = {
            ...selection([...roots.slice(2), ...children(0), ...children(1)]),
            streamAncestors: false,
        };
        const cache: PlanetPageCutCache = {};
        resolvePlanetPageCut(table, chosen, cache);
        const fallback = [...roots.filter(node => node.face !== 2 && node.face !== 3), ...children(2), ...children(3)];
        cache.selection!.fallbacks.set('0.875:0', new Map(fallback.map(node => [sphereNodeKey(node), node])));
        load(table, [...roots, ...fallback]);

        const cut = resolvePlanetPageCut(table, chosen, cache);
        expect(new Set(cut.ready.keys())).toEqual(keys(roots));
        expect(new Set(cut.wanted.keys())).toEqual(keys([...children(0), ...children(1)]));
    });

    it('keeps a previous complete cut only while its replacement fits beside it', () => {
        const previous = [...roots.filter(r => r.face !== 0), ...children(0)];
        const chosen = [...roots.filter(r => r.face !== 3), ...children(3)];
        for (const [side, canHold] of [[3, false], [4, true]] as const) {
            const table = new PageTable(PAGE_SIDE * side);
            load(table, previous);
            if (canHold) load(table, [roots[0]!]);
            const previousCut = resolvePlanetPageCut(table, selection(previous), {}).ready;
            const nextCut = resolvePlanetPageCut(table, selection(chosen), {});
            const displayed = { nodes: previousCut, eye: [10, 0, 0] as const, range0: 1, lodRadius: 1 };
            expect(canHoldPlanetPageCut(table, nextCut, displayed, [10, 0.5, 0])).toBe(canHold);
            expect(canHoldPlanetPageCut(table, nextCut, displayed, [-10, 0, 0])).toBe(false);
        }
    });

    it('keeps the finer resident ground under the eye during a small-atlas camera pan', () => {
        const table = new PageTable(512);
        const tree = { radius: 4096, minHeight: 0, maxHeight: 0.12, leafSize: 1.6, range0: 3 };
        const levels = levelsFor(tree.radius, tree.leafSize);
        const budget = Math.floor(table.capacity * PAGE_SHARE);
        const eyeAt = (u: number) => direction(4, u, 0.003).map(value => value * (tree.radius + 3)) as [number, number, number];
        const select = (eye: ReturnType<typeof eyeAt>, held: number) => ({
            tree, eye, levels, ...fitSphereRange(tree, eye, levels, levels - 12, budget, held),
        });
        const cache = {};
        const start = select(eyeAt(-109 / 110), 1);
        load(table, [...resolvePlanetPageCut(table, start, cache).wanted.values()]);
        const resident = resolvePlanetPageCut(table, start, cache);
        expect(resident.ready).toBe(resident.target);

        const end = select(eyeAt(-109 / 110 + 0.0025), start.share);
        const waiting = resolvePlanetPageCut(table, end, cache);
        expect(waiting.ready).toBe(waiting.roots);
        const visible = { nodes: resident.ready, eye: start.eye, range0: resident.range0, lodRadius: tree.radius };
        expect(canHoldPlanetPageCut(table, waiting, visible, end.eye)).toBe(true);

        load(table, [...waiting.wanted.values()]);
        const settled = resolvePlanetPageCut(table, end, cache);
        expect(settled.ready).toBe(settled.target);
        expect(canHoldPlanetPageCut(table, settled, visible, end.eye)).toBe(false);
    });

    it('requests missing coarse coverage even when every visible page is ready', () => {
        const table = new PageTable(PAGE_SIDE * 4);
        const chosen = [...roots.slice(1), ...children(0)];
        load(table, chosen);

        const cut = resolvePlanetPageCut(table, selection(chosen), {});
        expect(cut.ready).toBe(cut.target);
        expect(new Set(cut.wanted.keys())).toEqual(keys([roots[0]!]));
        expect(new Set(cut.roots.keys())).toEqual(keys(roots));
    });

    it('keeps fine ground near the eye while two far-side pages are still loading', () => {
        const table = new PageTable(PAGE_SIDE * 30);
        const tree = { radius: 1024, minHeight: 0, maxHeight: 20, leafSize: 32, range0: 400 };
        const eye = [1080, 26, 9] as const;
        const levels = levelsFor(tree.radius, tree.leafSize);
        const chosen = { tree, eye, levels, ...fitSphereRange(tree, eye, levels, 0, 765, 1) };
        const delayedKeys = ['1:4:0:0', '1:4:3:3'];
        const delayed = chosen.nodes.filter(node => delayedKeys.includes(sphereNodeKey(node)));
        expect(delayed).toHaveLength(2);
        const cache = {};
        const initial = resolvePlanetPageCut(table, chosen, cache);
        load(table, [...initial.wanted.values()].filter(node => !delayedKeys.includes(sphereNodeKey(node))));

        const waiting = resolvePlanetPageCut(table, chosen, cache);
        expect(waiting.range0).toBeLessThan(tree.range0 * chosen.share);
        expect([...waiting.ready.values()].some(node => node.face === 0 && node.level === 0)).toBe(true);
        expect(new Set(waiting.ready.keys())).toEqual(keys(selectSphereNodes({ ...tree, range0: waiting.range0 }, ...eye, levels)));
        expect(new Set(waiting.wanted.keys())).toEqual(new Set(delayedKeys));

        load(table, delayed);
        const settled = resolvePlanetPageCut(table, chosen, cache);
        expect(settled.ready).toBe(settled.target);
        expect(settled.range0).toBe(tree.range0 * chosen.share);
        expect(settled.wanted.size).toBe(0);
    });
});
