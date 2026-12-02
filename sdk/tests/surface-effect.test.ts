// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What a touched point shows: the material's effect prefab spawned where it was touched, its +Y turned onto the surface, prepared once.
 */
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetRealm } from '../src/asset/Assets';
import { SoundEvents } from '../src/audio/SoundEventPlayback';
import { Transform, type TransformData } from '../src/ecs/component';
import { Prefabs } from '../src/prefab/prefabServer';
import { q } from '../src/math/quat';
import { SurfaceMaterial, parsePhysicalMaterial, playMaterialEffect, playSurfaceEffect, playSurfaceImpact, preloadSurfaces } from '../src/surface';
import { createMockModule } from './mocks/wasm';

const files: Record<string, unknown> = {
    'rock.esphysmat': { friction: 0.7, restitution: 0.1, surface: 'rock', impact: 'clang.esaudioevent', impactEffect: 'assets/sparks.esprefab', footstepEffect: 'assets/dust.esprefab' },
    'mud.esphysmat': { friction: 0.8, restitution: 0, surface: 'mud' },
};

function boot() {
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
    const prepared: string[] = [], released: string[] = [], spawned: string[] = [];
    const prepare = vi.fn(async (ref: string) => {
        if (ref.includes('broken')) throw new Error('no such prefab');
        prepared.push(ref);
        return {
            release: () => { released.push(ref); },
            spawn: () => {
                const root = app.world.spawn();
                app.world.insert(root, Transform, {});
                spawned.push(ref);
                return { root, entities: new Map() };
            },
        };
    });
    app.insertResource(Prefabs, { prepare } as never);
    const played: string[] = [];
    app.insertResource(SoundEvents, { load: vi.fn(async (ref: string) => ({ ref, disposed: false, trigger: () => { played.push(ref); }, getVariantShares: () => [], dispose: () => {} })) } as never);
    const thing = (material: string) => {
        const e = app.world.spawn();
        app.world.insert(e, SurfaceMaterial, { material, enabled: true, round: false, margin: 0 });
        return e;
    };
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    const placed = () => app.world.getEntitiesWithComponents([Transform]).map(e => app.world.get(e as never, Transform) as TransformData);
    return { app, assets, prepare, prepared, spawned, played, thing, settle, placed, done: () => { app.quit(); assets.releaseAll(); } };
}

const rock = parsePhysicalMaterial(files['rock.esphysmat']);

describe('playMaterialEffect', () => {
    it('spawns the effect of the kind asked for, at the point, and says it asked', async () => {
        const w = boot();
        expect(playMaterialEffect(w.app, rock, 'impact', 10, 20, 30)).toBe(true);
        await w.settle();
        expect(w.spawned).toEqual(['assets/sparks.esprefab']);
        expect(w.placed().some(t => t.position.x === 10 && t.position.y === 20 && t.position.z === 30)).toBe(true);
        expect(playMaterialEffect(w.app, rock, 'footstep', 1, 2, 3)).toBe(true);
        await w.settle();
        expect(w.spawned).toEqual(['assets/sparks.esprefab', 'assets/dust.esprefab']);
        w.done();
    });

    it('asks for nothing from a material with no effect of that kind', async () => {
        const w = boot();
        const mud = parsePhysicalMaterial(files['mud.esphysmat']);
        expect(playMaterialEffect(w.app, mud, 'impact', 0, 0, 0)).toBe(false);
        await w.settle();
        expect(w.spawned).toEqual([]);
        expect(w.prepare).not.toHaveBeenCalled();
        w.done();
    });

    it('prepares a prefab once however often it is spawned', async () => {
        const w = boot();
        for (let i = 0; i < 4; i++) playMaterialEffect(w.app, rock, 'impact', i, 0, 0);
        await w.settle();
        expect(w.prepared).toEqual(['assets/sparks.esprefab']);
        expect(w.spawned).toHaveLength(4);
        w.done();
    });

    it('turns +Y onto the surface normal: up stays, a wall turns it sideways, and a floor seen from above in 2D lies flat', async () => {
        const w = boot();
        playMaterialEffect(w.app, rock, 'impact', 0, 0, 0, { x: 0, y: 1, z: 0 });
        playMaterialEffect(w.app, rock, 'impact', 1, 0, 0, { x: 1, y: 0, z: 0 });
        playMaterialEffect(w.app, rock, 'impact', 2, 0, 0, { x: 0, y: 0, z: 1 });
        await w.settle();
        const at = (x: number) => w.placed().find(t => t.position.x === x)!;
        const facing = (x: number) => q.rotate(at(x).rotation as never, { x: 0, y: 1, z: 0 });
        expect(facing(0)).toEqual({ x: 0, y: 1, z: 0 });
        expect(facing(1).x).toBeCloseTo(1, 6);
        expect(facing(1).y).toBeCloseTo(0, 6);
        expect(facing(2).z).toBeCloseTo(1, 6);
        w.done();
    });

    it('says so once and spawns nothing when the prefab cannot be loaded', async () => {
        const w = boot();
        const broken = { ...rock, impactEffect: 'assets/broken.esprefab' };
        expect(playMaterialEffect(w.app, broken, 'impact', 0, 0, 0)).toBe(true);
        await w.settle();
        expect(w.spawned).toEqual([]);
        w.done();
    });
});

describe('playSurfaceEffect and playSurfaceImpact', () => {
    it('finds the material of the thing touched, and spawns its effect', async () => {
        const w = boot();
        const crate = w.thing('rock.esphysmat');
        await preloadSurfaces(w.app);
        expect(playSurfaceEffect(w.app, 'impact', 5, 6, 7, { hit: crate })).toBe(true);
        await w.settle();
        expect(w.spawned).toEqual(['assets/sparks.esprefab']);
        expect(playSurfaceEffect(w.app, 'impact', 0, 0, 0)).toBe(false);   // nothing there says what it is
        w.done();
    });

    it('does what a strike does with a ray hit: the sound and the effect, on the surface it hit', async () => {
        const w = boot();
        const crate = w.thing('rock.esphysmat');
        await preloadSurfaces(w.app);
        const hit = { entity: crate, x: 1, y: 2, z: 3, normalX: 0, normalY: 0, normalZ: -1 };
        expect(playSurfaceImpact(w.app, hit)).toBe(true);
        await w.settle();
        expect(w.played).toEqual(['clang.esaudioevent']);
        expect(w.spawned).toEqual(['assets/sparks.esprefab']);
        const t = w.placed().find(p => p.position.x === 1)!;
        const facing = q.rotate(t.rotation as never, { x: 0, y: 1, z: 0 });
        expect(facing.z).toBeCloseTo(-1, 6);
        w.done();
    });

    it('uses the surface a hit already carries, and answers false for a hit on something that says nothing', async () => {
        const w = boot();
        const carried = { entity: w.app.world.spawn(), x: 0, y: 0, z: 0, normalX: 0, normalY: 1, normalZ: 0 };
        expect(playSurfaceImpact(w.app, carried)).toBe(false);
        expect(playSurfaceImpact(w.app, { ...carried, surface: { ref: 'rock.esphysmat', material: rock, entity: null } })).toBe(true);
        await w.settle();
        expect(w.spawned).toEqual(['assets/sparks.esprefab']);
        w.done();
    });
});
