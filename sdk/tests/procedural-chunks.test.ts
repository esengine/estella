// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Procedural chunks have one owner: made round the sources within the frame's budget, let go past them, and never published
 *        for inputs that are gone.
 */
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/app';
import { Camera, Transform } from '../src/ecs/component';
import { setRenderOriginStep } from '../src/render/renderOrigin';
import { WorldStreamingSource } from '../src/residency/components';
import { chunksOf, ChunkWork, ProceduralChunks, type ChunkLayer, type ChunkSource } from '../src/residency/chunks';
import { Bakes, bakesOf } from '../src/runtime/bakes';
import { reservePromise } from '../src/util/reservePromise';
import { createMockModule } from './mocks/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

/** A layer that records what it was asked, and what is in the world because of it. */
function recording(over: Partial<ChunkLayer<string>> = {}) {
    const live = new Map<string, string>();
    const log = { made: [] as string[], published: [] as string[], released: [] as string[] };
    const layer: ChunkLayer<string> = {
        label: 'test', originX: 0, originZ: 0, sizeX: 10, sizeZ: 10, extent: null,
        loadRadius: 25, unloadRadius: 40, generation: 1,
        make: (cx, cz) => { log.made.push(`${cx},${cz}`); return `${cx},${cz}@${String(layer.generation)}`; },
        publish: (cx, cz, v) => {
            const key = `${cx},${cz}`;
            // Never two versions of one chunk in the world.
            expect(live.has(key)).toBe(false);
            live.set(key, v);
            log.published.push(v);
        },
        release: (cx, cz, v) => {
            expect(live.get(`${cx},${cz}`)).toBe(v);
            live.delete(`${cx},${cz}`);
            log.released.push(v);
        },
        ...over,
    };
    return { layer, live, log };
}

const always = () => true;

