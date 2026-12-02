// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A walker on a SurfaceMaterial floor: the floor's physical material says what each step leaves (its trace) and plays its footstep
 *        sound; a floor that says nothing leaves the decision to StepSurface and the walker, as it always did.
 */
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetRealm } from '../src/asset/Assets';
import { SoundEvents } from '../src/audio/SoundEventPlayback';
import { Prefabs } from '../src/prefab/prefabServer';
import { RuntimeOnly, Sprite, Transform } from '../src/ecs/component';
import { Footsteps, installFootsteps } from '../src/render/footsteps';
import { SurfaceMaterial, preloadSurfaces } from '../src/surface';
import type { Entity } from '../src/types';
import { createMockModule } from './mocks/wasm';
import { setEditorMode, setPlayMode } from '../src/ecs/env';

const PRINT = 5, RIPPLE = 6;

const files: Record<string, unknown> = {
    'mud.esphysmat': { friction: 0.8, restitution: 0, surface: 'mud', footstep: 'squelch.esaudioevent', trace: 'print' },
    'pond.esphysmat': { friction: 0.1, restitution: 0, surface: 'water', footstep: 'splash.esaudioevent', trace: 'ripple' },
    'stone.esphysmat': { friction: 0.7, restitution: 0.1, surface: 'stone', footstep: 'tap.esaudioevent', trace: 'none' },
    'plain.esphysmat': { friction: 0.5, restitution: 0.1, surface: 'plain' },
    'dust.esphysmat': { friction: 0.6, restitution: 0, surface: 'dust', footstepEffect: 'assets/puff.esprefab', trace: 'none' },
};

async function world() {
    setEditorMode(false);
    setPlayMode(false);
    const app = App.new();
    const core = createMockModule();
    app.connectCpp(core.getRegistry(), core);
    const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
        resolveUrl: path => path,
        fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
        fetchText: async path => {
            if (!(path in files)) throw new Error('missing');
            return JSON.stringify(files[path]);
        },
    } });
    app.insertResource(Assets, assets);
    const played: string[] = [];
    app.insertResource(SoundEvents, {
        load: vi.fn(async (ref: string) => ({ ref, disposed: false, trigger: () => { played.push(ref); }, getVariantShares: () => [], dispose: () => {} })),
    } as never);
    const puffs: string[] = [];
    app.insertResource(Prefabs, { prepare: async (ref: string) => ({
        release: () => {},
        spawn: () => { puffs.push(ref); const root = app.world.spawn(); app.world.insert(root, Transform, {}); return { root, entities: new Map() }; },
    }) } as never);
    const stop = installFootsteps(app);

    const place = (x: number, y: number) => ({ position: { x, y, z: 0 }, worldPosition: { x, y, z: 0 } });
    const floor = (material: string, x: number, size = 100) => {
        const e = app.world.spawn();
        app.world.insert(e, Transform, { ...place(x, 0), worldScale: { x: 1, y: 1, z: 1 } });
        app.world.insert(e, Sprite, { size: { x: size, y: size }, pivot: { x: 0.5, y: 0.5 }, layer: 0 });
        app.world.insert(e, SurfaceMaterial, { material, enabled: true, round: false, margin: 0 });
        return e;
    };
    const walker = (over: Record<string, unknown> = {}) => {
        const e = app.world.spawn();
        app.world.insert(e, Transform, place(0, 0));
        app.world.insert(e, Footsteps, { stride: 20, width: 0, printTexture: PRINT, rippleTexture: RIPPLE, ...over });
        return e;
    };
    /** Walk the walker `distance` along +x in unit steps, a frame each. */
    const walk = async (e: Entity, from: number, distance: number) => {
        for (let x = from; x <= from + distance; x += 5) {
            app.world.set(e, Transform, { ...(app.world.get(e, Transform) as object), ...place(x, 0) } as never);
            await app.tick(1 / 60);
        }
        await new Promise(resolve => setTimeout(resolve, 0));
    };
    const steps = (texture: number) => app.world.getEntitiesWithComponents([RuntimeOnly, Sprite])
        .filter(e => (app.world.get(e as Entity, Sprite) as { texture: number }).texture === texture).length;
    const done = () => { stop(); app.quit(); assets.releaseAll(); };
    return { app, floor, walker, walk, steps, played, puffs, done };
}

describe('Footsteps on a SurfaceMaterial floor', () => {
    it('leaves prints on a floor whose material says print, and plays its footstep', async () => {
        const w = await world();
        w.floor('mud.esphysmat', 0, 400);
        await preloadSurfaces(w.app);
        const e = w.walker();
        await w.walk(e, 0, 100);
        expect(w.steps(PRINT)).toBeGreaterThanOrEqual(4);
        expect(w.steps(RIPPLE)).toBe(0);
        expect(w.played.length).toBeGreaterThanOrEqual(4);
        expect(new Set(w.played)).toEqual(new Set(['squelch.esaudioevent']));
        w.done();
    });

    it('leaves rings where the material says ripple', async () => {
        const w = await world();
        w.floor('pond.esphysmat', 0, 400);
        await preloadSurfaces(w.app);
        await w.walk(w.walker(), 0, 100);
        expect(w.steps(RIPPLE)).toBeGreaterThanOrEqual(4);
        expect(w.steps(PRINT)).toBe(0);
        w.done();
    });

    it('leaves nothing where the material says none, even on bare ground, but still makes its sound', async () => {
        const w = await world();
        w.floor('stone.esphysmat', 0, 400);
        await preloadSurfaces(w.app);
        await w.walk(w.walker({ onBareGround: true }), 0, 100);
        expect(w.steps(PRINT) + w.steps(RIPPLE)).toBe(0);
        expect(w.played.length).toBeGreaterThanOrEqual(4);
        w.done();
    });

    it('leaves the sound out when the walker says so', async () => {
        const w = await world();
        w.floor('mud.esphysmat', 0, 400);
        await preloadSurfaces(w.app);
        await w.walk(w.walker({ sound: false }), 0, 100);
        expect(w.steps(PRINT)).toBeGreaterThanOrEqual(4);
        expect(w.played).toEqual([]);
        w.done();
    });

    it('spawns the footstep effect of the floor at each foot, unless the walker says not to', async () => {
        const w = await world();
        w.floor('dust.esphysmat', 0, 400);
        await preloadSurfaces(w.app);
        await w.walk(w.walker(), 0, 100);
        expect(w.puffs.length).toBeGreaterThanOrEqual(4);
        expect(new Set(w.puffs)).toEqual(new Set(['assets/puff.esprefab']));
        w.done();
        const quiet = await world();
        quiet.floor('dust.esphysmat', 0, 400);
        await preloadSurfaces(quiet.app);
        await quiet.walk(quiet.walker({ effect: false }), 0, 100);
        expect(quiet.puffs).toEqual([]);
        quiet.done();
    });

    it('leaves the walker to decide when the material says nothing about a trace', async () => {
        const w = await world();
        w.floor('plain.esphysmat', 0, 400);
        await preloadSurfaces(w.app);
        await w.walk(w.walker({ onBareGround: true }), 0, 100);
        expect(w.steps(PRINT)).toBeGreaterThanOrEqual(4);   // onBareGround: a print where no StepSurface is
        w.done();
    });

    it('does nothing off any floor, or before the floor\'s material has loaded', async () => {
        const w = await world();
        w.floor('mud.esphysmat', 1000, 100);
        const e = w.walker();
        await w.walk(e, 0, 100);
        expect(w.steps(PRINT) + w.steps(RIPPLE)).toBe(0);
        expect(w.played).toEqual([]);
        w.done();
    });
});
