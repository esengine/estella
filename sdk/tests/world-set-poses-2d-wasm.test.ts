// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Transform } from '../src/ecs/component';
import { defineSystem, Schedule } from '../src/ecs/system';
import { Query, Changed } from '../src/ecs/query';
import type { Entity } from '../src/types';
import type { ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

let engine: ESEngineModule;
const apps: App[] = [];
afterEach(() => { for (const app of apps.splice(0)) app.quit(); vi.restoreAllMocks(); });

function scene(count: number) {
    const app = App.new(); apps.push(app);
    app.connectCpp(new engine.Registry(), engine, { ownedRegistry: true });
    const world = app.world, ids = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
        const e = world.spawn();
        world.insert(e, Transform, { position: { x: 0, y: 0, z: 7 }, scale: { x: 2, y: 3, z: 1 } });
        ids[i] = e as number;
    }
    return { app, world, ids };
}

describe.skipIf(!HAS_WASM)('World.setPoses2D', () => {
    beforeAll(async () => { engine = await loadWasmModule(); });

    it('places every entity named in one call into the core, keeping z and scale', () => {
        const { world, ids } = scene(64);
        const batch = vi.spyOn(engine, 'registry_batchSyncPhysicsTransforms');
        const poses = new Float32Array(64 * 3);
        for (let i = 0; i < 64; i++) { poses[i * 3] = i * 10; poses[i * 3 + 1] = -i - 1; poses[i * 3 + 2] = i === 5 ? Math.PI / 2 : 0; }
        world.setPoses2D(ids, poses);
        expect(batch).toHaveBeenCalledTimes(1);
        for (const i of [0, 5, 63]) {
            const t = world.get(ids[i] as Entity, Transform);
            expect(t.position).toEqual({ x: i * 10, y: -i - 1, z: 7 });
            expect(t.scale).toEqual({ x: 2, y: 3, z: 1 });
        }
        const turned = world.get(ids[5] as Entity, Transform).rotation;
        expect(turned.z).toBeCloseTo(Math.SQRT1_2, 5);
        expect(turned.w).toBeCloseTo(Math.SQRT1_2, 5);
    });

    it('moves what is drawn: the composed world position follows', async () => {
        const { app, world, ids } = scene(3);
        world.setPoses2D(ids, new Float32Array([1, 2, 0, 30, 40, 0, 500, 600, 0]));
        await app.stepFrames(1, 1 / 60);
        world.ensureTransformsComposed();
        expect(world.get(ids[2] as Entity, Transform).worldPosition).toMatchObject({ x: 500, y: 600 });
    });

    it('places only the first `count`, and skips an entity that is gone', () => {
        const { world, ids } = scene(4);
        world.despawn(ids[1] as Entity);
        world.setPoses2D(ids, new Float32Array([1, 1, 0, 2, 2, 0, 3, 3, 0, 4, 4, 0]), 3);
        expect(world.get(ids[0] as Entity, Transform).position.x).toBe(1);
        expect(world.get(ids[2] as Entity, Transform).position.x).toBe(3);
        expect(world.get(ids[3] as Entity, Transform).position.x).toBe(0);
    });

    it('is seen by Changed(Transform)', async () => {
        const { app, world, ids } = scene(5);
        let seen = 0;
        app.addSystemToSchedule(Schedule.Update, defineSystem([Query(Changed(Transform))], (changed) => { seen = [...changed].length; }));
        await app.stepFrames(2, 1 / 60);
        world.setPoses2D(ids, new Float32Array(15).fill(4), 2);
        await app.stepFrames(1, 1 / 60);
        expect(seen).toBe(2);
    });

    it('refuses a pose list shorter than its entities', () => {
        const { world, ids } = scene(2);
        expect(() => world.setPoses2D(ids, new Float32Array(5))).toThrow(RangeError);
    });
});
