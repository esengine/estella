// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A 2D ray or shape cast says what the thing it hit is made of, when that says; a plain hit carries no surface key.
 */
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetRealm } from '../src/asset/Assets';
import { Physics2DAPI } from '../src/physics/Physics2D';
import { Physics2DRuntime } from '../src/physics/Physics2DRuntime';
import { SurfaceMaterial, preloadSurfaces } from '../src/surface';
import { createMockModule } from './mocks/wasm';

function boot(hits: { entity: number; x: number; y: number }[]) {
    const app = App.new();
    const core = createMockModule();
    app.connectCpp(core.getRegistry(), core);
    const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
        resolveUrl: path => path,
        fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
        fetchText: async () => JSON.stringify({ friction: 0.4, restitution: 0, surface: 'ice' }),
    } });
    app.insertResource(Assets, assets);
    const heapU32 = new Uint32Array(64), heapF32 = new Float32Array(heapU32.buffer);
    hits.forEach((h, i) => {
        const base = i * 6;
        heapU32[base] = h.entity;
        heapF32[base + 1] = h.x; heapF32[base + 2] = h.y;
        heapF32[base + 3] = 0; heapF32[base + 4] = 1; heapF32[base + 5] = (i + 1) / 10;
    });
    const module = {
        HEAPU32: heapU32, HEAPF32: heapF32,
        _physics_raycast: () => hits.length,
        _physics_getRaycastBuffer: () => 0,
        _physics_shapeCastCircle: () => hits.length,
        _physics_getShapeCastBuffer: () => 0,
    };
    app.insertResource(Physics2DRuntime, { module } as never);
    return { app, assets };
}

describe('2D hits carry what they hit is made of', () => {
    it('on a ray, in world units, and only for a thing that says', async () => {
        const { app, assets } = boot([{ entity: 0, x: 1, y: 2 }, { entity: 0, x: 3, y: 4 }]);
        const pond = app.world.spawn();
        const rock = app.world.spawn();
        app.world.insert(pond, SurfaceMaterial, { material: 'ice.esphysmat', enabled: true });
        // The buffer names the entities by id, so name the real ones.
        const mod = (app.getResource(Physics2DRuntime) as unknown as { module: { HEAPU32: Uint32Array } }).module;
        mod.HEAPU32[0] = pond as number; mod.HEAPU32[6] = rock as number;
        await preloadSurfaces(app);
        const physics = new Physics2DAPI(app);
        // The plugin builds its resource from the module with the app, so the real thing says what it hit as well.
        const viaPlugin = Physics2DAPI._fromModule(mod as never, app);
        expect(viaPlugin.raycast({ x: 0, y: 0 }, { x: 1, y: 0 }, 100, 0xFFFF, 1)[0]!.surface?.material.surface).toBe('ice');
        expect('surface' in Physics2DAPI._fromModule(mod as never).raycast({ x: 0, y: 0 }, { x: 1, y: 0 }, 100, 0xFFFF, 1)[0]!).toBe(false);
        const hits = physics.raycast({ x: 0, y: 0 }, { x: 1, y: 0 }, 100, 0xFFFF, 1);
        expect(hits[0]!.surface).toMatchObject({ ref: 'ice.esphysmat', material: { surface: 'ice' }, entity: pond });
        expect('surface' in hits[1]!).toBe(false);
        expect(physics.shapeCastCircle({ x: 0, y: 0 }, 1, { x: 1, y: 0 }, 0xFFFF, 1)[0]!.surface?.material.surface).toBe('ice');
        app.quit(); assets.releaseAll();
    });
});
