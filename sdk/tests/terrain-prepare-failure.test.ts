// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A ground whose drawing material cannot be made (a shader that does not compile) has failed, like one whose heights could
 *        not be read: it asks once, says why, and asks again only when the Terrain changes. It used to ask every frame.
 */
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { Transform } from '../src/ecs/component';
import { RigidBody3D } from '../src/physics3d/Physics3DComponents';
import { CollisionGeometryRes } from '../src/runtime/collisionGeometry';
import { createMockModule } from './mocks/wasm';
import { Terrain, TerrainPlugin, TerrainsRes } from '../src/terrain/terrainPlugin';
import { Assets } from '../src/asset/AssetPlugin';
import * as layerArrays from '../src/terrain/layerArrays';
import type { Entity } from '../src/types';

function boot(load: () => Promise<never>): App {
    setDefaultContext(new AppContext());
    setEditorMode(false);
    setPlayMode(false);
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    // The asset layer is what says a renderer is there; its only use before the ground is drawn is loading the material's shader.
    app.insertResource(Assets, { load } as never);
    app.addPlugin(new TerrainPlugin());
    return app;
}
const tick = async (app: App, n: number): Promise<void> => { for (let i = 0; i < n; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); } };
function spawn(app: App, over: Record<string, unknown> = {}): Entity {
    const e = app.world.spawn();
    app.world.insert(e, Transform, { position: { x: 0, y: 0, z: 0 }, worldPosition: { x: 0, y: 0, z: 0 } });
    app.world.insert(e, Terrain, { sizeX: 64, sizeZ: 64, height: 8, cellSize: 1, resolution: 33, collision: false, ...over });
    return e;
}

describe('a terrain whose material cannot be made', () => {
    it('asks for it once, fails with the reason, and stops', async () => {
        const load = vi.fn(async () => { throw new Error('Failed to compile material shader: builtin:terrain'); });
        const app = boot(load);
        const terrain = spawn(app);
        await tick(app, 30);
        expect(load).toHaveBeenCalledTimes(1);
        expect(app.getResource(TerrainsRes).status(terrain)).toEqual({ state: 'failed', reason: 'Failed to compile material shader: builtin:terrain' });
    });

    it('asks again when the Terrain changes', async () => {
        const load = vi.fn(async () => { throw new Error('no shader'); });
        const app = boot(load);
        const terrain = spawn(app);
        await tick(app, 20);
        expect(load).toHaveBeenCalledTimes(1);
        app.world.insert(terrain, Terrain, { ...(app.world.get(terrain, Terrain) as object), height: 9 });
        await tick(app, 20);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('keeps the surface and its collision ready when preparing the draw fails', async () => {
        const app = boot(async () => { throw new Error('no shader'); });
        try {
            const terrain = spawn(app, { collision: true, collisionDistance: 1 });
            const body = app.world.spawn();
            const position = { x: 8, y: 10, z: 8 };
            app.world.insert(body, Transform, { position, worldPosition: position });
            app.world.insert(body, RigidBody3D, { bodyType: 2 });
            await tick(app, 16);
            const ground = app.getResource(TerrainsRes);
            expect(ground.status(terrain)).toEqual({ state: 'failed', reason: 'no shader' });
            expect(ground.toPrepare).toBe(0);
            expect(ground.heightAt(8, 8)).not.toBeNull();
            expect(ground.collisionReadyAt(8, 8)).toBe(true);
            expect(app.getResource(CollisionGeometryRes).size).toBeGreaterThan(0);
        } finally {
            app.quit();
        }
    });
});

describe('a published terrain whose maps change', () => {
    it('holds the last complete field through pending, failed, and superseded reads', async () => {
        const app = boot(async () => new Promise<never>(() => {}));
        const listeners: Array<(path: string) => void> = [];
        Object.assign(app.getResource(Assets), {
            onSourceChanged: (listen: (path: string) => void) => { listeners.push(listen); return () => {}; },
            sourceIdentity: (path: string) => path,
        });
        const pixels = (r: number, g = 0) => ({
            width: 2, height: 2, pixels: Uint8Array.from(Array.from({ length: 4 }, () => [r, g, 0, 0]).flat()),
        });
        let readHeight = async () => pixels(64);
        let readPaint = async (): Promise<ReturnType<typeof pixels> | null> => pixels(255);
        const read = vi.spyOn(layerArrays, 'imagePixelsAt').mockImplementation(async (_app, path, record) => {
            record?.(path + '.png');
            return path === 'height.esimage' ? readHeight() : readPaint();
        });
        try {
            const terrain = spawn(app, { heightmap: 'height.esimage', splatmap: 'paint.esimage', collision: true, collisionDistance: 1 });
            const body = app.world.spawn();
            const position = { x: 8, y: 10, z: 8 };
            app.world.insert(body, Transform, { position, worldPosition: position });
            app.world.insert(body, RigidBody3D, { bodyType: 2 });
            const ground = app.getResource(TerrainsRes);
            const change = (path: string) => { for (const listen of listeners) listen(path + '.png'); };
            const published = () => [ground.heightAt(0, 0), ground.paintAt(0, 0)?.slice(0, 2)];
            const collider = () => [...app.getResource(CollisionGeometryRes).entries()][0]?.[1];
            const initialHeight = 8 * Math.fround(64 / 255);
            await tick(app, 12);
            expect(published()).toEqual([initialHeight, [1, 0]]);
            const firstCollider = collider();
            expect(firstCollider?.positions[1]).toBe(initialHeight);

            let completePaint!: (value: null) => void;
            readHeight = async () => pixels(128);
            readPaint = () => new Promise(resolve => { completePaint = resolve; });
            change('height.esimage');
            await tick(app, 2);
            expect(ground.status(terrain)?.state).toBe('ready');
            expect(published()).toEqual([initialHeight, [1, 0]]);
            completePaint(null);
            await tick(app, 4);
            expect(published()).toEqual([initialHeight, [1, 0]]);
            expect(collider()).toBe(firstCollider);
            expect(read).toHaveBeenCalledTimes(4);

            let completeOld!: (value: ReturnType<typeof pixels>) => void;
            readHeight = () => new Promise(resolve => { completeOld = resolve; });
            change('paint.esimage');
            await tick(app, 2);
            readHeight = async () => pixels(192);
            readPaint = async () => pixels(0, 255);
            change('height.esimage');
            await tick(app, 12);
            const updated = [8 * Math.fround(192 / 255), [0, 1]];
            expect(published()).toEqual(updated);
            expect(collider()?.positions[1]).toBe(updated[0]);
            completeOld(pixels(128));
            await tick(app, 2);
            expect(published()).toEqual(updated);
        } finally {
            read.mockRestore();
        }
    });
});
