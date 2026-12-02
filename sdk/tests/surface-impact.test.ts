// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A body with SurfaceImpact makes the sound and the effect of what it strikes, on its own, off the physics world's contacts.
 */
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetRealm } from '../src/asset/Assets';
import { SoundEvents } from '../src/audio/SoundEventPlayback';
import { Transform, type TransformData } from '../src/ecs/component';
import { Time } from '../src/ecs/resource';
import { Prefabs } from '../src/prefab/prefabServer';
import { q } from '../src/math/quat';
import { SurfaceImpact, SurfaceMaterial, preloadSurfaces } from '../src/surface';
import { playContactImpacts2D, playContactImpacts3D } from '../src/surface/surfaceImpact';
import { createMockModule } from './mocks/wasm';

const files: Record<string, unknown> = {
    'rock.esphysmat': { friction: 0.7, restitution: 0.1, surface: 'rock', impact: 'clang.esaudioevent', impactEffect: 'assets/sparks.esprefab' },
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
    app.insertResource(Time, { delta: 0, elapsed: 0, frameCount: 0, fixedDelta: 1 / 60, fixedAlpha: 0, fixedTick: 0, scale: 1, unscaledDelta: 0 });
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


const contact = (a: number, b: number, extra: object = {}) => ({
    entityA: a, entityB: b, normalX: 0, normalY: 1, normalZ: 0, pointX: 4, pointY: 5, pointZ: 6, speed: 400, ...extra,
}) as never;

describe('SurfaceImpact', () => {
    const striker = (w: ReturnType<typeof boot>, extra: object = {}) => {
        const e = w.app.world.spawn();
        w.app.world.insert(e, SurfaceImpact, extra);
        return e;
    };

    it('sounds and shows what a body struck, whichever side of the contact it is on', async () => {
        const w = boot();
        const rock = w.thing('rock.esphysmat');
        const bullet = striker(w);
        await preloadSurfaces(w.app);
        expect(playContactImpacts3D(w.app, [contact(bullet, rock)])).toBe(1);
        await w.settle();
        expect(w.played).toEqual(['clang.esaudioevent']);
        expect(w.spawned).toEqual(['assets/sparks.esprefab']);
        w.app.getResource(Time).elapsed = 10;
        // Listed the other way round the normal points the other way, and the effect still faces the bullet.
        expect(playContactImpacts3D(w.app, [contact(rock, bullet)])).toBe(1);
        await w.settle();
        const spawnedAt = w.placed().filter(p => p.position.x === 4);
        const up = q.rotate(spawnedAt[0]!.rotation as never, { x: 0, y: 1, z: 0 });
        const down = q.rotate(spawnedAt[1]!.rotation as never, { x: 0, y: 1, z: 0 });
        expect(up.y).toBeCloseTo(-1, 6);
        expect(down.y).toBeCloseTo(1, 6);
        w.done();
    });

    it('makes nothing of a touch, of a body without the component, or of something that says nothing', async () => {
        const w = boot();
        const rock = w.thing('rock.esphysmat');
        const bullet = striker(w);
        const mute = striker(w);
        const plain = w.app.world.spawn();
        await preloadSurfaces(w.app);
        expect(playContactImpacts3D(w.app, [contact(bullet, rock, { speed: 20 })])).toBe(0);
        expect(playContactImpacts3D(w.app, [contact(plain, rock)])).toBe(0);
        expect(playContactImpacts3D(w.app, [contact(mute, plain)])).toBe(0);
        await w.settle();
        expect(w.played).toEqual([]);
        expect(w.spawned).toEqual([]);
        w.done();
    });

    it('keeps to what the body asks for: sound only, effect only, or off', async () => {
        const w = boot();
        const rock = w.thing('rock.esphysmat');
        const quiet = striker(w, { sound: false });
        const still = striker(w, { effect: false });
        const off = striker(w, { enabled: false });
        await preloadSurfaces(w.app);
        playContactImpacts3D(w.app, [contact(quiet, rock)]);
        await w.settle();
        expect(w.played).toEqual([]);
        expect(w.spawned).toEqual(['assets/sparks.esprefab']);
        playContactImpacts3D(w.app, [contact(still, rock)]);
        await w.settle();
        expect(w.played).toEqual(['clang.esaudioevent']);
        expect(w.spawned).toEqual(['assets/sparks.esprefab']);
        expect(playContactImpacts3D(w.app, [contact(off, rock)])).toBe(0);
        await w.settle();
        w.done();
    });

    it('lets a pair make one impact a cooldown, and another once it has passed', async () => {
        const w = boot();
        const rock = w.thing('rock.esphysmat');
        const crate = striker(w, { cooldown: 0.5 });
        await preloadSurfaces(w.app);
        expect(playContactImpacts3D(w.app, [contact(crate, rock)])).toBe(1);
        w.app.getResource(Time).elapsed = 0.3;
        expect(playContactImpacts3D(w.app, [contact(crate, rock)])).toBe(0);
        w.app.getResource(Time).elapsed = 0.6;
        expect(playContactImpacts3D(w.app, [contact(crate, rock)])).toBe(1);
        await w.settle();
        w.done();
    });

    it('reads a 2D hit the same way, from its approach speed', async () => {
        const w = boot();
        const rock = w.thing('rock.esphysmat');
        const ball = striker(w);
        await preloadSurfaces(w.app);
        const hit = (approachSpeed: number) => ({ entityA: ball, entityB: rock, approachSpeed, pointX: 1, pointY: 2, normalX: 0, normalY: 1 }) as never;
        expect(playContactImpacts2D(w.app, [hit(30)])).toBe(0);
        expect(playContactImpacts2D(w.app, [hit(500)])).toBe(1);
        await w.settle();
        expect(w.played).toEqual(['clang.esaudioevent']);
        expect(w.placed().some(t => t.position.x === 1 && t.position.y === 2)).toBe(true);
        w.done();
    });
});
