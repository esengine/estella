// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The renderer as the cache sees it: targets, bakes by ticket, and a device generation. A bake is drawn when `draw` says so.
const engine = vi.hoisted(() => ({
    generation: 1,
    status: 0,
    tickets: new Map<number, number>(),
    next: 1,
    targetAttempts: 0,
    allowTarget: true,
    allowTexture: true,
    bakes: [] as { material: number; target: number; x: number; y: number; w: number; h: number; a: readonly number[]; b: readonly number[]; ticket: number }[],
    released: [] as number[],
    nextMaterial: 100,
    releasedMaterials: [] as number[],
    draw(state = 1): void { for (const k of this.tickets.keys()) if (this.tickets.get(k) === 0) this.tickets.set(k, state); },
}));
vi.mock('../src/render/renderer', () => ({
    deviceGeneration: () => engine.generation,
    getDeviceStatus: () => engine.status,
    DeviceStatus: { Live: 0, Recovering: 2 },
    Renderer: {
        createRenderTarget: () => { engine.targetAttempts++; return engine.allowTarget ? 7 : 0; },
        getTargetTexture: () => 70,
        releaseRenderTarget: (h: number) => {
            engine.released.push(h);
            for (const bake of engine.bakes) {
                if (bake.target === h && engine.tickets.get(bake.ticket) === 0) engine.tickets.delete(bake.ticket);
            }
        },
        bakeMaterial: (material: number, _s: number, target: number, x: number, y: number, w: number, h: number, a: readonly number[], b: readonly number[]) => {
            const ticket = engine.next++;
            engine.tickets.set(ticket, 0);
            engine.bakes.push({ material, target, x, y, w, h, a, b, ticket });
            return ticket;
        },
        bakeState: (t: number) => {
            const s = engine.tickets.get(t) ?? -1;
            if (s !== 0) engine.tickets.delete(t);
            return s;
        },
    },
}));
vi.mock('../src/render/material', () => ({
    Material: {
        createInstance: () => engine.nextMaterial++,
        release: (material: number) => { engine.releasedMaterials.push(material); },
    },
}));
vi.mock('../src/wasm/resourceManager', () => ({
    getResourceManager: () => ({ wrapDeviceTexture: () => engine.allowTexture ? 700 : 0, releaseTexture: () => {} }),
}));

import { SurfaceCache, surfaceAtlasLayout, SURFACE_FADE_ENCODING, SURFACE_FADE_STEPS, SURFACE_PERSPECTIVE_SLOT, type SurfaceRequest } from '../src/terrain/surfaceCache';
import { selectNodes, type QuadtreeParams } from '../src/terrain/quadtree';
import { setDeviceGenerationReader } from '../src/render/deviceSource';
import { setDeviceGenerationReader } from '../src/render/deviceSource';

const node = (key: string, source = 's'): SurfaceRequest => ({ key, source, x0: 0, z0: 0, size: 32, viewDistance: 120, pageX: 4, pageY: 5 });

// The device source reads the generation the mocked renderer reports.
setDeviceGenerationReader(() => engine.generation);

describe('terrain surface atlas layout', () => {
    const terrain: QuadtreeParams = { leafSize: 32, levels: 3, range0: 80, bounds: [-17, -11, 58, 29], minHeight: 0, maxHeight: 8 };

    it('fits an offset bounded terrain without depending on where its eye moves', () => {
        const layout = surfaceAtlasLayout(256, terrain, 0, 4096)!;
        expect(layout.perRow * layout.rows).toBe(6);
        for (const x of [-200, -17, 0, 58, 200]) for (const z of [-200, -11, 0, 29, 200]) {
            expect(selectNodes(terrain, x, 4, z).length).toBeLessThanOrEqual(layout.perRow * layout.rows);
        }
        const distant = surfaceAtlasLayout(256, terrain, 1, 4096)!;
        expect(distant.perRow * distant.rows).toBe(4);
        expect(surfaceAtlasLayout(256, terrain, 3, 4096)).toBeNull();
    });

    it('caps the atlas to the device limit while keeping the full layout on larger devices', () => {
        const infinite = { ...terrain, bounds: null };
        expect(surfaceAtlasLayout(256, infinite, 0, 4096)).toEqual({ perRow: 7, rows: 9 });
        expect(surfaceAtlasLayout(256, infinite, 0, 2048)).toEqual({ perRow: 3, rows: 7 });
        expect(surfaceAtlasLayout(256, infinite, 0, 500)).toBeNull();
    });
});

