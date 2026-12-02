// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What a touched point is made of: the material file, an entity's own material, a resolver, and the sound it makes.
 *        The terrain's layers answering is held in terrain-surface.test.ts, where a terrain is built.
 */
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetRealm } from '../src/asset/Assets';
import { SoundEvents } from '../src/audio/SoundEventPlayback';
import { parsePhysicalMaterial, SurfaceMaterial, groundSurfaceAt, loadPhysicalMaterial, playSurfaceSound, preloadSurfaces, registerSurfaceResolver } from '../src/surface';
import { Sprite, Transform } from '../src/ecs/component';
import { createMockModule } from './mocks/wasm';

describe('parsePhysicalMaterial', () => {
    it('reads a file written before surfaces existed, with the new fields empty', () => {
        expect(parsePhysicalMaterial({ friction: 0.4, restitution: 0.2 })).toEqual({ friction: 0.4, restitution: 0.2, surface: '', footstep: '', impact: '', footstepEffect: '', impactEffect: '', trace: '' });
    });

    it('holds friction and restitution to their ranges and trims the names', () => {
        expect(parsePhysicalMaterial({ friction: -1, restitution: 5, surface: '  grass ', footstep: 'a.esaudioevent', impact: 4 }))
            .toEqual({ friction: 0, restitution: 1, surface: 'grass', footstep: 'a.esaudioevent', impact: '', footstepEffect: '', impactEffect: '', trace: '' });
        expect(parsePhysicalMaterial({ friction: 0, restitution: 0, surface: 'x'.repeat(200) }).surface).toHaveLength(64);
    });

    it('keeps a trace it knows and drops one it does not', () => {
        for (const trace of ['none', 'ripple', 'print'] as const) expect(parsePhysicalMaterial({ friction: 0, restitution: 0, trace }).trace).toBe(trace);
        for (const trace of ['smear', 3, null]) expect(parsePhysicalMaterial({ friction: 0, restitution: 0, trace }).trace).toBe('');
    });

    it('refuses what is no material', () => {
        for (const bad of [null, undefined, 'x', {}, { friction: 1 }, { friction: 'a', restitution: 0 }]) expect(() => parsePhysicalMaterial(bad)).toThrow();
    });
});