describe('procedural chunks', () => {
    it('releases published chunks and abandons pending answers when the app quits', async () => {
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        const chunks = chunksOf(app);
        const bakes = bakesOf(app);
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        const detached: string[] = [];
        const live = recording({ loadRadius: 0, unloadRadius: 0, detached: () => { detached.push('live'); } });
        const pending = reservePromise<string>();
        const discarded: string[] = [];
        let signal: AbortSignal | undefined;
        const waiting = recording({
            label: 'Waiting for terrain', async: true, loadRadius: 0, unloadRadius: 0,
            make: (_cx, _cz, abort) => { signal = abort; return pending.promise; },
            discard: value => { discarded.push(value); },
            detached: () => { detached.push('pending'); },
        });
        chunks.set('live', live.layer);
        chunks.set('pending', waiting.layer);
        await app.tick(1 / 60);
        expect(live.log.published).toEqual(['0,0@1']);
        expect(bakes.active.map(job => job.label)).toContain('Waiting for terrain');

        app.quit({ keepRenderer: true });
        expect(detached).toEqual(['live', 'pending']);
        expect(live.log.released).toEqual(['0,0@1']);
        expect(signal?.aborted).toBe(true);
        expect(bakes.active).toEqual([]);
        expect(() => chunks.set('late-layer', live.layer)).toThrow(/disposed/);

        pending.resolve('late');
        await pending.promise;
        expect(waiting.log.published).toEqual([]);
        expect(discarded).toEqual(['late']);

        const nextModule = createMockModule();
        app.connectCpp(nextModule.getRegistry(), nextModule);
        const next = chunksOf(app);
        expect(next).not.toBe(chunks);
        expect(bakesOf(app)).not.toBe(bakes);
        next.sources_ = () => [{ x: 5, z: 5 }];
        const reopened = recording({ loadRadius: 20, unloadRadius: 20 });
        next.set('reopened', reopened.layer);
        await app.tick(1 / 60);
        expect(reopened.log.published).toContain('0,0@1');
        expect(reopened.log.published.length).toBeGreaterThan(1);
        app.quit({ keepRenderer: true });
        expect(reopened.live.size).toBe(0);
    });

    it('drains the other chunks and layers when one release fails', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        const released: string[] = [];
        const bad = recording({ release: (_cx, _cz, value) => {
            released.push(value);
            if (value === '0,0@1' || value === '1,0@1') throw new Error('release failed');
        } });
        const good = recording();
        chunks.set('bad', bad.layer);
        chunks.set('good', good.layer);
        chunks.step(always);
        expect(() => chunks.clear()).toThrow('Failed to release procedural layer "bad"');
        expect(released).toHaveLength(bad.log.published.length);
        expect(good.live.size).toBe(0);
        expect(chunks.has('good')).toBe(false);
    });

    it.skipIf(!HAS_WASM).each(['streaming source', 'camera'] as const)('loads the chunk under a distant parented %s', async kind => {
        const core = await loadWasmModule(), app = App.new();
        app.connectCpp(new core.Registry(), core, { ownedRegistry: true });
        const far = 2 ** 28;
        try {
            setRenderOriginStep(16);
            const { world } = app;
            const rig = world.spawn(), focus = world.spawn();
            world.insert(rig, Transform, { position: { x: far, y: 0, z: 0 } });
            world.insert(focus, Transform, { position: { x: 10, y: 0, z: 3 } });
            world.setParent(focus, rig);
            if (kind === 'camera') world.insert(focus, Camera, { isActive: true });
            else world.insert(focus, WorldStreamingSource);

            const chunks = chunksOf(app);
            const { layer, live } = recording({ originX: far, sizeX: 8, sizeZ: 8, loadRadius: 0, unloadRadius: 0 });
            chunks.set('ground', layer);
            chunks.step(always);
            expect([...live.keys()]).toEqual(['1,0']);
        } finally {
            setRenderOriginStep(0);
            app.quit();
        }
    });

    it('hold a bounded number of chunks for a source walking for ever, and make none twice on the way back within the band', () => {
        const chunks = new ProceduralChunks();
        let at: ChunkSource = { x: 0, z: 0 };
        chunks.sources_ = () => [at];
        const { layer, live, log } = recording();
        chunks.set('l', layer);
        let most = 0;
        for (let x = 0; x <= 5000; x += 3) {
            at = { x, z: 0 };
            chunks.step(always);
            most = Math.max(most, live.size);
        }
        // Within the unload radius of one source: (2 * 40 / 10 + 2) squared at most.
        expect(most).toBeLessThanOrEqual(100);
        expect(live.size).toBeGreaterThan(0);
        const before = log.made.length;
        // A step back and forth inside the band makes nothing new.
        for (const x of [4990, 4985, 4995, 5000]) { at = { x, z: 0 }; chunks.step(always); }
        expect(log.made.length).toBe(before);
    });

    it('wants no chunk whose centre is inside the inner radius, measured from the source in three dimensions', () => {
        const chunks = new ProceduralChunks();
        let at: ChunkSource = { x: 5, y: 0, z: 5, eye: true };
        chunks.sources_ = () => [at];
        // Cells of 10 standing on the ground at 0; wanted from 30 out to 60 (and a cell ahead of 30, so from 20).
        const { layer, live } = recording({ loadRadius: 60, unloadRadius: 75, innerRadius: 30, centreY: () => 0 });
        chunks.set('far', layer);
        chunks.step(always);
        const centreOf = (key: string) => { const [cx, cz] = key.split(',').map(Number) as [number, number]; return Math.hypot(cx * 10 + 5 - at.x, cz * 10 + 5 - at.z, at.y ?? 0); };
        expect(live.has('0,0')).toBe(false);
        expect(live.has('1,0')).toBe(false);
        expect(live.has('3,0')).toBe(true);
        expect(Math.min(...[...live.keys()].map(centreOf))).toBeGreaterThanOrEqual(20);
        // Risen above the ground, the cells below are far enough and are wanted.
        at = { x: 5, y: 45, z: 5, eye: true };
        chunks.step(always);
        expect(live.has('0,0')).toBe(true);
        // Back down: the cell under the source is let go once past the band (its centre 0 from the source is under 20 - 15).
        at = { x: 5, y: 0, z: 5, eye: true };
        chunks.step(always);
        expect(live.has('0,0')).toBe(false);
        // A cell inside the want edge (its centre 14 away, under 20) made while risen is kept while within the band (over 5).
        expect(live.has('1,1')).toBe(true);
        expect(live.has('1,0')).toBe(true);
    });

    it('rechecks both sides of the inner radius when the ground moves under a stationary eye', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, y: 0, z: 5, eye: true }];
        let height = 0, samples = 0;
        const { layer, live } = recording({
            extent: [0, 0, 1, 1], innerRadius: 30, centreY: () => { samples++; return height; },
        });
        chunks.set('far', layer);
        chunks.step(always);
        expect(live.size).toBe(0);
        height = -40;
        layer.generation = 2;
        chunks.step(always);
        expect(live.get('0,0')).toBe('0,0@2');
        chunks.step(always);
        expect(samples).toBe(2);
        height = 0;
        chunks.invalidate('far', 1, 1, 2, 2);
        chunks.step(always);
        expect(live.size).toBe(0);
        height = 40;
        chunks.invalidate('far', 1, 1, 2, 2);
        chunks.step(always);
        expect(live.has('0,0')).toBe(true);
    });

    it('checks the actual height when the ground becomes ready without changing generation', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, y: 0, z: 5, eye: true }];
        let height: number | null = null;
        const { layer, live } = recording({ extent: [0, 0, 1, 1], innerRadius: 30, centreY: () => height, waiting: true });
        chunks.set('far', layer);
        chunks.step(always);
        expect(live.size).toBe(0);
        height = 40;
        layer.waiting = false;
        chunks.step(always);
        expect(live.has('0,0')).toBe(true);
        // Keep the published cell while its replacement ground has no height yet.
        layer.waiting = true;
        height = null;
        chunks.step(always);
        expect(live.has('0,0')).toBe(true);
        height = 0;
        layer.waiting = false;
        chunks.step(always);
        expect(live.size).toBe(0);
    });

    it('rechecks the inner radius when a camera and a streaming source switch at the same point', () => {
        const chunks = new ProceduralChunks();
        const at: ChunkSource = { x: 5, y: 0, z: 5, eye: true };
        chunks.sources_ = () => [at];
        const { layer, live } = recording({ extent: [0, 0, 1, 1], innerRadius: 30 });
        chunks.set('far', layer);
        chunks.step(always);
        expect(live.size).toBe(0);
        at.eye = false;
        chunks.step(always);
        expect(live.has('0,0')).toBe(true);
        at.eye = true;
        chunks.step(always);
        expect(live.size).toBe(0);
    });

    it('wants every chunk out to the load radius round a source the world is not drawn from', () => {
        const chunks = new ProceduralChunks();
        // A streaming source on a player: the eye may stand anywhere round it, so nothing inside the inner radius is left out.
        chunks.sources_ = () => [{ x: 5, y: 0, z: 5 }];
        const { layer, live } = recording({ loadRadius: 60, unloadRadius: 75, innerRadius: 30, centreY: () => 0 });
        chunks.set('far', layer);
        chunks.step(always);
        expect(live.has('0,0')).toBe(true);
        expect(live.has('1,0')).toBe(true);
    });

    it('holds the same ground cells when an orthographic fallback camera moves along its view ray', () => {
        const chunks = new ProceduralChunks();
        const orthoForward = { x: 0, y: -0.8, z: -0.6 };
        chunks.sources_ = () => [{ x: 5, y: 40, z: 35, orthoForward }];
        const ground = recording({ cameraGround: { x: 0, y: 0, z: 0 }, loadRadius: 0, unloadRadius: 0 });
        const screen = recording({ plane: 'xy', loadRadius: 0, unloadRadius: 0 });
        chunks.set('ground', ground.layer);
        chunks.set('screen', screen.layer);
        chunks.step(always);
        expect([...ground.live.keys()]).toEqual(['0,0']);
        expect([...screen.live.keys()]).toEqual(['0,4']);

        chunks.sources_ = () => [{ x: 5, y: 120, z: 95, orthoForward }];
        chunks.step(always);
        expect(ground.log.made).toEqual(['0,0']);
        expect(ground.log.released).toEqual([]);
        expect([...screen.live.keys()]).toEqual(['0,12']);

        chunks.sources_ = () => [{ x: 5, y: 120, z: 95 }];
        chunks.step(always);
        expect([...ground.live.keys()]).toEqual(['0,9']);
    });

    it('streams ground within the orthographic clip depth and preserves explicit layer sources', () => {
        const chunks = new ProceduralChunks();
        const orthoForward = { x: 0, y: -0.12, z: -Math.sqrt(1 - 0.12 ** 2) };
        chunks.sources_ = () => [{ x: 5, y: 16, z: 0, orthoForward, orthoHalfDepth: 40 }];
        const settings = { cameraGround: { x: 0, y: 0, z: 0 }, loadRadius: 0, unloadRadius: 0 };
        const ground = recording(settings);
        const explicit = recording({ ...settings, sources: () => [{ x: 5, z: 24 }] });
        chunks.set('ground', ground.layer);
        chunks.set('explicit', explicit.layer);
        chunks.step(always);
        expect([...ground.live.keys()]).toEqual(['0,-4']);
        expect([...explicit.live.keys()]).toEqual(['0,2']);
    });

    it('uses the turned grid for streaming, world queries and invalidation', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 105, z: 35 }];
        const { layer, live, log } = recording({
            originX: 100, originZ: 50, gridAxes: [0, -1, 1, 0],
            extent: [0, 0, 4, 1], loadRadius: 0, unloadRadius: 0,
        });
        chunks.set('l', layer);
        chunks.step(always);
        expect([...live.keys()]).toEqual(['1,0']);
        expect(chunks.stateAt('l', 105, 35)).toBe('ready');

        chunks.invalidate('l', 104, 34, 106, 36);
        expect(chunks.stateAt('l', 105, 35)).toBe('stale');
        chunks.step(always);
        expect(log.made).toEqual(['1,0', '1,0']);

        chunks.set('l', { ...layer, gridAxes: undefined });
        chunks.step(always);
        expect(live.size).toBe(0);
    });

    it('make the chunk a source stands in at once, and the rest nearest first while there is time', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        const { layer, log } = recording();
        chunks.set('l', layer);
        chunks.step(() => false);
        expect(log.made).toEqual(['0,0']);
        expect(chunks.warmingUp).toBe(true);
        let budget = 3;
        chunks.step(() => budget-- > 0);
        // Neighbours across an edge before those across a corner.
        expect(log.made.slice(1, 5).every((k) => ['1,0', '-1,0', '0,1', '0,-1'].includes(k))).toBe(true);
        expect(chunks.status('l')!.pending).toBeGreaterThan(0);
        chunks.step(always);
        expect(chunks.warmingUp).toBe(false);
    });

    it('shares distant starts between fields, keeping their distance bands together across empty frames', () => {
        const chunks = new ProceduralChunks(), starts: string[] = [];
        chunks.sources_ = () => [{ x: 0, z: 0 }];
        const field = (id: string, budgetGroup: string, originX: number, side: number) => {
            chunks.set(id, recording({
                budgetGroup, originX, sizeX: side, sizeZ: side, extent: [0, 0, 4, 1], loadRadius: 600, unloadRadius: 600,
                make: cx => { starts.push(id + cx); return id + cx; },
            }).layer);
        };
        field('grass', 'meadow', 20, 10);
        field('far', 'meadow', 20, 10);
        field('pine', 'trees', 200, 100);
        for (let i = 0; i < 5; ++i) {
            let budget = 1;
            chunks.step(() => budget-- > 0);
            chunks.step(() => false);
        }
        expect(starts).toEqual(['grass0', 'pine0', 'far0', 'pine1', 'grass1']);
        chunks.step(always);
        expect(chunks.pending).toBe(0);
    });

    it('leaves ordinary slots and worker submissions alone and serves nearby cells before rotating distant fields', () => {
        const chunks = new ProceduralChunks(), starts: string[] = [];
        chunks.sources_ = () => [{ x: 0, z: 0 }];
        const add = (id: string, originX: number, over: Partial<ChunkLayer<string>>) => {
            chunks.set(id, recording({
                originX, extent: [0, 0, 1, 1], loadRadius: 600, unloadRadius: 600, ...over,
                make: () => { starts.push(id); return id; },
            }).layer);
        };
        add('underfoot', -5, { budgetGroup: 'pines' });
        add('collision', 5, {});
        add('grass', 20, { budgetGroup: 'grass' });
        add('tiles', 25, { plane: 'xy' });
        add('nearby', 80, { sizeX: 100, sizeZ: 100, budgetGroup: 'pines' });
        add('distant', 300, { sizeX: 100, sizeZ: 100, budgetGroup: 'pines' });
        add('worker', 400, { async: true, budgetGroup: 'trees' });
        expect(chunks.step(() => false)).toBe(true);
        expect(starts).toEqual(['underfoot', 'worker']);
        chunks.step(always);
        expect(starts.slice(2)).toEqual(['collision', 'nearby', 'tiles', 'grass', 'distant']);
    });

    it('resumes a budgeted chunk nearest first and publishes it only when its last batch is done', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        const batches: string[] = [];
        const { layer, live } = recording({ loadRadius: 6 });
        layer.make = (cx, cz) => new ChunkWork((function* () {
            const key = `${cx},${cz}`;
            batches.push(key); yield;
            batches.push(key); yield;
            batches.push(key);
            return key;
        })());
        chunks.set('l', layer);
        const frame = () => { let budget = 1; return chunks.step(() => budget-- > 0); };
        expect(frame()).toBe(true);
        expect(frame()).toBe(true);
        expect(live.size).toBe(0);
        expect(batches).toEqual(['0,0', '0,0']);
        frame();
        expect([...live.values()]).toEqual(['0,0']);
        expect(batches).toEqual(['0,0', '0,0', '0,0']);
        chunks.step(always);
        expect(live.size).toBe(5);
    });

    it('stops partway through a replaced chunk and keeps its old publication until the new one finishes', () => {
        const chunks = new ProceduralChunks();
        let x = 5;
        chunks.sources_ = () => [{ x, z: 5 }];
        const { layer, live } = recording({ loadRadius: 0, unloadRadius: 20 });
        const pending: AbortSignal[] = [];
        chunks.set('l', layer);
        chunks.step(always);
        layer.make = (_cx, _cz, signal) => new ChunkWork((function* (generation) {
            pending.push(signal);
            yield;
            return String(generation);
        })(layer.generation));
        const frame = () => { let budget = 1; chunks.step(() => budget-- > 0); };
        layer.generation = 2;
        frame();
        layer.generation = 3;
        frame();
        expect(pending[0]!.aborted).toBe(true);
        expect(live.get('0,0')).toBe('0,0@1');
        frame();
        expect(live.get('0,0')).toBe('3');
        layer.generation = 4;
        frame();
        x = 15;
        frame();
        expect(pending[2]!.aborted).toBe(true);
        expect(live.get('0,0')).toBe('3');
        x = 105;
        chunks.step(always);
        expect(live.has('0,0')).toBe(false);
    });

    it('lets go of an older generation past the load radius where the layer drops stale chunks, and keeps it where it does not', () => {
        for (const dropStale of [true, false]) {
            const chunks = new ProceduralChunks();
            let x = 5;
            chunks.sources_ = () => [{ x, z: 5 }];
            const { layer, live } = recording({ loadRadius: 0, unloadRadius: 20, dropStale });
            chunks.set('l', layer);
            chunks.step(always);
            expect(live.get('0,0')).toBe('0,0@1');
            // Walked out of the load radius but not the unload radius, and the layer's inputs change.
            x = 15;
            chunks.step(always);
            layer.generation = 2;
            chunks.step(always);
            expect(live.has('0,0')).toBe(!dropStale);
            expect(live.get('1,0')).toBe('1,0@2');
        }
    });

    it('disposes a late answer when a budgeted maker has handed its result to an async step', async () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        let reply!: (value: string) => void;
        const discarded: string[] = [];
        const { layer, live } = recording({ discard: (v) => discarded.push(v), loadRadius: 0, unloadRadius: 0 });
        layer.make = () => new ChunkWork((function* () {
            yield;
            return new Promise<string>((resolve) => { reply = resolve; });
        })());
        chunks.set('l', layer);
        chunks.step(always);
        chunks.remove('l');
        reply('gone');
        await Promise.resolve();
        expect([...live.values()]).toEqual([]);
        expect(discarded).toEqual(['gone']);
    });

    it('ask nothing of a layer that says it is waiting, keep its chunks wanted, and make them when it stops waiting', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        const { layer, log } = recording({ waiting: true });
        chunks.set('l', layer);
        for (let i = 0; i < 5; i++) chunks.step(always);
        expect(log.made).toEqual([]);
        expect(chunks.status('l')!.pending).toBeGreaterThan(0);
        chunks.set('l', { ...layer, waiting: false });
        chunks.step(always);
        expect(log.made.length).toBeGreaterThan(0);
        expect(chunks.status('l')!.pending).toBe(0);
    });

    it('keep a chunk\'s old version in the world until its new one replaces it', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        const { layer, live } = recording();
        chunks.set('l', layer);
        chunks.step(always);
        const count = live.size;
        layer.generation = 2;
        chunks.step(() => false);
        // Only the chunk under the source was made again; every other one still stands, old.
        expect(live.size).toBe(count);
        expect(live.get('0,0')).toBe('0,0@2');
        expect(chunks.stateAt('l', 15, 5)).toBe('stale');
        chunks.step(always);
        expect([...live.values()].every((v) => v.endsWith('@2'))).toBe(true);
        expect(chunks.status('l')).toMatchObject({ ready: count, stale: 0, pending: 0 });
    });

    it.each(['replace', 'remove'] as const)('uses the original publication callback to release a chunk on %s', action => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        const first = recording({ generation: 1, loadRadius: 0, unloadRadius: 0 });
        const second = recording({ generation: 2, loadRadius: 0, unloadRadius: 0 });
        const release = first.layer.release;
        first.layer.release = function (cx, cz, value) {
            expect(this).toBe(first.layer);
            release(cx, cz, value);
        };
        chunks.set('l', first.layer);
        chunks.step(always);
        first.layer.release = second.layer.release;
        chunks.set('l', second.layer);

        if (action === 'replace') chunks.step(always);
        else chunks.remove('l');
        expect(first.live.size).toBe(0);
        expect(first.log.released).toEqual(['0,0@1']);
        expect(second.log.released).toEqual([]);

        chunks.remove('l');
        expect(second.live.size).toBe(0);
        expect(second.log.released).toEqual(action === 'replace' ? ['0,0@2'] : []);
    });

    it('throw away an answer for inputs that are gone, and stop what a source has left', async () => {
        const chunks = new ProceduralChunks();
        let at: ChunkSource = { x: 5, z: 5 };
        chunks.sources_ = () => [at];
        const answers: { cx: number; resolve: (v: string) => void; signal: AbortSignal; generation: ChunkLayer<string>['generation'] }[] = [];
        const { layer, live } = recording({ loadRadius: 0, unloadRadius: 0 });
        layer.make = (cx, _cz, signal) => new Promise((resolve) => answers.push({ cx, resolve, signal, generation: layer.generation }));
        chunks.set('l', layer);
        chunks.step(always);
        expect(answers).toHaveLength(1);
        // Teleported to another world: the old world's answer must not land in this one.
        layer.generation = 'planet-b';
        at = { x: 1005, z: 5 };
        chunks.step(always);
        expect(answers[0]!.signal.aborted).toBe(true);
        answers[0]!.resolve('old');
        await Promise.resolve();
        expect(live.size).toBe(0);
        expect(answers).toHaveLength(2);
        answers[1]!.resolve('new');
        await Promise.resolve();
        expect([...live.values()]).toEqual(['new']);
        expect(chunks.stateAt('l', 1005, 5)).toBe('ready');
    });

    it.each(['promise', 'sliced'] as const)('restarts an obsolete %s request without waiting or moving its source', async kind => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        const discarded: string[] = [];
        const { layer, live, log } = recording({
            async: true, loadRadius: 0, unloadRadius: 0, discard: value => { discarded.push(value); },
        });
        chunks.set('l', layer);
        chunks.step(always);
        const old = reservePromise<string>();
        const replacement = reservePromise<string>();
        let oldSignal: AbortSignal | undefined;
        chunks.set('l', { ...layer, generation: 2, make: (_cx, _cz, signal) => {
            oldSignal = signal;
            return kind === 'promise' ? old.promise : new ChunkWork((function* () {
                yield;
                return old.promise;
            })());
        } });
        chunks.step(always);
        expect(oldSignal?.aborted).toBe(false);
        chunks.set('l', { ...layer, generation: 3, make: () => replacement.promise });
        chunks.step(always);
        expect(oldSignal?.aborted).toBe(true);
        expect(live.get('0,0')).toBe('0,0@1');

        replacement.resolve('current');
        await replacement.promise;
        expect(live.get('0,0')).toBe('current');
        old.resolve('discarded');
        await old.promise;
        expect(live.get('0,0')).toBe('current');
        expect(log.released).toEqual(['0,0@1']);
        expect(discarded).toEqual(['discarded']);
        expect(chunks.status('l')).toMatchObject({ ready: 1, pending: 0, failed: 0 });
    });

    it('say why a chunk failed, and try it again once the inputs change', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        let broken = true;
        const { layer } = recording({ loadRadius: 0, unloadRadius: 0 });
        const make = layer.make;
        layer.make = (cx, cz, s) => { if (broken) throw new Error('no ground here'); return make(cx, cz, s); };
        chunks.set('l', layer);
        chunks.step(always);
        chunks.step(always);
        expect(chunks.status('l')).toMatchObject({ failed: 1, reason: 'no ground here' });
        broken = false;
        layer.generation = 2;
        chunks.step(always);
        expect(chunks.stateAt('l', 5, 5)).toBe('ready');
    });

    it('release everything a layer published when the layer goes, and keep within its extent', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 0, z: 0 }];
        const { layer, live } = recording({ extent: [0, 0, 2, 2] });
        chunks.set('l', layer);
        chunks.step(always);
        expect([...live.keys()].sort()).toEqual(['0,0', '0,1', '1,0', '1,1']);
        chunks.remove('l');
        expect(live.size).toBe(0);
    });

    it('follow a layer\'s own sources when it names them, and want nothing where there are none', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 0, z: 0 }];
        let movers: ChunkSource[] = [];
        const { layer, live } = recording({ loadRadius: 0, unloadRadius: 0, sources: () => movers });
        chunks.set('l', layer);
        chunks.step(always);
        expect(live.size).toBe(0);
        movers = [{ x: 55, z: -5 }];
        chunks.step(always);
        expect([...live.keys()]).toEqual(['5,-1']);
    });
});