describe('a terrain\'s baked surface pages', () => {
    beforeEach(() => {
        engine.generation = 1;
        engine.status = 0;
        engine.tickets.clear();
        engine.next = 1;
        engine.targetAttempts = 0;
        engine.allowTarget = true;
        engine.allowTexture = true;
        engine.bakes.length = 0;
        engine.released.length = 0;
        engine.nextMaterial = 100;
        engine.releasedMaterials.length = 0;
    });

    it('bakes a page as two squares side by side, and reads it only once both are drawn', () => {
        const cache = new SurfaceCache(16, 2, 2);
        expect(cache.texture()).toBe(700);
        expect(cache.update([node('a')], 1, 2, 4).size).toBe(0);
        // Two squares of 16 texels and a border each, the second beside the first, halves 0 and 1.
        expect(engine.bakes.map((b) => [b.x, b.y, b.w, b.h, b.a[3]])).toEqual([[0, 0, 18, 18, 0], [18, 0, 18, 18, 1]]);
        expect(engine.bakes.map(bake => bake.b)).toEqual([[4, 5, 120, 16], [4, 5, 120, 16]]);
        expect(cache.update([node('a')], 1, 2, 4).size).toBe(0);
        engine.draw();
        expect(cache.update([node('a')], 1, 2, 4)).toEqual(new Map([['a', 0]]));
        // Ready, it is not drawn again.
        cache.update([node('a')], 1, 2, 4);
        expect(engine.bakes).toHaveLength(2);
    });

    it('fades a newly drawn page in without changing its slot or rebaking it', () => {
        const cache = new SurfaceCache(16, 1, 1);
        const requests = [node('a')];
        const update = (delta: number) => cache.update(requests, 1, 2, 1, undefined, delta).get('a');

        expect(update(0.01)).toBeUndefined();
        expect(cache.fading).toBe(false);
        engine.draw();
        expect(update(0.01)).toBe(SURFACE_FADE_STEPS / SURFACE_FADE_ENCODING);
        expect(cache.fading).toBe(true);
        expect(update(0.075)).toBe(4 / SURFACE_FADE_ENCODING);
        expect(update(0.08)).toBe(0);
        expect(cache.fading).toBe(false);
        expect(engine.bakes).toHaveLength(2);
    });

    it('publishes projection and fade with the slot without drawing an unchanged page again', () => {
        const cache = new SurfaceCache(16, 2, 1);
        const west = node('west'), east = { ...node('east'), viewDistance: 0 };
        cache.update([west, east], 1, 2, 2, undefined, 0.01);
        engine.draw();
        const fade = SURFACE_FADE_STEPS / SURFACE_FADE_ENCODING;
        const mixed = [{ ...west, perspective: true }, { ...east, perspective: false }];
        expect(cache.update(mixed, 1, 2, 2, undefined, 0.01)).toEqual(new Map([
            ['west', SURFACE_PERSPECTIVE_SLOT + fade], ['east', 1 + fade],
        ]));
        expect(cache.update([west, east], 1, 2, 2)).toEqual(new Map([['west', 0], ['east', 1]]));
        expect(engine.bakes).toHaveLength(4);
    });

    it('keeps a page presented without a fade fully visible on later updates', () => {
        const cache = new SurfaceCache(16, 1, 1);
        const requests = [node('a')];
        cache.update(requests, 1, 2, 1);
        engine.draw();
        expect(cache.update(requests, 1, 2, 1).get('a')).toBe(0);
        expect(cache.update(requests, 1, 2, 1, undefined, 0.016).get('a')).toBe(0);
        expect(cache.fading).toBe(false);
    });

    it('settles an in-progress fade if a hidden warm-up draws that page', () => {
        const cache = new SurfaceCache(16, 1, 1);
        const requests = [node('a')];
        cache.update(requests, 1, 2, 1, undefined, 0.016);
        engine.draw();
        expect(cache.update(requests, 1, 2, 1, undefined, 0.016).get('a')).toBeGreaterThan(0);
        expect(cache.fading).toBe(true);

        expect(cache.update(requests, 1, 2, 1).get('a')).toBe(0);
        expect(cache.update(requests, 1, 2, 1, undefined, 0.016).get('a')).toBe(0);
        expect(cache.fading).toBe(false);
    });

    it('draws no more pages a frame than its budget, nearest (first) first', () => {
        const cache = new SurfaceCache(16, 2, 2);
        cache.update([node('a'), node('b'), node('c')], 1, 2, 2);
        expect(engine.bakes).toHaveLength(4);
        engine.draw();
        expect([...cache.update([node('a'), node('b'), node('c')], 1, 2, 2).keys()]).toEqual(['a', 'b']);
    });

    it('holds each queued bake in its own coordinate basis across a rebase', () => {
        const cache = new SurfaceCache(16, 2, 1);
        const a = { ...node('a'), x0: 4_194_304.125, z0: -4_194_304 };
        const b = { ...node('b'), viewDistance: 240, x0: 4_194_560.125, z0: -4_194_304 };
        const bindFirst = vi.fn();
        const bindSecond = vi.fn();
        const first = { x: 4_194_304, z: -4_194_304, bind: bindFirst };
        const second = { ...first, x: 4_194_560, bind: bindSecond };
        cache.update([a], 1, 2, 1, first);
        cache.update([a, b], 1, 2, 1, second);
        expect(bindFirst).toHaveBeenCalledWith(100);
        expect(bindSecond).toHaveBeenCalledWith(101);
        expect(engine.bakes.map(bake => [bake.material, bake.a[0], bake.a[1]])).toEqual([
            [100, 0.125, 0], [100, 0.125, 0], [101, 0.125, 0], [101, 0.125, 0],
        ]);
        expect(engine.bakes.map(bake => bake.b[2])).toEqual([120, 120, 240, 240]);
        expect(engine.releasedMaterials).toEqual([]);
        engine.draw();
        expect(cache.update([a, b], 1, 2, 2, second)).toEqual(new Map([['a', 0], ['b', 1]]));
        expect(engine.bakes).toHaveLength(4);
        expect(engine.releasedMaterials).toEqual([100]);
        cache.release();
        expect(engine.releasedMaterials).toEqual([100, 101]);
    });

    it('consumes completed bake results when an atlas is discarded between frames', () => {
        const cache = new SurfaceCache(16, 1, 1);
        cache.update([node('a')], 1, 2, 1);
        engine.draw();
        expect(engine.tickets.size).toBe(2);
        cache.release();
        expect(engine.tickets.size).toBe(0);
    });

    it('keeps a slot reserved while its shader compiles, even after the camera leaves the page', () => {
        const cache = new SurfaceCache(16, 1, 1);
        cache.update([node('leaving')], 1, 2, 1);
        for (let frame = 0; frame < 250; frame++) {
            expect(cache.update([node('arriving')], 1, 2, 1).size).toBe(0);
        }
        expect(engine.bakes).toHaveLength(2);
        engine.draw();
        expect(cache.update([node('arriving')], 1, 2, 1).size).toBe(0);
        expect(engine.bakes).toHaveLength(4);
        engine.draw();
        expect(cache.update([node('arriving')], 1, 2, 1)).toEqual(new Map([['arriving', 0]]));
    });

    it('draws a page again when what it was made from changes, and reads the old one meanwhile not at all', () => {
        const cache = new SurfaceCache(16, 2, 2);
        cache.update([node('a', 'one')], 1, 2, 4);
        engine.draw();
        expect(cache.update([node('a', 'one')], 1, 2, 4).size).toBe(1);
        expect(cache.update([node('a', 'two')], 1, 2, 4).size).toBe(0);
        expect(engine.bakes).toHaveLength(4);
        engine.draw();
        expect(cache.update([node('a', 'two')], 1, 2, 4).size).toBe(1);
        cache.invalidate();
        expect(cache.update([node('a', 'two')], 1, 2, 4).size).toBe(0);
    });

    it('gives the least recently drawn page\'s slot to a new node when the atlas is full, never one drawn this frame', () => {
        const cache = new SurfaceCache(16, 1, 2);
        cache.update([node('a'), node('b')], 1, 2, 4);
        engine.draw();
        cache.update([node('a'), node('b')], 1, 2, 4);
        cache.update([node('b')], 1, 2, 4);
        // a was last drawn a frame before b: c takes its slot, and b keeps its own.
        const got = cache.update([node('b'), node('c')], 1, 2, 4);
        expect(got.get('b')).toBe(1);
        expect(engine.bakes.at(-1)!.y).toBe(0);
        // Every slot in use this frame: a fourth node waits.
        engine.draw();
        expect(cache.update([node('b'), node('c'), node('d')], 1, 2, 4).has('d')).toBe(false);
    });

    it('keeps a requested page when an earlier new request needs a slot', () => {
        const cache = new SurfaceCache(16, 1, 2);
        cache.update([node('kept'), node('leaving')], 1, 2, 2);
        engine.draw();
        expect(cache.update([node('leaving')], 1, 2, 2)).toEqual(new Map([['leaving', 1]]));

        expect(cache.update([node('arriving'), node('kept')], 1, 2, 2)).toEqual(new Map([['kept', 0]]));
        expect(engine.bakes).toHaveLength(6);
        expect(engine.bakes.at(-1)!.y).toBe(18);
    });

    it('keeps the nearest pages when the draw list exceeds capacity', () => {
        const cache = new SurfaceCache(16, 1, 2);
        cache.update([node('kept'), node('far')], 1, 2, 2);
        engine.draw();
        expect(cache.update([node('near'), node('kept'), node('far')], 1, 2, 0))
            .toEqual(new Map([['kept', 0], ['far', 1]]));
        expect(cache.update([node('near'), node('kept'), node('far')], 1, 2, 2))
            .toEqual(new Map([['kept', 0]]));
        engine.draw();
        expect(cache.update([node('near'), node('kept'), node('far')], 1, 2, 2))
            .toEqual(new Map([['near', 1], ['kept', 0]]));
        expect(engine.bakes).toHaveLength(6);
    });

    it.each(['target', 'texture'] as const)('releases a refused atlas %s and retries only on a new device', kind => {
        engine.allowTarget = kind !== 'target';
        engine.allowTexture = kind !== 'texture';
        const cache = new SurfaceCache(16, 1, 1);
        expect(cache.update([node('a')], 1, 2, 1).size).toBe(0);
        expect(cache.failed).toBe(true);
        expect(cache.allocatedTexture).toBe(0);
        expect(engine.released).toEqual(kind === 'texture' ? [7] : []);
        expect(cache.update([node('a')], 1, 2, 1).size).toBe(0);
        expect(engine.targetAttempts).toBe(1);
        engine.allowTarget = engine.allowTexture = true;
        engine.generation++;
        engine.status = 2;
        expect(cache.update([node('a')], 1, 2, 1).size).toBe(0);
        expect(cache.failed).toBe(false);
        expect(engine.targetAttempts).toBe(1);
        engine.status = 0;
        expect(cache.update([node('a')], 1, 2, 1).size).toBe(0);
        expect(cache.failed).toBe(false);
        expect(engine.targetAttempts).toBe(2);
        engine.draw();
        expect(cache.update([node('a')], 1, 2, 1).get('a')).toBe(0);
    });

    it('retires both halves of a page when either bake fails', () => {
        const cache = new SurfaceCache(16, 1, 2);
        const frame = { x: 0, z: 0, bind: vi.fn() };
        cache.update([node('a'), node('b')], 1, 2, 2, frame);
        engine.tickets.set(engine.bakes[0]!.ticket, -1);
        engine.tickets.set(engine.bakes[2]!.ticket, 1);
        expect(cache.update([node('a'), node('b')], 1, 2, 2, frame).size).toBe(0);
        expect(engine.tickets.size).toBe(0);
        expect(cache.allocatedTexture).toBe(0);
        expect(cache.failed).toBe(true);
        expect(engine.releasedMaterials).toEqual([100]);
    });

    it('draws every page again after the device is lost, and gives up on a bake the engine cannot draw', () => {
        const cache = new SurfaceCache(16, 2, 2);
        cache.update([node('a')], 1, 2, 4);
        engine.draw();
        expect(cache.update([node('a')], 1, 2, 4).size).toBe(1);
        engine.generation = 2;
        expect(cache.update([node('a')], 1, 2, 4).size).toBe(0);
        engine.draw(-1);
        cache.update([node('a')], 1, 2, 4);
        expect(cache.failed).toBe(true);
        expect(cache.update([node('a')], 1, 2, 4).size).toBe(0);
        engine.generation = 3;
        expect(cache.update([node('a')], 1, 2, 4).size).toBe(0);
        expect(cache.failed).toBe(false);
        engine.draw();
        expect(cache.update([node('a')], 1, 2, 4).get('a')).toBe(0);
        cache.release();
        expect(engine.released).toEqual([7, 7, 7]);
    });
});

// The device source reads the generation the mocked renderer reports.
setDeviceGenerationReader(() => engine.generation);