describe('groundSurfaceAt', () => {
    const files: Record<string, unknown> = {
        'stone.esphysmat': { friction: 0.7, restitution: 0.1, surface: 'stone', footstep: 'stone-step.esaudioevent', impact: 'stone-hit.esaudioevent' },
        'wood.esphysmat': { friction: 0.5, restitution: 0.2, surface: 'wood' },
        'broken.esphysmat': { friction: 'no' },
    };
    const boot = () => {
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        const fetched: string[] = [];
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
            fetchText: async path => {
                fetched.push(path);
                if (!(path in files)) throw new Error('missing');
                return JSON.stringify(files[path]);
            },
        } });
        app.insertResource(Assets, assets);
        return { app, assets, fetched };
    };
    const thing = (app: App, material: string, enabled = true) => {
        const e = app.world.spawn();
        app.world.insert(e, SurfaceMaterial, { material, enabled });
        return e;
    };

    it('answers nothing for an entity with no material, and for a point nobody knows', () => {
        const { app, assets } = boot();
        expect(groundSurfaceAt(app, 0, 0, 0)).toBeNull();
        expect(groundSurfaceAt(app, 0, 0, 0, app.world.spawn())).toBeNull();
        app.quit(); assets.releaseAll();
    });

    it('does not remember "no" for a question asked before the assets existed', async () => {
        const app = App.new();
        const core = createMockModule();
        app.connectCpp(core.getRegistry(), core);
        const floor = app.world.spawn();
        app.world.insert(floor, SurfaceMaterial, { material: 'stone.esphysmat', enabled: true, round: false, margin: 0 });
        // A game's first frames: the material cannot be read yet, and that is not an answer.
        expect(groundSurfaceAt(app, 0, 0, 0, floor)).toBeNull();
        expect(await loadPhysicalMaterial(app, 'stone.esphysmat')).toBeNull();
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
            fetchText: async path => JSON.stringify(files[path]),
        } });
        app.insertResource(Assets, assets);
        expect(await loadPhysicalMaterial(app, 'stone.esphysmat')).toMatchObject({ surface: 'stone' });
        expect(groundSurfaceAt(app, 0, 0, 0, floor)).toMatchObject({ material: { surface: 'stone' } });
        app.quit(); assets.releaseAll();
    });

    it('answers from memory once the material is loaded, and loads it once however often it is asked', async () => {
        const { app, assets, fetched } = boot();
        const floor = thing(app, 'stone.esphysmat');
        expect(groundSurfaceAt(app, 1, 2, 3, floor)).toBeNull();   // the first ask starts the load
        expect(groundSurfaceAt(app, 1, 2, 3, floor)).toBeNull();
        await loadPhysicalMaterial(app, 'stone.esphysmat');
        expect(groundSurfaceAt(app, 1, 2, 3, floor)).toMatchObject({ ref: 'stone.esphysmat', entity: floor, material: { surface: 'stone', friction: 0.7 } });
        expect(fetched).toEqual(['stone.esphysmat']);
        app.quit(); assets.releaseAll();
    });

    it('preloads every material the world names, and ignores a switched-off one', async () => {
        const { app, assets, fetched } = boot();
        thing(app, 'stone.esphysmat'); thing(app, 'wood.esphysmat'); thing(app, 'broken.esphysmat'); thing(app, 'wood.esphysmat'); thing(app, '');
        const off = thing(app, 'missing.esphysmat', false);
        await preloadSurfaces(app);
        expect([...fetched].sort()).toEqual(['broken.esphysmat', 'stone.esphysmat', 'wood.esphysmat']);
        expect(groundSurfaceAt(app, 0, 0, 0, off)).toBeNull();
        // A file that is no material answers null for good, and is not asked for again.
        expect(groundSurfaceAt(app, 0, 0, 0, thing(app, 'broken.esphysmat'))).toBeNull();
        expect(fetched.filter(f => f === 'broken.esphysmat')).toHaveLength(1);
        app.quit(); assets.releaseAll();
    });

    it('asks a resolver after the entity, in the order they were added, and stops asking one that was removed', async () => {
        const { app, assets } = boot();
        const material = parsePhysicalMaterial(files['wood.esphysmat']);
        const first = vi.fn((x: number) => (x > 0 ? { ref: 'first', material, entity: null } : null));
        const second = vi.fn(() => ({ ref: 'second', material, entity: null }));
        const removeFirst = registerSurfaceResolver(app, first);
        registerSurfaceResolver(app, second);
        expect(groundSurfaceAt(app, 5, 0, 0)?.ref).toBe('first');
        expect(groundSurfaceAt(app, -5, 0, 0)?.ref).toBe('second');
        removeFirst();
        expect(groundSurfaceAt(app, 5, 0, 0)?.ref).toBe('second');
        const stone = thing(app, 'stone.esphysmat');
        await preloadSurfaces(app);
        expect(groundSurfaceAt(app, 5, 0, 0, stone)?.ref).toBe('stone.esphysmat');   // the entity first
        app.quit(); assets.releaseAll();
    });

    it('finds the floor a point is on from the sprites that are floors: the highest layer, the round and the margin counted', async () => {
        const { app, assets } = boot();
        const floor = (material: string, x: number, size: number, layer: number, round = false, margin = 0) => {
            const e = app.world.spawn();
            app.world.insert(e, Transform, { position: { x, y: 0, z: 0 }, worldPosition: { x, y: 0, z: 0 }, worldScale: { x: 1, y: 1, z: 1 } });
            app.world.insert(e, Sprite, { size: { x: size, y: size }, pivot: { x: 0.5, y: 0.5 }, layer });
            app.world.insert(e, SurfaceMaterial, { material, enabled: true, round, margin });
            return e;
        };
        const hall = floor('stone.esphysmat', 0, 200, 0);
        const rug = floor('wood.esphysmat', 0, 60, 3);
        const pond = floor('wood.esphysmat', 500, 100, 0, true, 10);
        await preloadSurfaces(app);
        expect(groundSurfaceAt(app, 90, 0, 0)).toMatchObject({ entity: hall, material: { surface: 'stone' } });
        expect(groundSurfaceAt(app, 10, 0, 0)).toMatchObject({ entity: rug, material: { surface: 'wood' } });   // the rug is above the hall
        expect(groundSurfaceAt(app, 400, 0, 0)).toBeNull();
        // Round: the corner of a 100 square is off the ellipse inside it; the margin brings the edge out by 10.
        expect(groundSurfaceAt(app, 555, 55, 0)).toBeNull();
        expect(groundSurfaceAt(app, 500, 58, 0)?.entity).toBe(pond);
        // A thing that was touched is asked by its own material, not by the floor it stands on.
        expect(groundSurfaceAt(app, 90, 0, 0, app.world.spawn())).toBeNull();
        app.quit(); assets.releaseAll();
    });

    it('plays the footstep or impact event of the material touched, at the touched point', async () => {
        const { app, assets } = boot();
        const trigger = vi.fn();
        const load = vi.fn(async () => ({ ref: 'x', disposed: false, trigger, getVariantShares: () => [], dispose: () => {} }));
        app.insertResource(SoundEvents, { load } as never);
        const floor = thing(app, 'stone.esphysmat');
        const wood = thing(app, 'wood.esphysmat');
        await preloadSurfaces(app);
        expect(playSurfaceSound(app, 'footstep', 1, 2, 3, floor)).toBe(true);
        expect(playSurfaceSound(app, 'impact', 4, 5, 6, floor)).toBe(true);
        expect(playSurfaceSound(app, 'footstep', 1, 2, 3, floor)).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(load.mock.calls.map(c => (c as unknown[])[0])).toEqual(['stone-step.esaudioevent', 'stone-hit.esaudioevent']);   // one emitter per event
        expect(trigger.mock.calls).toEqual([[{ x: 1, y: 2, z: 3 }], [{ x: 1, y: 2, z: 3 }], [{ x: 4, y: 5, z: 6 }]]);   // each event's first, then the second event's
        // Wood has no sound of its own, and a point with no material has none either.
        expect(playSurfaceSound(app, 'footstep', 0, 0, 0, wood)).toBe(false);
        expect(playSurfaceSound(app, 'footstep', 0, 0, 0)).toBe(false);
        app.quit(); assets.releaseAll();
    });
});