describe('a layer on the xy plane', () => {
    it('reads the world\'s sources by x and y, where the ground plane reads x and z', () => {
        const at = [{ x: 5, y: 505, z: 10 }];
        const run = (plane: 'xz' | 'xy' | undefined) => {
            const chunks = new ProceduralChunks();
            chunks.sources_ = () => at;
            const { layer, live } = recording({ loadRadius: 12, unloadRadius: 12, plane });
            chunks.set('l', layer);
            chunks.step(always);
            return [...live.keys()].sort();
        };
        // On the ground the source stands at z 10, so the rows it wants are the first few.
        expect(run(undefined).every((k) => Number(k.split(',')[1]) <= 2)).toBe(true);
        // On the screen plane it stands at y 505: row 50.
        const keys = run('xy');
        expect(keys.length).toBeGreaterThan(0);
        expect(keys.every((k) => Number(k.split(',')[1]) >= 49 && Number(k.split(',')[1]) <= 51)).toBe(true);
    });

    it('leaves a layer that names its own sources as they answer', () => {
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, y: 505, z: 10 }];
        const { layer, live } = recording({ loadRadius: 12, unloadRadius: 12, plane: 'xy', sources: () => [{ x: 5, z: 15 }] });
        chunks.set('l', layer);
        chunks.step(always);
        expect([...live.keys()].every((k) => Number(k.split(',')[1]) <= 2)).toBe(true);
    });
});

