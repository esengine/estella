// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A ground whose drawing material cannot be made (a shader that does not compile) has failed, like one whose heights could
 *        not be read: it asks once and says why. It retries after the terrain or graphics device changes.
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
import { DeviceStatus } from '../src/render/renderer';
import { Material } from '../src/render/material';
import * as atlases from '../src/terrain/atlases';
import * as layerArrays from '../src/terrain/layerArrays';
import type { Entity } from '../src/types';
import { setDeviceGenerationReader } from '../src/render/deviceSource';
import { setDeviceGenerationReader } from '../src/render/deviceSource';

const device = vi.hoisted(() => ({ generation: 0, status: 0 }));
vi.mock('../src/render/renderer', async original => ({
    ...await original<typeof import('../src/render/renderer')>(),
    deviceGeneration: () => device.generation,
    getDeviceStatus: () => device.status,
}));

function boot(load: () => Promise<{ compile(features: string[]): number }>): App {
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

// The device source reads the generation the mocked renderer reports.
setDeviceGenerationReader(() => device.generation);

describe('a terrain whose material cannot be made', () => {
    it('asks for it once, fails with the reason, and stops', async () => {
        const compile = vi.fn(() => { throw new Error('Failed to compile material shader: builtin:terrain'); });
        const load = vi.fn(async () => ({ compile }));
        const app = boot(load);
        const terrain = spawn(app);
        await tick(app, 30);
        expect(load).toHaveBeenCalledTimes(1);
        expect(compile).toHaveBeenCalledTimes(1);
        expect(compile).toHaveBeenCalledWith(['ES_TERRAIN_WHITE_LAYERS']);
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

    it('releases the incomplete draw and retries an atlas refusal after the device recovers', async () => {
        const app = boot(async () => { throw new Error('unexpected stock material load'); });
        const terrain = spawn(app, { material: 9 });
        const assets = { createMesh: vi.fn().mockReturnValue(11), releaseBuiltMesh: vi.fn() };
        Object.assign(app.getResource(Assets), assets);
        const allocate = vi.spyOn(atlases, 'createPageAtlases').mockReturnValue({ textures: [], targets: [] });
        const instance = vi.spyOn(Material, 'createInstance').mockReturnValue(21);
        const release = vi.spyOn(Material, 'release').mockImplementation(() => {});
        try {
            await tick(app, 8);
            const ground = app.getResource(TerrainsRes);
            expect(allocate).toHaveBeenCalledOnce();
            expect(ground.status(terrain)).toEqual({ state: 'failed', reason: 'the engine refused the terrain atlases' });
            expect(ground.toPrepare).toBe(0);
            expect(ground.heightAt(0, 0)).not.toBeNull();
            expect(assets.releaseBuiltMesh).toHaveBeenCalledWith(11);
            expect(release).toHaveBeenCalledWith(21);
            expect(ground.built_.get(terrain)).toMatchObject({ mesh: 0, instance: 0, heights: 0, paint: 0 });

            device.generation++;
            device.status = DeviceStatus.Recovering;
            await tick(app, 3);
            expect(allocate).toHaveBeenCalledOnce();
            expect(ground.status(terrain)?.state).toBe('ready');
            expect(ground.toPrepare).toBeGreaterThan(0);

            device.status = DeviceStatus.Live;
            await tick(app, 3);
            expect(allocate).toHaveBeenCalledTimes(2);
            expect(instance).toHaveBeenCalledTimes(2);
            expect(assets.releaseBuiltMesh).toHaveBeenCalledTimes(2);
            expect(ground.toPrepare).toBe(0);
        } finally {
            app.quit();
            device.generation = 0;
            device.status = DeviceStatus.Live;
            allocate.mockRestore();
            instance.mockRestore();
            release.mockRestore();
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

// The device source reads the generation the mocked renderer reports.
setDeviceGenerationReader(() => device.generation);
