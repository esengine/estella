// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../src/app/app';
import { MeshRenderer, Transform } from '../src/ecs/component';
import { ComponentMutationReader, type ComponentMutationBatch } from '../src/ecs/ComponentMutationReader';
import { readComponentProjection } from '../src/ecs/componentProjection';
import { BakesRes } from '../src/runtime/bakes';
import { RuntimeConfig } from '../src/defaults';
import { Renderer } from '../src/render/renderer';
import { PageJoins } from '../src/terrain/pageJoins';
import { makePage, makePageJob, orderPageRequests, PageTable, PAGE_SIDE, resolvePageCut, uploadPageReplies, type PageCutCache, type PageImage } from '../src/terrain/pages';
import { noiseProvider, ProviderSource } from '../src/terrain/provider';
import { parentOf, terrainZoomBounds, type TerrainNode } from '../src/terrain/quadtree';
import { SurfaceCache, type SurfaceRequest } from '../src/terrain/surfaceCache';
import type { TerrainSource } from '../src/terrain/source';
import { Terrain, TerrainPlugin, Terrains } from '../src/terrain/terrainPlugin';
import { NodePlacementTracker, type NodePlacement } from '../src/terrain/nodePlacement';

describe('incremental terrain pages', () => {
    it('budgets rejected uploads and retries them behind pages that have not had a turn', () => {
        const pixels = new Uint8Array(4);
        const image: PageImage = { min: 0, max: 1, heights: pixels, paint: pixels, paint2: pixels };
        const replies = new Map([['blocked', image], ['ready', image]]);
        const asked = new Set(replies.keys());
        const wanted = new Map(replies);
        const upload = vi.fn((key: string) => key === 'ready');

        expect(uploadPageReplies(replies, asked, wanted, upload, () => false)).toBe(false);
        expect(upload.mock.calls.map(([key]) => key)).toEqual(['blocked']);
        expect([...replies.keys()]).toEqual(['ready', 'blocked']);
        expect(asked.size).toBe(2);
        expect(wanted.size).toBe(2);

        upload.mockClear();
        expect(uploadPageReplies(replies, asked, wanted, upload, () => true)).toBe(true);
        expect(upload.mock.calls.map(([key]) => key)).toEqual(['ready', 'blocked']);
        expect([...replies.keys()]).toEqual(['blocked']);
        expect([...asked]).toEqual(['blocked']);
        expect([...wanted.keys()]).toEqual(['blocked']);
    });

    it('reuses a stable cut across unrelated writes and refreshes it on node writes or a missing journal window', () => {
        const tracker = new NodePlacementTracker();
        const app = { world: { onCoreDisconnect: () => () => {} }, wasmModule: { registry_readEntityChanges() {} } } as unknown as App;
        const nodes = new Map([['node', 2]]) as Parameters<NodePlacementTracker['updates']>[1];
        const drawn = new Map([['node', 1]]);
        const initial = { drawn, registry: {}, revision: 10, worldRevision: 1 } as unknown as NodePlacement;
        const batch = (entities: number[], full = false) => ({ entities: new Set(entities), full } as unknown as ComponentMutationBatch);
        const read = vi.spyOn(ComponentMutationReader.prototype, 'read')
            .mockReturnValueOnce(batch([], true)).mockReturnValueOnce(batch([90]))
            .mockReturnValueOnce(batch([2])).mockReturnValueOnce(null);
        const commit = vi.spyOn(ComponentMutationReader.prototype, 'commit').mockImplementation(() => {});
        const at = (revision: number, worldRevision = 1) => ({ ...initial, revision, worldRevision });
        try {
            expect(tracker.updates(app, nodes, drawn, at(10), at(11))).toBe(drawn);
            expect(tracker.updates(app, nodes, drawn, at(11), at(12))).toBeUndefined();
            expect(tracker.updates(app, nodes, drawn, at(10), at(12))).toBe(drawn);
            expect(tracker.updates(app, nodes, drawn, at(12), at(12, 2))).toEqual(drawn);
            expect(tracker.updates(app, nodes, drawn, at(12, 2), at(14, 2))).toBe(drawn);
            expect(read).toHaveBeenCalledTimes(4);
            expect(read).toHaveBeenLastCalledWith({ refreshWorld: false });
        } finally {
            tracker.dispose(app);
            read.mockRestore();
            commit.mockRestore();
        }
    });

    it.each([
        { resident: 1, uploaded: 1, drawn: 2 },
        { resident: 0, uploaded: 2, drawn: 2 },
        { resident: 0, uploaded: 1, drawn: 0 },
    ])('uses complete coverage as soon as it arrives with $resident resident and $uploaded new pages', ({ resident, uploaded, drawn }) => {
        const plugin = new TerrainPlugin();
        const left = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 };
        const right = { ...left, ix: 1, x0: 64 };
        const tree = { leafSize: 64, levels: 1, range0: 64, bounds: null, minHeight: 0, maxHeight: 40 };
        const built = {
            instance: 1, data: Terrain._default, source: tree, table: new PageTable(PAGE_SIDE * 2),
            targets: [], wanted: new Map<string, TerrainNode>(), pageCut: {} as PageCutCache<TerrainNode>,
        };
        const keys = ['0:0:0', '0:1:0'];
        for (const key of keys.slice(0, resident)) built.table.claim(key, 0, 40);
        plugin['eye'] = () => null;
        plugin['cutOf'] = () => ({ nodes: [left, right], share: 1, held: 1, tree, input: [] });
        plugin['makePages'] = () => {
            expect([...built.wanted.keys()]).toEqual(keys.slice(resident));
            for (const key of keys.slice(resident, resident + uploaded)) {
                built.table.claim(key, 0, 40);
                built.wanted.delete(key);
            }
        };
        plugin['surfaces'] = () => new Map();
        const place = vi.fn();
        plugin['place'] = (_app, _root, _built, pages) => place([...pages.keys()]);
        plugin['draw']({} as App, 1 as never, { x: 0, y: 0, z: 0 }, built as never);
        expect(place).toHaveBeenCalledWith(keys.slice(0, drawn));
        expect(built.pageCut.hasUncovered).toBe(drawn < keys.length);
        expect(built.pageCut.lastDrawn?.drawn.size).toBe(drawn);
    });

    it.each(['ready', 'unavailable', 'stalled', 'waiting for edge records'])('hands off covered terrain as the replacement draw becomes %s', (surfaceState) => {
        const plugin = new TerrainPlugin();
        const left = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 };
        const right = { ...left, ix: 1, x0: 64 };
        const tree = { leafSize: 64, levels: 1, range0: 64, bounds: null, minHeight: 0, maxHeight: 0 };
        const request = vi.fn();
        const app = { pipeline: { demand: { request } } } as unknown as App;
        const placed: number[] = [], retired: number[] = [];
        const build = (instance: number, layers: string[]) => ({
            data: { ...Terrain._default, layers }, instance, source: tree,
            table: new PageTable(PAGE_SIDE * 2), targets: [], wanted: new Map(), pageDrawFrame: 0,
            packed: '', layerSources: { current: () => true, record: () => {} }, previousDraw: undefined,
            surfaceOn: true, baked: { perRow: 2, rows: 1, failed: false },
            surfacePlan: { requests: [{ key: '0:0:0' }, { key: '0:1:0' }] },
        });
        const old = build(1, []);
        old.table.claim('0:0:0', 0, 0);
        old.table.claim('0:1:0', 0, 0);
        const next = { ...build(2, ['grass.esterrainlayer']), previousDraw: old, pageJoins: undefined as PageJoins | undefined };
        const draw = () => plugin['draw'](app, 1 as never, { x: 0, y: 0, z: 0 }, next as never);
        plugin['eye'] = () => null;
        plugin['makePages'] = () => {};
        plugin['cutOf'] = () => ({ nodes: [left, right], share: 1, held: 1, tree, input: [] });
        const bakedSurfaces = new Map([['0:0:0', 0]]);
        plugin['surfaces'] = () => bakedSurfaces;
        plugin['place'] = (_app, _root, built) => { placed.push(built.instance); };
        plugin['destroy'] = (_app, built) => {
            expect(placed.at(-1)).toBe(2);
            retired.push(built.instance);
        };

        next.table.claim('0:0:0', 0, 0);
        draw();
        expect(placed).toEqual([1]);

        next.table.claim('0:1:0', 0, 0);
        draw();
        expect(placed).toEqual([1, 1]);
        expect(retired).toEqual([]);

        next.packed = '["grass.esterrainlayer"]';
        draw();
        expect(placed).toEqual([1, 1, 1]);
        expect(retired).toEqual([]);

        if (surfaceState === 'ready' || surfaceState === 'waiting for edge records') bakedSurfaces.set('0:1:0', 1);
        if (surfaceState === 'unavailable') next.baked.failed = true;
        if (surfaceState === 'stalled') next.pageDrawFrame = 1000;
        if (surfaceState === 'waiting for edge records') {
            next.pageJoins = new PageJoins(next.table);
            vi.spyOn(next.pageJoins, 'sync').mockImplementation(() => {})
                .mockImplementationOnce(() => { throw new Error('join upload rejected'); });
            expect(() => draw()).not.toThrow();
            expect(next.previousDraw).toBe(old);
            expect(placed).toEqual([1, 1, 1, 1]);
            expect(retired).toEqual([]);
            expect(request).toHaveBeenCalledOnce();
        }

        draw();
        expect(placed.at(-1)).toBe(2);
        expect(placed.filter(instance => instance === 2)).toHaveLength(1);
        expect(retired).toEqual([1]);
        expect(next.previousDraw).toBeUndefined();
    });

    it('keeps the displayed atlas when its covered replacement is missing an edge page', () => {
        const plugin = new TerrainPlugin();
        const node = (level: number, ix: number, iz: number): TerrainNode => {
            const size = 32 * 2 ** level;
            return { level, ix, iz, x0: ix * size, z0: iz * size, size };
        };
        const tree = { leafSize: 32, levels: 3, range0: 20, bounds: null, minHeight: 0, maxHeight: 50 };
        const chosen = [node(1, -1, 0), node(1, -1, 1), node(0, 0, 0), node(0, 0, 1)];
        const build = (instance: number) => ({
            instance, data: Terrain._default, source: tree, table: new PageTable(PAGE_SIDE * 4),
            targets: [], wanted: new Map<string, TerrainNode>(), pageCut: {} as PageCutCache<TerrainNode>,
        });
        const old = build(1);
        const next = { ...build(2), previousDraw: old };
        const app = { pipeline: { demand: { request: vi.fn() } } } as unknown as App;
        const place = vi.fn();
        const retire = vi.fn();
        plugin['eye'] = () => null;
        plugin['makePages'] = () => {};
        plugin['cutOf'] = () => ({ nodes: chosen, share: 1, held: 1, tree, input: [] });
        plugin['surfaces'] = () => new Map();
        plugin['place'] = (_app, _root, built) => place(built.instance);
        plugin['destroy'] = (_app, built) => retire(built.instance);

        for (const n of chosen) old.table.claim(`${n.level}:${n.ix}:${n.iz}`, 0, 50);
        for (const key of ['2:-1:0', '0:0:0', '0:0:1']) next.table.claim(key, 0, 50);
        const draw = () => plugin['draw'](app, 1 as never, { x: 0, y: 0, z: 0 }, next as never);
        draw();
        expect(next.pageCut.hasUncovered).toBe(false);
        expect(next.wanted.has('1:0:0')).toBe(true);
        expect(next.pageCut.lastDrawn).toBeUndefined();
        expect(place.mock.calls).toEqual([[1]]);
        expect(retire).not.toHaveBeenCalled();

        next.table.claim('1:0:0', 0, 50);
        draw();
        expect(next.pageCut.lastDrawn?.stitchable).toBe(true);
        expect(place.mock.calls).toEqual([[1], [2]]);
        expect(retire.mock.calls).toEqual([[1]]);
    });

    it.each([
        { decoder: 'shared', range: [0, 180] },
        { decoder: 'per-page', range: undefined },
    ])('keeps a shared-range draw frozen until a $decoder replacement has its selected pages', ({ range }) => {
        const plugin = new TerrainPlugin();
        const node: TerrainNode = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 32 };
        const other = { ...node, ix: 1, x0: 32 };
        const source = { leafSize: 32, levels: 2, range0: 20, bounds: null, minHeight: 0, maxHeight: 180 };
        const build = (instance: number, sharedHeightRange?: number[]) => ({
            instance, data: Terrain._default, source, sharedHeightRange,
            table: new PageTable(PAGE_SIDE * 2), targets: [], wanted: new Map<string, TerrainNode>(),
        });
        const old = build(1, [0, 100]);
        old.table.claim('0:0:0', 0, 100);
        old.table.claim('0:1:0', 0, 100);
        const next = { ...build(2, range), previousDraw: old };
        next.table.claim('1:0:0', 0, 180);
        const makePages = vi.fn(), place = vi.fn(), retire = vi.fn();
        plugin['eye'] = () => null;
        plugin['cutOf'] = () => ({ nodes: [node, other], share: 1, held: 1, tree: source, input: [] });
        plugin['surfaces'] = () => new Map();
        plugin['makePages'] = (_app, built) => makePages(built.instance);
        plugin['place'] = (_app, _root, built) => place(built.instance);
        plugin['destroy'] = (_app, built) => retire(built.instance);
        const app = {} as App;
        const draw = () => plugin['draw'](app, 1 as never, { x: 0, y: 0, z: 0 }, next as never);

        draw();
        expect(makePages.mock.calls).toEqual([[2]]);
        expect(place).not.toHaveBeenCalled();
        expect(retire).not.toHaveBeenCalled();
        expect(next.previousDraw).toBe(old);

        next.table.claim('0:0:0', 0, 180);
        next.table.claim('0:1:0', 0, 180);
        draw();
        expect(place.mock.calls).toEqual([[2]]);
        expect(retire.mock.calls).toEqual([[1]]);
        expect(next.previousDraw).toBeUndefined();
    });

    it('measures requests only when their level is needed and preserves priority', () => {
        const wanted = new Map([
            ['far', { level: 0, distance: 30 }],
            ['first', { level: 0, distance: 10 }],
            ['already asked', { level: 2, distance: 2 }],
            ['second', { level: 0, distance: 10 }],
            ['coarse', { level: 1, distance: 60 }],
        ]);
        const measured: number[] = [];
        const order = orderPageRequests(wanted, new Set(['already asked']), node => {
            measured.push(node.distance);
            return node.distance;
        });
        expect(order.next().value).toMatchObject({ key: 'coarse' });
        expect(measured).toEqual([]);
        expect([...order].map(request => request.key)).toEqual(['first', 'second', 'far']);
        expect(measured).toEqual([30, 10, 10]);
    });

    it('keeps the current surface atlas and slots until the replacement is ready', () => {
        const plugin = new TerrainPlugin();
        const active = new SurfaceCache(128, 2, 1);
        const built = { baked: active, surfaceOn: true, instance: 1, pageDrawFrame: 0 };
        const bakes = { mark: vi.fn(), clear: vi.fn() };
        const app = { hasResource: () => true, getResource: () => bakes } as unknown as App;
        const requests: SurfaceRequest[] = [{ key: 'ground', source: 'stable', viewDistance: 0, x0: 0, z0: 0, size: 32, pageX: 0, pageY: 0 }];
        let ready = false, refuse = false, restoring = false;
        const released: number[] = [];
        const calls: [number, number][] = [];
        const mocks = [
            vi.spyOn(SurfaceCache.prototype, 'texture').mockImplementation(function (this: SurfaceCache) {
                return this.texels === 64 && (refuse || restoring) ? 0 : this.texels;
            }),
            vi.spyOn(SurfaceCache.prototype, 'failed', 'get').mockImplementation(function (this: SurfaceCache) {
                return this.texels === 64 && refuse;
            }),
            vi.spyOn(SurfaceCache.prototype, 'update').mockImplementation(function (this: SurfaceCache, _requests, _material, _shader, budget) {
                calls.push([this.texels, budget]);
                if (this.texels === 128) return new Map([['ground', 0]]);
                return ready ? new Map([['ground', 1]]) : new Map();
            }),
            vi.spyOn(SurfaceCache.prototype, 'release').mockImplementation(function (this: SurfaceCache) { released.push(this.texels); }),
        ];
        const update = (size: number) => plugin['updateSurfaceAtlas'](app, built as never, size, { perRow: 2, rows: 1 }, requests, 1);
        try {
            expect(update(64).get('ground')).toBe(0);
            expect(built.baked).toBe(active);
            expect(calls).toEqual([[64, 2], [128, 0]]);
            expect(released).toEqual([]);

            update(128);
            expect(released).toEqual([64]);
            refuse = true;
            expect(update(64).get('ground')).toBe(0);
            expect(update(64).get('ground')).toBe(0);
            expect(released).toEqual([64, 64]);
            update(128);
            expect(released).toEqual([64, 64]);

            refuse = false;
            restoring = true;
            expect(update(64).get('ground')).toBe(0);
            expect(released).toEqual([64, 64]);
            restoring = false;
            ready = true;
            expect(update(64).get('ground')).toBe(1);
            expect(built.baked.texels).toBe(64);
            expect(released.at(-1)).toBe(128);
        } finally {
            for (const mock of mocks) mock.mockRestore();
        }
    });

    it('keeps the atlas slots of the displayed cut until its replacement is placed', () => {
        const table = new PageTable(PAGE_SIDE * 2);
        const a = table.claim('a', 0, 1)!.slot;
        const b = table.claim('b', 0, 1)!.slot;
        table.claim('c', 0, 1);
        table.claim('d', 0, 1);
        const displayed = new Map([['a', true], ['b', true]]);
        table.publishDrawn(displayed);
        table.tick();

        const replacement = table.upload('a', 2, 3, () => {})!.slot;
        expect([a, b]).not.toContain(replacement);
        table.forget(key => key === 'b');
        expect([a, b]).not.toContain(table.claim('e', 0, 1)!.slot);
        table.tick();
        expect([a, b]).not.toContain(table.claim('f', 0, 1)!.slot);

        table.publishDrawn(displayed);
        const reclaimed = [table.claim('g', 0, 1)!.slot, table.claim('h', 0, 1)!.slot];
        expect(reclaimed).toEqual(expect.arrayContaining([a, b]));
    });

    it('keeps settled surface requests and refreshes their order and page sources as the ground changes', () => {
        const terrain = new TerrainPlugin();
        const left = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 };
        const right = { ...left, ix: 1, x0: 64 };
        const table = new PageTable(PAGE_SIDE * 2);
        table.claim('0:0:0', 0, 10);
        table.claim('0:1:0', 0, 10);
        const built = { table, data: { virtualTextureFrom: 0 } };
        const selection = new Map([['0:1:0', right], ['0:0:0', left]]);
        const requests = (eyeX: number, source = 'surface', drawn = new Map(selection), range0: number | null = 80) =>
            terrain['surfaceRequests'](built as never, drawn, eyeX, 0, source, range0 === null ? null : { range0 });

        const initial = requests(0);
        expect(initial.map(p => p.key)).toEqual(['0:0:0', '0:1:0']);
        expect(requests(0)).toBe(initial);
        expect(requests(0, 'surface', new Map([...selection].map(([key, node]) => [key, { ...node }])))).toBe(initial);
        expect(requests(64).map(p => p.key)).toEqual(['0:1:0', '0:0:0']);
        expect(requests(64, 'surface', new Map([...selection].reverse())).map(p => p.key)).toEqual(['0:0:0', '0:1:0']);

        table.claim('0:0:0', 0, 10);
        expect(requests(0)[0]).toMatchObject({ source: 'surface:80:3', viewDistance: 60 });
        expect(requests(0, 'new layers')[0]?.source).toBe('new layers:80:3');
        expect(requests(0, 'surface', selection, 160)[0]).toMatchObject({ source: 'surface:160:3', viewDistance: 120 });
        expect(requests(0, 'surface', selection, null)[0]).toMatchObject({ source: 'surface:ortho:3', viewDistance: 0 });
        built.data.virtualTextureFrom = 1;
        expect(requests(0)).toEqual([]);
    });

    it('plans shared surface pages for the nearest compatible view and refreshes when it moves', () => {
        const terrain = new TerrainPlugin();
        const table = new PageTable(PAGE_SIDE * 2);
        const drawn = new Map([0, 1, 2].map(ix => {
            const key = `0:${ix}:0`;
            table.claim(key, 0, 10);
            return [key, { level: 0, ix, iz: 0, x0: ix * 64, z0: 0, size: 64 }];
        }));
        const built = { table, data: { virtualTextureFrom: 0 } };
        const range = { range0: 80 };
        const eye = (x: number, perspective: boolean) => ({ eye: [x, 0, 32] as const, viewEye: [x, 0, 32] as const, perspective });
        const requests = (otherX: number, mixed: boolean, perspective = false) => terrain['surfaceRequests'](
            built as never, drawn, 32, 32, 'surface', range, [eye(otherX, perspective)], mixed ? range : undefined,
        );

        const mixed = requests(160, true);
        expect(mixed.map(({ key, perspective, viewDistance }) => [key, perspective, viewDistance])).toEqual([
            ['0:0:0', true, 60], ['0:2:0', false, 0], ['0:1:0', true, 60],
        ]);
        expect(requests(160, true)).toBe(mixed);
        expect(requests(96, true).find(page => page.key === '0:1:0')?.perspective).toBe(false);
        // Legacy materials do not read per-page projection, but still share the
        // priority order with cameras that use the same projection.
        expect(requests(160, false).map(page => page.key)).toEqual(['0:0:0', '0:1:0', '0:2:0']);
        expect(requests(160, false, true).map(page => page.key)).toEqual(['0:0:0', '0:2:0', '0:1:0']);
    });

    it('preserves only pages whose layer tiling stays constant when the LOD range changes', () => {
        const terrain = new TerrainPlugin();
        const table = new PageTable(PAGE_SIDE * 2);
        const drawn = new Map([0, 3, 5].map(level => {
            const key = `${level}:0:0`;
            table.claim(key, 0, 10);
            return [key, { level, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 * 2 ** level }];
        }));
        const built = { table, data: { virtualTextureFrom: 0 }, layerTiles: [2, 3] };
        const requests = (range0: number) => terrain['surfaceRequests'](built as never, drawn, 0, 0, 'surface', { range0 });
        const first = requests(10);
        const second = requests(12);

        expect(second.map(page => page.viewDistance)).toEqual([9, 72, 288]);
        expect(second[0]?.source).toBe(first[0]?.source);
        expect(second[1]?.source).not.toBe(first[1]?.source);
        expect(second[2]?.source).toBe(first[2]?.source);

        table.claim('5:0:0', 0, 10);
        expect(requests(12)[2]?.source).not.toBe(second[2]?.source);
    });

    it.each([
        { backend: 'native', wasm: false },
        { backend: 'WebAssembly', wasm: true },
    ])('updates reused terrain nodes only when placement or surface slots change ($backend)', ({ wasm }) => {
        const terrain = new TerrainPlugin();
        const table = new PageTable(PAGE_SIDE * 2);
        const key = '0:0:0';
        const node = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64.7 };
        const drawn = new Map([[key, node]]);
        const pose = { ...Transform._default, position: { x: 0, y: Math.fround(4.1), z: 0 }, scale: { x: Math.fround(node.size), y: Math.fround(4.9), z: Math.fround(node.size) } };
        const mesh = { ...MeshRenderer._default, enabled: true, material: 1, color: { r: 0, g: 0, b: 0, a: 1 } };
        const components = new Map<unknown, typeof pose | typeof mesh>([[Transform, pose], [MeshRenderer, mesh]]);
        const writes: unknown[] = [];
        let revision = 0, worldRevision = 0, meshReads = 0;
        const registry = { componentTypeId: () => 1 };
        const world = {
            getCppRegistry: () => registry, flushEngineStamps: () => {}, mutationRevision: () => worldRevision,
            valid: () => true,
            get: (_entity: number, component: unknown) => components.get(component),
            tryGet: (_entity: number, component: unknown) => { meshReads++; return components.get(component) ?? null; },
            [readComponentProjection]: (_entity: number, component: unknown, into: Record<string, unknown>) =>
                Object.assign(into, components.get(component)),
            insert: (_entity: number, component: unknown, data: typeof pose | typeof mesh) => {
                writes.push(component);
                components.set(component, data);
                revision++;
            },
        };
        const built = { table, nodes: new Map([[key, 2]]), spare: [] as number[], instance: 1, mesh: 3 };
        let surfaces = new Map<string, number>();
        const wasmModule = wasm ? { registry_componentMutationRevision: () => revision } : undefined;
        const request = vi.fn();
        const app = { world, wasmModule, pipeline: { demand: { request } } } as unknown as App;
        table.claim(key, 4.1, 9);
        const place = (nodes = drawn) => terrain['place'](app, 1 as never, built as never, nodes, surfaces);

        place();
        expect(writes.splice(0)).toEqual([MeshRenderer]);
        place();
        place();
        expect(writes).toEqual([]);
        expect(meshReads).toBe(wasm ? 2 : 3);
        expect(request).toHaveBeenCalledTimes(1);

        table.claim(key, 6, 12);
        surfaces = new Map([[key, 7]]);
        place();
        expect(writes.splice(0)).toEqual([Transform, MeshRenderer]);
        expect(components.get(Transform)).toMatchObject({ rotation: pose.rotation, position: { y: 6 }, scale: { y: 6 } });
        expect(components.get(MeshRenderer)).toMatchObject({ color: { a: 9 } });

        place();
        const reads = meshReads;
        surfaces = new Map(surfaces);
        place();
        expect(meshReads).toBe(reads + (wasm ? 0 : 1));
        surfaces = new Map([[key, 8]]);
        place();
        expect(writes.splice(0)).toEqual([MeshRenderer]);
        expect(components.get(MeshRenderer)).toMatchObject({ color: { a: 10 } });

        const currentPose = components.get(Transform) as typeof pose;
        const currentMesh = components.get(MeshRenderer) as typeof mesh;
        components.set(Transform, { ...currentPose, scale: { ...currentPose.scale, z: 1 } });
        components.set(MeshRenderer, { ...currentMesh, mesh: 0 });
        worldRevision++;
        place();
        expect(writes.splice(0)).toEqual([Transform, MeshRenderer]);
        expect(components.get(Transform)).toMatchObject({ scale: { z: Math.fround(node.size) } });
        expect(components.get(MeshRenderer)).toMatchObject({ mesh: 3 });

        built.mesh = 4;
        place();
        expect(writes.splice(0)).toEqual([MeshRenderer]);
        expect(components.get(MeshRenderer)).toMatchObject({ mesh: 4 });

        place(new Map());
        expect(built.spare).toEqual([2]);
        expect(components.get(MeshRenderer)).toMatchObject({ enabled: false });
        request.mockClear();
        place();
        expect(built.nodes.get(key)).toBe(2);
        expect(components.get(MeshRenderer)).toMatchObject({ enabled: true });
        place();
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('repairs changed nodes across cuts and checks every node after journal loss', () => {
        const terrain = new TerrainPlugin();
        const table = new PageTable(PAGE_SIDE * 2);
        const drawn = new Map<string, TerrainNode>();
        const nodes = new Map<string, number>();
        for (let ix = 0; ix < 3; ix++) {
            const key = '0:' + ix + ':0';
            drawn.set(key, { level: 0, ix, iz: 0, x0: ix * 64, z0: 0, size: 64 });
            nodes.set(key, ix + 2);
            table.claim(key, 0, 40);
        }
        let revision = 0;
        const registry = { componentTypeId: () => 1 };
        const reads: number[] = [];
        const meshes = new Map<number, typeof MeshRenderer._default>();
        const world = {
            getCppRegistry: () => registry, flushEngineStamps() {}, mutationRevision: () => 0,
            onCoreDisconnect: () => () => {}, valid: () => true,
            get: (entity: number) => ({ position: { x: (entity - 2) * 64, y: 0, z: 0 }, scale: { x: 64, y: 40, z: 64 } }),
            tryGet: (entity: number) => { reads.push(entity); return meshes.get(entity); },
            insert: (entity: number, component: unknown, data: typeof MeshRenderer._default) => {
                if (component === MeshRenderer) meshes.set(entity, data);
            },
        };
        const app = { world, wasmModule: { registry_componentMutationRevision: () => revision, registry_readEntityChanges() {} } } as unknown as App;
        const built = { table, nodes, spare: [], instance: 1, mesh: 3 };
        let cut = drawn;
        const surfaces = new Map<string, number>();
        const place = () => terrain['place'](app, 1 as never, built as never, cut, new Map(surfaces));
        const batch = (full: boolean) => ({ entities: new Set([3, 99]), full } as unknown as ComponentMutationBatch);
        const read = vi.spyOn(ComponentMutationReader.prototype, 'read')
            .mockReturnValueOnce(batch(true)).mockReturnValueOnce(batch(false))
            .mockReturnValueOnce(batch(false)).mockReturnValueOnce(null)
            .mockReturnValueOnce(batch(false));
        const commit = vi.spyOn(ComponentMutationReader.prototype, 'commit').mockImplementation(() => {});
        try {
            place();
            revision++;
            place();
            reads.length = 0;
            meshes.delete(3);
            revision++;
            place();
            expect(meshes.get(3)?.enabled).toBe(true);
            expect(reads.splice(0)).toEqual([3]);

            // A fresh cut retains two patches but changes the surface of the third.
            cut = new Map(drawn);
            surfaces.set('0:2:0', 5);
            place();
            expect(reads.splice(0)).toEqual([4]);
            expect(meshes.get(4)?.color.a).toBe(7);

            // A simultaneous external edit must still be repaired on a retained patch.
            cut = new Map(drawn);
            surfaces.set('0:0:0', 2);
            meshes.delete(3);
            revision++;
            place();
            expect(reads.splice(0)).toEqual([2, 3]);
            expect(meshes.get(3)?.enabled).toBe(true);
            expect(meshes.get(2)?.color.a).toBe(4);

            cut = new Map(drawn);
            meshes.delete(4);
            revision++;
            place();
            expect(reads).toEqual([2, 3, 4]);
            expect(meshes.get(4)?.enabled).toBe(true);

            reads.length = 0;
            revision++;
            const lookup = vi.spyOn(world, 'tryGet').mockImplementationOnce(() => { throw new Error('interrupted'); });
            expect(place).toThrow('interrupted');
            lookup.mockRestore();
            place();
            expect(reads).toEqual([2, 3, 4]);
        } finally {
            terrain['placementTracker_'].dispose(app);
            read.mockRestore();
            commit.mockRestore();
        }
    });

    it('keeps stale pages drawable and suppresses resident children under a fallback page', () => {
        const terrain = new TerrainPlugin();
        const left = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 };
        const right = { ...left, ix: 1, x0: 64 };
        const parent = parentOf(left, 64);
        const tree = { leafSize: 64, levels: 2, range0: 64, bounds: null, minHeight: 0, maxHeight: 10 };
        const table = new PageTable(PAGE_SIDE * 4);
        const wanted = new Map<string, TerrainNode>();
        const cut: PageCutCache<TerrainNode> = {};
        const chosen = [left, right];
        const select = () => terrain['visiblePages']({ table, wanted, pageCut: cut } as never, chosen, tree);

        table.claim('0:0:0', 0, 10);
        expect([...select()]).toEqual([['0:0:0', left]]);
        expect([...wanted.keys()]).toEqual(['0:1:0', '1:0:0']);
        expect(cut.hasUncovered).toBe(true);

        table.claim('1:0:0', 0, 10);
        table.markStale(key => key === '1:0:0');
        expect([...select()]).toEqual([['1:0:0', parent]]);
        expect([...wanted.keys()]).toEqual(['0:1:0', '1:0:0']);
        expect(cut.hasUncovered).toBe(false);

        table.claim('0:1:0', 0, 10);
        table.markStale(key => key === '0:0:0');
        expect([...select()]).toEqual([['0:0:0', left], ['0:1:0', right]]);
        expect([...wanted.keys()]).toEqual(['0:0:0']);

        table.claim('0:0:0', 0, 10);
        table.claim('1:0:0', 0, 10);
        const resident = select();
        expect(wanted.size).toBe(0);
        table.tick();
        table.touch('0:0:0');
        expect(select()).toBe(resident);
        table.markStale(key => key === '0:1:0');
        expect([...select()]).toEqual([...resident]);
        expect([...wanted.keys()]).toEqual(['0:1:0']);
        table.claim('0:1:0', 0, 10);
        expect(select()).not.toBe(resident);
        table.forget(key => key === '0:0:0');
        expect([...select()]).toEqual([['1:0:0', parent]]);

        table.clear();
        expect(select().size).toBe(0);
        expect(cut.hasUncovered).toBe(true);
        expect([...wanted.keys()]).toEqual(['0:0:0', '1:0:0', '0:1:0']);
    });

    it('suppresses descendants under a shared coarse fallback and keeps other branches visible', () => {
        const table = new PageTable(PAGE_SIDE * 4);
        const leaves = [0, 1, 2, 3, 4, 5].map(ix => ({ level: 0, ix, iz: 0, x0: ix * 64, z0: 0, size: 64 }));
        const keyOf = (node: TerrainNode) => `${node.level}:${node.ix}:${node.iz}`;
        const parent = (node: TerrainNode) => parentOf(node, 64);
        for (const node of leaves.slice(2)) table.claim(keyOf(node), 0, 10);
        table.claim('2:0:0', 0, 10);
        table.markStale(key => key === '2:0:0');
        const wanted = new Map<string, TerrainNode>();

        const drawn = resolvePageCut(table, wanted, leaves, 4, keyOf, parent);

        expect([...drawn.keys()]).toEqual(['2:0:0', '0:4:0', '0:5:0']);
        expect([...wanted.keys()]).toEqual(['0:0:0', '1:0:0', '2:0:0', '0:1:0']);

        table.clear();
        expect(resolvePageCut(table, wanted, leaves, 4, keyOf, parent).size).toBe(0);
        expect([...wanted.keys()]).toEqual([
            '0:0:0', '1:0:0', '2:0:0', '3:0:0', '0:1:0', '0:2:0',
            '1:1:0', '0:3:0', '0:4:0', '1:2:0', '2:1:0', '0:5:0',
        ]);
    });

    it('joins resident detail to a coarse streaming fallback and restores it when neighbours arrive', () => {
        const terrain = new TerrainPlugin();
        const table = new PageTable(PAGE_SIDE * 4);
        const wanted = new Map<string, TerrainNode>();
        const pageCut: PageCutCache<TerrainNode> = {};
        const tree = { leafSize: 32, levels: 3, range0: 20, bounds: null, minHeight: 0, maxHeight: 50 };
        const node = (level: number, ix: number, iz: number): TerrainNode => {
            const size = tree.leafSize * 2 ** level;
            return { level, ix, iz, size, x0: ix * size, z0: iz * size };
        };
        const left = [node(1, -1, 0), node(1, -1, 1)];
        const right = [node(0, 0, 0), node(0, 0, 1), node(0, 1, 0), node(0, 1, 1)];
        const chosen = [...left, ...right];
        const key = ({ level, ix, iz }: TerrainNode) => `${level}:${ix}:${iz}`;
        let view = { nodes: [left[0]!, ...right], tree };
        const origin = { x: 0, y: 0, z: 0 };
        const built = { table, wanted, pageCut, data: Terrain._default, source: tree, targets: [] };
        const state = built as unknown as Parameters<TerrainPlugin['draw']>[3];
        terrain['eye'] = () => null;
        terrain['makePages'] = () => {};
        terrain['cutOf'] = () => ({ ...view, share: 1, held: 1, input: [] });
        terrain['surfaces'] = () => new Map();
        terrain['place'] = () => {};
        const draw = () => {
            terrain['draw']({} as App, 1 as never, origin, state);
            return pageCut.lastDrawn?.drawn;
        };
        for (const patch of [left[0]!, ...right]) table.claim(key(patch), 0, 10);
        table.claim('2:-1:0', 0, 10);

        const previous = draw();
        const previousMorph = state.drawLod;
        view = { nodes: chosen, tree: { ...tree, range0: 8 } };
        expect(draw()).toBe(previous);
        expect(previousMorph?.tree.range0).toBe(20);
        expect(state.drawLod).toBe(previousMorph);
        expect(pageCut.retainedPrevious).toBe(true);
        expect(wanted.has(key(left[1]!))).toBe(true);
        expect(wanted.has('1:0:0')).toBe(true);
        table.claim('1:0:0', 0, 10);
        expect([...draw()!.keys()]).toEqual(['2:-1:0', '1:0:0']);
        expect(pageCut.retainedPrevious).toBe(false);
        expect(state.drawLod?.tree.range0).toBe(8);
        expect(pageCut.lastDrawn?.drawn.has('0:0:0')).toBe(false);
        expect(pageCut.hasUncovered).toBe(false);

        for (const patch of left) table.claim(key(patch), 0, 10);
        expect([...draw()!.keys()]).toEqual(chosen.map(key));
        expect(wanted.size).toBe(0);
    });

    it.each([2, 3])('keeps resident detail while a missing parent loads with %i atlas slots per row', (side) => {
        const table = new PageTable(PAGE_SIDE * side);
        const keyOf = (node: TerrainNode) => `${node.level}:${node.ix}:${node.iz}`;
        const parent = (node: TerrainNode) => parentOf(node, 32);
        const children = [0, 1, 2, 3].map(i => ({ level: 0, ix: i % 2, iz: i >> 1, x0: (i % 2) * 32, z0: (i >> 1) * 32, size: 32 }));
        const root = parent(children[0]!);
        const wanted = new Map<string, TerrainNode>();
        const cache: PageCutCache<TerrainNode> = {};
        for (const child of children) table.claim(keyOf(child), 0, 10);
        const select = (nodes: TerrainNode[]) => resolvePageCut(table, wanted, nodes, 2, keyOf, parent, cache);

        expect([...select(children).keys()]).toEqual(children.map(keyOf));
        table.tick();
        const retained = select([root]);
        expect([...retained.keys()]).toEqual(children.slice(0, table.capacity - 1).map(keyOf));
        expect([...wanted.keys()]).toEqual([keyOf(root)]);
        for (const key of retained.keys()) table.touch(key);
        expect(table.claim(keyOf(root), 0, 10)).not.toBeNull();
        expect([...select([root]).keys()]).toEqual([keyOf(root)]);
        expect(wanted.size).toBe(0);
    });

    it('keeps the previous root on screen until the new, smaller roots arrive', () => {
        const table = new PageTable(PAGE_SIDE * 3);
        const keyOf = (node: TerrainNode) => `${node.level}:${node.ix}:${node.iz}`;
        const parent = (node: TerrainNode) => parentOf(node, 32);
        const node = (level: number, ix: number): TerrainNode => {
            const size = 32 * 2 ** level;
            return { level, ix, iz: 0, x0: ix * size, z0: 0, size };
        };
        const old = node(3, -1), current = node(1, -4), neighbour = node(1, 0);
        const missing = node(1, -3);
        const wanted = new Map<string, TerrainNode>();
        const cache: PageCutCache<TerrainNode> = {};
        const select = (nodes: TerrainNode[], levels: number) => resolvePageCut(table, wanted, nodes, levels, keyOf, parent, cache);
        for (const resident of [old, current, neighbour]) table.claim(keyOf(resident), 0, 10);
        expect([...select([old], 4).keys()]).toEqual([keyOf(old)]);

        // A resident sibling must not overlap the old root covering the missing one.
        expect([...select([current, missing, neighbour], 2).keys()]).toEqual([keyOf(old), keyOf(neighbour)]);
        expect([...wanted.keys()]).toEqual([keyOf(missing)]);
        table.markStale(key => key === keyOf(old));
        expect([...select([current, missing, neighbour], 2).keys()]).toEqual([keyOf(old), keyOf(neighbour)]);
        expect([...wanted.keys()]).toEqual([keyOf(missing)]);

        table.claim(keyOf(missing), 0, 10);
        expect([...select([current, missing, neighbour], 2).keys()]).toEqual([current, missing, neighbour].map(keyOf));
        expect(wanted.size).toBe(0);
    });

    it('reuses a resident root when the camera returns with a finer cut', () => {
        const table = new PageTable(PAGE_SIDE * 3);
        const keyOf = (node: TerrainNode) => `${node.level}:${node.ix}:${node.iz}`;
        const parent = (node: TerrainNode) => parentOf(node, 32);
        const leaf = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 32 };
        const oldRoot = parent(parent(leaf));
        const distant = { ...oldRoot, ix: 10, x0: 10 * oldRoot.size };
        const otherLeaf = { ...leaf, ix: 1, x0: 32 };
        const cache: PageCutCache<TerrainNode> = {};
        const wanted = new Map<string, TerrainNode>();
        const select = (nodes: TerrainNode[], levels: number) => resolvePageCut(table, wanted, nodes, levels, keyOf, parent, cache);
        for (const node of [oldRoot, distant, otherLeaf]) table.claim(keyOf(node), 0, 10);

        expect([...select([oldRoot], 3).keys()]).toEqual([keyOf(oldRoot)]);
        expect([...select([distant], 3).keys()]).toEqual([keyOf(distant)]);
        expect([...select([leaf, otherLeaf], 1).keys()]).toEqual([keyOf(oldRoot)]);
        expect([...wanted.keys()]).toEqual([keyOf(leaf)]);

        table.claim(keyOf(leaf), 0, 10);
        expect([...select([leaf, otherLeaf], 1).keys()]).toEqual([keyOf(leaf), keyOf(otherLeaf)]);
        expect(wanted.size).toBe(0);
    });

    it('refines the same ground on perspective zoom and reuses the cut at a steady field of view', () => {
        const terrain = new TerrainPlugin();
        const source: TerrainSource = {
            infinite: false, bounds: [-256, -256, 256, 256], minHeight: 0, maxHeight: 100,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const built = { data: { cellSize: 4, detail: 1 }, table: new PageTable(1024), fit: 1 };
        const eye: [number, number, number] = [0, 850, 0];
        const select = (fov?: number) => terrain['cutOf'](built as never, source, eye, undefined, fov);
        const normal = select(60);
        expect(select()).toBe(normal);
        const zoom = select(12);
        expect(zoom.tree.range0 / normal.tree.range0).toBeCloseTo(Math.tan(Math.PI / 6) / Math.tan(Math.PI / 30));
        expect(zoom.nodes.length).toBeGreaterThan(normal.nodes.length);
        expect(select(12)).toBe(zoom);
        expect(select(60).nodes).toEqual(normal.nodes);
        expect(select(NaN).tree.range0).toBe(normal.tree.range0);
        expect(select(0).tree.range0).toBe(normal.tree.range0);
        built.table = new PageTable(256);
        const limited = select(12);
        expect(limited.share).toBeLessThan(1);
        expect(limited.nodes.length).toBeLessThanOrEqual(Math.floor(0.85 * built.table.capacity));
    });

    it('reuses a zoom cut within split cells and matches fresh selection across signed grid edges', () => {
        const terrain = new TerrainPlugin();
        const source: TerrainSource = {
            infinite: true, bounds: null, minHeight: 0, maxHeight: 100,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const state = () => ({ data: { cellSize: 4, detail: 1, drawDistance: 1024 }, table: new PageTable(2048), fit: 1 });
        const built = state();
        const select = (left: number, right: number, target = built) =>
            terrain['cutOf'](target as never, source, [0, 850, 0], undefined, 12, [left, -100, right, 100]);
        const first = select(-150, 120);
        expect(select(-250, 255)).toBe(first);
        for (const [lo, hi] of [[-256, 256], [-256.01, 256], [-256.01, 256.01], [-255, 257], [-255, 255]] as const) {
            const cut = select(lo, hi);
            expect(cut.nodes).toEqual(select(lo, hi, state()).nodes);
            expect(select(lo, hi)).toBe(cut);
            if (lo < -256 || hi > 256) expect(cut.nodes).not.toEqual(first.nodes);
        }
    });

    it('matches uncached cuts through camera turns on a fractional terrain grid', () => {
        const terrain = new TerrainPlugin();
        const source: TerrainSource = {
            infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const state = () => ({ data: { cellSize: 0.3, detail: 1, drawDistance: 180 }, table: new PageTable(2048), fit: 1 });
        const built = state();
        const eye = [-51, 66, 38] as const;
        for (let i = 0; i < 48; i++) {
            const yaw = i * Math.PI / 24;
            const forward = { x: 0.6 * Math.sin(yaw), y: -0.8, z: 0.6 * Math.cos(yaw) };
            const bounds = terrainZoomBounds(eye, forward, 12, 1.5, 300, 0, 10);
            const cut = terrain['cutOf'](built as never, source, eye, undefined, 12, bounds);
            const fresh = terrain['cutOf'](state() as never, source, eye, undefined, 12, bounds);
            expect(cut.nodes).toEqual(fresh.nodes);
        }
    });

    it('reuses the selection during travel only until a split or streaming edge changes', () => {
        const terrain = new TerrainPlugin();
        const source: TerrainSource = {
            infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const state = () => ({ data: { cellSize: 1, detail: 1, drawDistance: 256 }, table: new PageTable(2048), fit: 1 });
        const built = state();
        const select = (x: number, y: number, target = built) =>
            terrain['cutOf'](target as never, source, [x, y, 11]);
        const start = select(9, 91);
        const near = select(9.1, 91);
        expect(near.tree).toBe(start.tree);
        expect(near.input.slice(0, 3)).toEqual([9.1, 91, 11]);
        // The vertical gap reaches the level-one split at exactly 80. Many
        // short moves must not slide the reuse window past the original eye.
        for (let i = 1; i <= 11; i++) {
            const y = 91 - i / 10;
            expect(select(9.1, y).nodes).toEqual(select(9.1, y, state()).nodes);
        }
        expect(select(9.1, 90).nodes).not.toEqual(start.nodes);
        const edge = select(0, 2000);
        const crossed = select(0.001, 2000);
        expect(crossed.nodes).not.toEqual(edge.nodes);
        expect(crossed.nodes).toEqual(select(0.001, 2000, state()).nodes);
    });

    it('rechecks nearby splits without rebuilding the whole zoomed cut on sideways motion', () => {
        const terrain = new TerrainPlugin();
        const source: TerrainSource = {
            infinite: true, bounds: null, minHeight: 0, maxHeight: 100,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const state = (fit: number) => ({ data: { cellSize: 4, detail: 1.25, drawDistance: 4096 }, table: new PageTable(1024), fit });
        const built = state(1);
        const pitch = 25 * Math.PI / 180;
        const forward = { x: 0, y: -Math.sin(pitch), z: -Math.cos(pitch) };
        let lastTree, fits = 0;
        for (let i = 0; i < 120; i++) {
            const angle = i * Math.PI / 60;
            const eye = [10 + 6 * Math.sin(angle), 600, 1250 + 3 * Math.cos(angle)] as const;
            const bounds = terrainZoomBounds(eye, forward, 12, 16 / 9, 3500, 0, 100, { x: 1, y: 0, z: 0 });
            const cut = terrain['cutOf'](built as never, source, eye, undefined, 12, bounds);
            const fresh = terrain['cutOf'](state(built.fit) as never, source, eye, undefined, 12, bounds);
            expect(cut.share).toBe(fresh.share);
            expect(cut.nodes).toEqual(fresh.nodes);
            if (cut.tree !== lastTree) fits++;
            lastTree = cut.tree;
            built.fit = cut.share;
        }
        expect(fits).toBeLessThan(15);
    });

    it('recovers the original zoom detail after a turn settles without refitting during a slow pan', () => {
        const terrain = new TerrainPlugin();
        const source: TerrainSource = {
            infinite: true, bounds: null, minHeight: 0, maxHeight: 100,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const built = { data: { cellSize: 1, detail: 2.5, drawDistance: 4096 }, drawQuality: { detailScale: 0.5 },
            table: new PageTable(1024), fit: 1 };
        const pitch = Math.PI / 15, eye = [10, 50 + 550 * Math.sin(pitch), 1250] as const;
        const turn = (degrees: number) => {
            const yaw = degrees * Math.PI / 180, s = Math.sin(yaw), c = Math.cos(yaw);
            const forward = { x: -s * Math.cos(pitch), y: -Math.sin(pitch), z: -c * Math.cos(pitch) };
            const bounds = terrainZoomBounds(eye, forward, 6, 16 / 9, 3500, 0, 100, { x: c, y: 0, z: -s });
            const cut = terrain['cutOf'](built as never, source, eye, undefined, 6, bounds);
            built.fit = cut.share;
            return cut;
        };
        const original = turn(257);
        turn(256);
        const moving = turn(257);
        expect(moving.share).toBeLessThan(original.share);
        for (let i = 1; i <= 40; i++) expect(turn(257 + i * 0.00001).share).toBe(moving.share);
        expect(turn(257).share).toBe(moving.share);
        for (let i = 0; i < 30; i++) turn(257);
        const still = turn(257);
        expect(still.share).toBe(original.share);
        expect(still.nodes).toEqual(original.nodes);
        for (let i = 0; i < 40; i++) expect(turn(257)).toBe(still);
    });

    it('keeps page-budget hysteresis identical to a fresh fit while moving and zooming', () => {
        const terrain = new TerrainPlugin();
        const source: TerrainSource = {
            infinite: true, bounds: null, minHeight: -10, maxHeight: 60,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const state = (fit: number) => ({ data: { cellSize: 0.3, detail: 2, drawDistance: 290 }, table: new PageTable(768), fit });
        const built = state(1);
        const forward = { x: 0, y: -0.8, z: -0.6 };
        for (let i = 0; i < 72; i++) {
            const eye = [-60 + i * 0.4, 61 + i * 0.15, 33 + Math.sin(i / 4)] as const;
            const fov = i < 36 ? 60 : 23;
            const bounds = fov === 60 ? undefined : terrainZoomBounds(eye, forward, fov, 1.5, 500, -10, 60);
            const cut = terrain['cutOf'](built as never, source, eye, undefined, fov, bounds);
            const fresh = terrain['cutOf'](state(built.fit) as never, source, eye, undefined, fov, bounds);
            expect(cut.share).toBe(fresh.share);
            expect(cut.nodes).toEqual(fresh.nodes);
            built.fit = cut.share;
        }
    });

    it('retains a settled quadtree cut and fits again when the eye or ground range changes', () => {
        const terrain = new TerrainPlugin();
        const source: TerrainSource = {
            infinite: false, bounds: [-3072, -3072, 3072, 3072], minHeight: 0, maxHeight: 528,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
        };
        const built = { data: { cellSize: 1.5, detail: 4, drawDistance: 10000 }, table: new PageTable(4096), fit: 0.4 };
        const select = (eye: [number, number, number]) => {
            const cut = terrain['cutOf'](built as never, source, eye);
            built.fit = cut.share;
            return cut;
        };
        const eye: [number, number, number] = [-300, 119, -640];
        const first = select(eye);
        const second = select(eye);
        expect(second.share).toBeGreaterThan(first.share);
        for (let i = 0; i < 16 && built.fit < 1; i++) select(eye);
        expect(built.fit).toBe(1);
        const settled = select(eye);
        expect(select(eye)).toBe(settled);
        const nudged = select([eye[0] + 0.000001, eye[1], eye[2]]);
        expect(nudged).not.toBe(settled);
        expect(nudged.nodes).toBe(settled.nodes);
        const moved = select([eye[0] + 5, eye[1], eye[2]]);
        expect(moved).not.toBe(settled);
        (source as { maxHeight: number }).maxHeight += 100;
        const edited = select([eye[0] + 5, eye[1], eye[2]]);
        expect(edited).not.toBe(moved);
        expect(edited.tree.maxHeight).toBe(source.maxHeight);
    });

    it.each([
        { outcome: 'success', change: 'repaint' },
        { outcome: 'failure', change: 'repaint' },
        { outcome: 'failure', change: 'replace worker' },
    ])('ignores a stale worker $outcome after $change while keeping the current request', async ({ outcome, change }) => {
        const terrains = new Terrains();
        const pending: { resolve: (page: PageImage) => void; reject: (error: Error) => void }[] = [];
        const pager = () => new Promise<PageImage>((resolve, reject) => pending.push({ resolve, reject }));
        terrains.setPager(pager);
        const bakes = { mark: () => {}, urge: () => {}, hasTime: () => false };
        const app = { hasResource: () => true, getResource: (resource: unknown) => resource === BakesRes ? bakes : terrains } as unknown as App;
        const key = '0:0:0';
        const table = new PageTable(PAGE_SIDE * 2);
        table.claim(key, 1, 1);
        const built = {
            epoch: 1, edits: 0, heights: 1, asked: new Set<string>(), pageRequestsInFlight: 0, table,
            pagerFailed: false,
            wanted: new Map([[key, { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 }]]),
        };
        terrains.built_.set(1 as never, built as never);
        const source: TerrainSource = { infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] };
        const image = makePage(source, 0, 0, 64) as PageImage;
        const plugin = new TerrainPlugin();
        const uploads: number[] = [];
        plugin['uploadPage'] = (_app, _built, _slot, page) => { uploads.push(page.min); };
        const schedule = () => plugin['makePages'](app, built as never, source, [0, 0, 0], { x: 0, y: 0, z: 0 });
        schedule();
        if (change === 'repaint') terrains.repaint();
        else terrains.setPager(() => pager());
        schedule();
        expect(pending).toHaveLength(2);
        expect(table.get(key)?.min).toBe(1);
        if (outcome === 'success') pending[0]!.resolve({ ...image, min: 2 });
        else pending[0]!.reject(new Error('old worker stopped'));
        await Promise.resolve();
        expect([...built.asked]).toEqual([key]);
        expect(built.pagerFailed).toBe(false);
        expect(uploads).toEqual([]);
        pending[1]!.resolve(image);
        await Promise.resolve();
        schedule();
        expect(uploads).toEqual([image.min]);
        expect(table.get(key)).toMatchObject({ min: image.min, stale: false });
        expect(built.pageRequestsInFlight).toBe(0);
    });

    it.each([false, true])('uses the local page budget when obsolete worker requests fill the queue (same edit=%s)', sameEdit => {
        const terrains = new Terrains();
        const bakes = { mark: () => {}, urge: () => {}, hasTime: () => false };
        const app = { hasResource: () => true, getResource: (resource: unknown) => resource === BakesRes ? bakes : terrains } as unknown as App;
        let requests = 0, samples = 0;
        terrains.setPager(() => { requests++; return new Promise<PageImage>(() => {}); });
        const key = '0:0:0', limit = RuntimeConfig.terrainPagesInFlight;
        const oldKeys = sameEdit ? Array.from({ length: limit }, (_, i) => `0:${i + 1}:0`) : [];
        const built = {
            epoch: 1, edits: 1, asked: new Set(oldKeys), pageRequestsInFlight: limit, table: new PageTable(PAGE_SIDE * 2),
            wanted: new Map([[key, { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 }]]),
            pageWork: undefined as { key: string } | undefined,
        };
        const source: TerrainSource = { infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => { samples++; return 5; }, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] };
        new TerrainPlugin()['makePages'](app, built as never, source, [0, 0, 0], { x: 0, y: 0, z: 0 });
        expect(requests).toBe(0);
        expect(built.pageWork?.key).toBe(key);
        expect(samples).toBe(32);
    });

    it('allows region pages for the new view while the abandoned view fills the queue', async () => {
        const plugin = new TerrainPlugin();
        const terrains = new Terrains();
        const bakes = { mark: () => {}, urge: () => {}, hasTime: () => false };
        const app = { hasResource: () => true, getResource: (resource: unknown) => resource === BakesRes ? bakes : terrains } as unknown as App;
        const limit = RuntimeConfig.terrainPagesInFlight;
        const table = new PageTable(PAGE_SIDE * 8);
        const built = { epoch: 1, edits: 0, heights: 1, asked: new Set<string>(), pageRequestsInFlight: 0, table,
            wanted: new Map<string, TerrainNode>() };
        const pending: Array<() => void> = [];
        const calls: number[] = [];
        const source: TerrainSource = {
            infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0],
            region: (x, _z, _step, count) => {
                calls.push(x);
                return new Promise(resolve => pending.push(() => resolve({ heights: new Float32Array(count * count).fill(5) })));
            },
        };
        plugin['uploadPage'] = () => {};
        const look = (from: number) => {
            built.wanted = new Map(Array.from({ length: limit + 2 }, (_, i) => {
                const ix = from + i;
                return [`0:${ix}:0`, { level: 0, ix, iz: 0, x0: ix * 32, z0: 0, size: 32 }];
            }));
            plugin['makePages'](app, built as never, source, [from * 32, 0, 0], { x: 0, y: 0, z: 0 });
        };

        look(0);
        expect(calls).toHaveLength(limit);
        look(1000);
        expect(calls).toHaveLength(limit * 2);
        expect(calls[limit]).toBe(32000 - 0.5);
        look(2000);
        expect(calls).toHaveLength(limit * 2);

        pending[0]!();
        await Promise.resolve();
        await Promise.resolve();
        expect(table.size).toBe(0);
        look(2000);
        expect(calls).toHaveLength(limit * 2 + 1);
        pending.at(-1)!();
        await Promise.resolve();
        await Promise.resolve();
        look(2000);
        expect(table.get('0:2000:0')?.min).toBeCloseTo(5, 3);
    });

    it('skips worker uploads for abandoned cuts and accepts a pending page after the eye returns', async () => {
        const plugin = new TerrainPlugin();
        const terrains = new Terrains();
        const pending: ((page: PageImage) => void)[] = [];
        terrains.setPager(() => new Promise<PageImage>(resolve => pending.push(resolve)));
        const bakes = { mark: () => {}, urge: () => {}, hasTime: () => false };
        const app = { hasResource: () => true, getResource: (resource: unknown) => resource === BakesRes ? bakes : terrains } as unknown as App;
        const table = new PageTable(PAGE_SIDE);
        table.claim('0:-1:0', 1, 1);
        table.tick();
        const left = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 };
        const right = { ...left, ix: 1, x0: 64 };
        const built = { epoch: 1, edits: 0, heights: 1, asked: new Set<string>(), pageRequestsInFlight: 0, table,
            wanted: new Map<string, TerrainNode>() };
        const source: TerrainSource = { infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] };
        const image = makePage(source, 0, 0, 64) as PageImage;
        const uploads: number[] = [];
        plugin['uploadPage'] = (_app, _built, _slot, page) => { uploads.push(page.min); };
        const look = (node: TerrainNode) => {
            built.wanted = new Map([['0:' + node.ix + ':0', node]]);
            plugin['makePages'](app, built as never, source, [node.x0, 0, node.z0], { x: 0, y: 0, z: 0 });
        };

        look(left);
        look(right);
        pending[0]!({ ...image, min: 2 });
        await Promise.resolve();
        expect(uploads).toEqual([]);
        expect(table.get('0:-1:0')?.min).toBe(1);

        look(left);
        expect(pending).toHaveLength(3);
        look(right);
        look(left);
        expect(pending).toHaveLength(3);
        pending[1]!({ ...image, min: 3 });
        pending[2]!(image);
        await Promise.resolve();
        look(left);
        expect(uploads).toEqual([image.min]);
        expect(table.get('0:0:0')?.min).toBe(image.min);
        expect(built.pageRequestsInFlight).toBe(0);
    });

    it.each([false, true])('keeps the visible page and range until GPU height and paint finish (cancel: %s)', cancel => {
        const plugin = new TerrainPlugin();
        const table = new PageTable(PAGE_SIDE * 2);
        const key = '0:0:0';
        const resident = table.claim(key, 0, 1)!;
        const oldSlot = resident.slot;
        table.markStale(k => k === key);
        const node = { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 32 };
        const wanted = new Map([[key, node]]);
        const source = { minHeight: 2, maxHeight: 8, pageSlopeRadius: [0, 0] } as unknown as TerrainSource;
        const row = { tickets: [101, 102], done: [false, false] };
        const baker = { sync: () => true, box: () => [2, 8], bakePages: vi.fn(() => [row]), unstage: vi.fn() };
        const pageRanges = { write: vi.fn(), clear: vi.fn() };
        const built = { table, targets: [], pageRanges, pageBaker: baker, wanted, pageDrawFrame: 1, epoch: 0, edits: 0, pageDrawPace: { asked: 0 } };
        const state = vi.spyOn(Renderer, 'bakeState').mockReturnValueOnce(1).mockReturnValueOnce(0).mockReturnValue(cancel ? -1 : 1);
        try {
            plugin['drawPages'](built as never, baker as never, source, Array.from(wanted.entries(), ([key, node]) => ({ key, node })), { x: 0, z: 0 }, 1, () => true);
            const newSlot = table.heldSlot(key);
            expect(newSlot).toBeDefined();
            expect(newSlot).not.toBe(oldSlot);
            expect(pageRanges.write).not.toHaveBeenCalled();
            plugin['settlePageDraws']({} as App, built as never);
            expect(resident.slot).toBe(oldSlot);
            expect(pageRanges.write).not.toHaveBeenCalled();

            plugin['settlePageDraws']({} as App, built as never);
            expect(table.heldSlot(key)).toBeUndefined();
            expect(pageRanges.clear).not.toHaveBeenCalled();
            if (cancel) {
                expect(resident).toMatchObject({ slot: oldSlot, min: 0, stale: true });
                expect(wanted.has(key)).toBe(true);
                expect(table.claim('other', 0, 1)?.slot).toBe(newSlot);
                expect(pageRanges.write).not.toHaveBeenCalled();
            } else {
                expect(pageRanges.write).toHaveBeenCalledWith(newSlot, [2, 6], expect.any(Function));
                expect(resident).toMatchObject({ slot: newSlot, min: 2, max: 8, stale: false });
                expect(wanted.has(key)).toBe(false);
            }
        } finally {
            state.mockRestore();
        }
    });

    it('uploads a burst of finished worker pages over the frames the budget allows', async () => {
        const plugin = new TerrainPlugin();
        const terrains = new Terrains();
        const pending: ((image: PageImage) => void)[] = [];
        terrains.setPager(() => new Promise(resolve => pending.push(resolve)));
        const bakes = { mark: () => {}, urge: () => {}, hasTime: () => false };
        const app = { hasResource: () => true, getResource: (resource: unknown) => resource === BakesRes ? bakes : terrains } as unknown as App;
        const keys = ['0:0:0', '0:1:0', '0:2:0'];
        const wanted = new Map(keys.map((key, ix) => [key, { level: 0, ix, iz: 0, x0: ix * 64, z0: 0, size: 64 }]));
        const table = new PageTable(PAGE_SIDE * 2);
        const built = { epoch: 1, edits: 0, heights: 1, asked: new Set<string>(), pageRequestsInFlight: 0, table, wanted };
        const source: TerrainSource = { infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] };
        const image = makePage(source, 0, 0, 64) as PageImage;
        const upload = vi.fn();
        plugin['uploadPage'] = upload;
        const make = () => plugin['makePages'](app, built as never, source, [0, 0, 0], { x: 0, y: 0, z: 0 });
        make();
        expect(pending).toHaveLength(3);
        for (const reply of pending) reply(image);
        await Promise.resolve();
        expect(upload).not.toHaveBeenCalled();
        expect(table.size).toBe(0);

        make();
        expect(upload).toHaveBeenCalledTimes(1);
        wanted.delete(keys[1]!);
        make();
        expect(upload).toHaveBeenCalledTimes(2);
        expect(table.get(keys[1]!)).toBeUndefined();
        expect(table.get(keys[2]!)?.min).toBe(image.min);
        expect(built.asked.size).toBe(0);
        expect(pending).toHaveLength(3);
    });

    it.each([false, true])('retries an interrupted worker page upload while drawing its resident replacement (%s)', stale => {
        const plugin = new TerrainPlugin();
        const terrains = new Terrains();
        const bakes = { mark: () => {}, urge: () => {}, hasTime: () => false };
        const app = { hasResource: () => true, getResource: (resource: unknown) => resource === BakesRes ? bakes : terrains } as unknown as App;
        const source: TerrainSource = { infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => 5, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] };
        const table = new PageTable(PAGE_SIDE * 2);
        const key = '0:0:0';
        if (stale) {
            table.claim(key, 0, 1);
            table.markStale(k => k === key);
        }
        const previous = table.get(key)?.slot;
        const image = makePage(source, 0, 0, 64) as PageImage;
        const wanted = new Map([[key, { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 }]]);
        const pageReplies = new Map([[key, image]]);
        const built = { epoch: 1, edits: 0, heights: 1, asked: new Set([key]), pageRequestsInFlight: 0, table, wanted, pageReplies };
        const upload = vi.fn().mockImplementationOnce(() => { throw new Error('paint upload interrupted'); });
        plugin['uploadPage'] = upload;
        const make = () => plugin['makePages'](app, built as never, source, [0, 0, 0], { x: 0, y: 0, z: 0 });

        make();
        expect(table.get(key)?.slot).toBe(previous);
        expect(table.isStale(key)).toBe(stale);
        expect(pageReplies.get(key)).toBe(image);
        make();
        expect(upload.mock.calls[1]?.[2]).toBe(upload.mock.calls[0]?.[2]);
        expect(table.get(key)?.slot).not.toBe(previous);
        expect(table.get(key)?.min).toBe(image.min);
        expect(wanted.size).toBe(0);
        expect(pageReplies.size).toBe(0);
    });

    it('starts the refused page on the main thread and leaves the accepted page to the worker', () => {
        const terrains = new Terrains();
        const waiting = new Promise<PageImage>(() => {});
        const requested: number[] = [];
        terrains.setPager((x) => { requested.push(x); return x === 0 ? waiting : null; });
        const bakes = { mark: () => {}, urge: () => {}, hasTime: () => false };
        const app = { hasResource: () => true, getResource: (resource: unknown) => resource === BakesRes ? bakes : terrains } as unknown as App;
        const built = {
            epoch: 1, edits: 0, asked: new Set<string>(), pageRequestsInFlight: 0, table: new PageTable(PAGE_SIDE * 2),
            wanted: new Map([
                ['0:0:0', { level: 0, ix: 0, iz: 0, x0: 0, z0: 0, size: 64 }],
                ['0:1:0', { level: 0, ix: 1, iz: 0, x0: 64, z0: 0, size: 64 }],
            ]),
            pageWork: undefined as { key: string } | undefined,
        };
        const samples: number[] = [];
        const source: TerrainSource = { infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: (x) => { samples.push(x); return 5; }, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] };
        new TerrainPlugin()['makePages'](app, built as never, source, [0, 0, 0], { x: 0, y: 0, z: 0 });
        expect(requested).toEqual([0, 64]);
        expect([...built.asked]).toEqual(['0:0:0']);
        expect(built.pageWork?.key).toBe('0:1:0');
        expect(samples).toHaveLength(32);
        expect(samples.every(x => x > 60)).toBe(true);
    });

    it('pauses during both height sampling and biome painting, not only between whole pages', () => {
        let heights = 0, paints = 0;
        const source: TerrainSource = { infinite: true, bounds: null, minHeight: 0, maxHeight: 100,
            height: (x, z) => { heights++; return 20 + x * 0.1 + z * 0.05; },
            normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] };
        const job = makePageJob(source, 0, 0, 64, (_x, _z, _h, _up, w) => { paints++; return w; });
        expect(heights).toBe(0);
        let lastHeight = 0, lastPaint = 0, progress = 0, turns = 0;
        for (;;) {
            const next = job.next(); turns++;
            expect(heights - lastHeight).toBeLessThanOrEqual(32);
            expect(paints - lastPaint).toBeLessThanOrEqual(32);
            lastHeight = heights; lastPaint = paints;
            if (next.done) { expect(next.value.min).toBeGreaterThan(19); break; }
            expect(next.value).toBeGreaterThanOrEqual(progress); progress = next.value;
        }
        expect(heights).toBe(PAGE_SIDE ** 2);
        expect(paints).toBe(PAGE_SIDE ** 2);
        expect(turns).toBeGreaterThan(250);
    });

    it('matches the built-in provider region path byte for byte, including repaint and edge normals', () => {
        const provider = noiseProvider(() => ({ seed: 4, frequency: 3, octaves: 5, persistence: 0.5, ridged: 0.3,
            warp: 0.35, erosion: 1, sizeX: 4200, height: 520, rockSlope: 0.34, dirtHeight: 0.74, snowHeight: 0.95 }));
        const source = new ProviderSource(provider, 'demo', 4, 1, 120, -30, 4, (_h, up) => [up, 1 - up, 0, 0]);
        const repaint = (x: number, z: number, _h: number, _up: number, w: readonly number[]) => [w[0]!, w[1]!, (Math.sin(x + z) + 1) / 2, 0];
        const expected = makePage(source, -32, 64, 128, repaint) as PageImage;
        const job = makePageJob(source, -32, 64, 128, repaint);
        for (;;) {
            const next = job.next();
            if (next.done) { expect(next.value).toEqual(expected); break; }
        }
    });

    it('abandoning an obsolete page performs no further source queries', () => {
        let calls = 0;
        const source: TerrainSource = { infinite: true, bounds: null, minHeight: 0, maxHeight: 10,
            height: () => { calls++; return 5; }, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] };
        const job = makePageJob(source, 0, 0, 64);
        job.next(); const before = calls;
        job.return(undefined as never);
        expect(job.next().done).toBe(true);
        expect(calls).toBe(before);
    });
});

describe('a full page table', () => {
    // The ground chooses what it draws, then makes pages, then places its nodes. A page chosen and not yet marked is the least
    // recently drawn there is, so the page made next took its slot and the node placed after had no page (a throw every frame).
    it('gives up the least recently drawn page, and never one marked as drawn this frame', () => {
        const table = new PageTable(PAGE_SIDE * 2);
        for (const key of ['a', 'b', 'c', 'd']) expect(table.claim(key, 0, 1)).not.toBeNull();
        table.tick();
        for (const key of ['a', 'b', 'c']) table.touch(key);
        expect(table.claim('e', 0, 1)).not.toBeNull();
        expect(['a', 'b', 'c', 'd'].map((key) => table.get(key) !== undefined)).toEqual([true, true, true, false]);
        // With every page drawn this frame there is no slot to give, and the page waits a frame.
        table.touch('e');
        expect(table.claim('f', 0, 1)).toBeNull();
    });
});