describe('the frame\'s one budget', () => {
    it('is shared: work stepped elsewhere that ran short gets half of the next frame from the jobs', () => {
        const bakes = new Bakes();
        bakes.budgetMs = 10;
        let t = 0;
        const clock = () => t;
        let steps = 0;
        bakes.run('long', (function* () { for (;;) { t += 1; steps++; yield 0; } })());
        bakes.step(clock);
        expect(steps).toBe(10);
        expect(bakes.hasTime()).toBe(false);
        steps = 0;
        bakes.step(clock);
        expect(steps).toBe(5);
        expect(bakes.hasTime()).toBe(true);
    });
});

describe('a layer whose sources stand still', () => {
    // The walk of every cell in reach was made again each frame: 19 ms a frame for a meadow with the camera standing.
    it('is asked for nothing more, follows a source out of its cell at once, and lets go what it leaves behind', () => {
        const { layer, live, log } = recording();
        const at: ChunkSource = { x: 5, z: 5 };
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [at];
        chunks.set('l', layer);
        chunks.step(always);
        const first = log.made.length;
        expect(first).toBeGreaterThan(20);
        // A step smaller than a sixteenth of a cell, a hundred frames of it: nothing is made and nothing is let go.
        for (let i = 0; i < 100; i++) { at.x = 5 + 0.3 * Math.sin(i); chunks.step(always); }
        expect([log.made.length, log.released.length]).toEqual([first, 0]);
        // Into the next cell: the cells that came into reach are made in that very step.
        at.x = 25;
        chunks.step(always);
        expect(log.made.length).toBeGreaterThan(first);
        expect(live.has('5,0')).toBe(true);
        // And far away: what was round the first place is gone.
        at.x = 500;
        chunks.step(always);
        expect(live.has('0,0')).toBe(false);
        expect(live.has('50,0')).toBe(true);
    });

    it('makes again what is made out of date by hand, and what a new generation asks for, without a source moving', () => {
        const { layer, log } = recording();
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        chunks.set('l', layer);
        chunks.step(always);
        chunks.step(always);
        const first = log.made.length;
        chunks.invalidate('l', 0, 0, 9, 9);
        chunks.step(always);
        expect(log.made.length).toBe(first + 1);
        layer.generation = 2;
        chunks.step(always);
        expect(log.made.length).toBe(first + 1 + first);
    });

    it('is walked again when the layer changes how far it reaches', () => {
        const { layer, live } = recording();
        const chunks = new ProceduralChunks();
        chunks.sources_ = () => [{ x: 5, z: 5 }];
        chunks.set('l', layer);
        chunks.step(always);
        expect(live.has('6,0')).toBe(false);
        layer.loadRadius = 65;
        layer.unloadRadius = 80;
        chunks.step(always);
        expect(live.has('6,0')).toBe(true);
    });
});
