// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { bootMockApp } from './helpers/mockApp';
import { Assets } from '../src/asset/AssetPlugin';
import { Camera, Impostor, MeshRenderer, RuntimeOnly, ensureBuiltinComponentsRegistered } from '../src/ecs/component';
import { linearColorSpace, setLinearColorSpace } from '../src/ecs/env';
import * as renderer from '../src/render/renderer';
import { RenderTexture } from '../src/render/renderTexture';
import {
    impostorDecode, impostorEncode, impostorFrameDirection, impostorPictureUp, impostorKindKey, lookRotation, impostorPlugin, ImpostorAtlasesRes,
} from '../src/render/impostor';
import { deviceStamp, setDeviceGenerationReader } from '../src/render/deviceSource';

const near = (a: number[], b: number[], eps = 1e-5): boolean => a.every((v, i) => Math.abs(v - b[i]!) < eps);
const rotate = (q: { w: number; x: number; y: number; z: number }, v: number[]): number[] => {
    const [x, y, z] = v as [number, number, number];
    const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
    return [x + q.w * tx + (q.y * tz - q.z * ty), y + q.w * ty + (q.z * tx - q.x * tz), z + q.w * tz + (q.x * ty - q.y * tx)];
};

describe('the directions an impostor\'s pictures are taken from', () => {
    it('are the renderer\'s own, to the numbers its test holds it to', () => {
        // tests/renderer/test_impostor_frames.cpp prints and checks this one.
        expect(near(impostorFrameDirection(2, 5, 8), [0, 0.8, -0.6])).toBe(true);
        expect(near(impostorFrameDirection(0, 0, 8), [-1, 0, 0])).toBe(true);
        expect(near(impostorDecode(0.5, 0.5), [0, 1, 0])).toBe(true);
    });

    it('fold and unfold to themselves over the upper hemisphere', () => {
        for (let a = 0; a < 6.28; a += 0.37) {
            for (let e = 0; e < 1.5; e += 0.29) {
                const d = [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)] as [number, number, number];
                const [u, v] = impostorEncode(d);
                expect(near(impostorDecode(u, v), d, 1e-3)).toBe(true);
            }
        }
    });

    it('have an up across the view and toward the sky, and -z straight overhead', () => {
        const d = [0.6, 0.48, 0.64] as [number, number, number];
        const up = impostorPictureUp(d);
        expect(Math.abs(up[0] * d[0] + up[1] * d[1] + up[2] * d[2])).toBeLessThan(1e-6);
        expect(up[1]).toBeGreaterThan(0);
        expect(near(impostorPictureUp([0, 1, 0]), [0, 0, -1])).toBe(true);
    });
});

describe('a camera taking one of the pictures', () => {
    it('looks back along its direction with the picture\'s up', () => {
        for (const [i, j] of [[0, 0], [3, 4], [7, 7], [2, 5], [4, 4]]) {
            const d = impostorFrameDirection(i!, j!, 8);
            const q = lookRotation(d, impostorPictureUp(d));
            // A camera looks down its own -Z: toward the object is -d.
            expect(near(rotate(q, [0, 0, -1]), d.map((v) => -v), 1e-5)).toBe(true);
            expect(near(rotate(q, [0, 1, 0]), impostorPictureUp(d), 1e-5)).toBe(true);
        }
    });
});

describe('which impostors share pictures', () => {
    it('is everything that decides how the mesh looks, and how the atlas is cut', () => {
        const mr = { mesh: 4, material: 0, texture: 2, normalMap: 0, color: { r: 1, g: 1, b: 1, a: 1 }, lit: true } as never;
        const a = impostorKindKey(mr, { frames: 8, resolution: 1024, screenSize: 0.1, enabled: true });
        expect(impostorKindKey(mr, { frames: 8, resolution: 1024, screenSize: 0.02, enabled: true })).toBe(a);
        expect(impostorKindKey(mr, { frames: 12, resolution: 1024, screenSize: 0.1, enabled: true })).not.toBe(a);
        for (const change of [{ texture: 3 }, { opaque: true }, { cullBackfaces: true }]) {
            expect(impostorKindKey({ ...(mr as object), ...change } as never,
                { frames: 8, resolution: 1024, screenSize: 0.1, enabled: true })).not.toBe(a);
        }
    });
});

it.each([true, false])('keeps a shared atlas until its last user changes or leaves (linear=%s)', async linear => {
    const { app, module } = bootMockApp();
    ensureBuiltinComponentsRegistered();
    const previous = linearColorSpace();
    setLinearColorSpace(linear);
    const assign = vi.fn();
    Object.assign(module, { renderer_setImpostorAtlas: assign });
    const create = vi.spyOn(RenderTexture, 'create').mockImplementation(options => ({
        target: 7, textureId: 12, _drawn: deviceStamp(), width: options.width, height: options.height,
    } as ReturnType<typeof RenderTexture.create>));
    const release = vi.spyOn(RenderTexture, 'release').mockImplementation(() => {});
    try {
        app.insertResource(Assets, { readMeshData: async () => ({
            aabbMin: [-1, -1, -1], aabbMax: [1, 1, 1],
        }) } as never);
        app.addPlugin(impostorPlugin);
        const a = app.world.spawn(), b = app.world.spawn();
        for (const e of [a, b]) {
            app.world.insert(e, MeshRenderer, { mesh: 3, enabled: true });
            app.world.insert(e, Impostor, { enabled: true, frames: 2 });
        }
        for (let i = 0; i < 4; i++) await app.tick(1 / 60);
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0]![0].floatColor).toBe(linear);
        expect(assign).toHaveBeenCalledWith(a, 12, 2);
        expect(assign).toHaveBeenCalledWith(b, 12, 2);
        app.world.despawn(a);
        await app.tick(1 / 60);
        expect(assign).toHaveBeenLastCalledWith(a, 0, 0);
        expect(release).not.toHaveBeenCalled();
        app.world.update(b, MeshRenderer, m => { m.mesh = 4; });
        await app.tick(1 / 60);
        expect(assign).toHaveBeenLastCalledWith(b, 0, 0);
        expect(release).toHaveBeenCalledTimes(1);
        app.world.despawn(b);
        for (let i = 0; i < 4; i++) await app.tick(1 / 60);
        expect(release).toHaveBeenCalledTimes(2);
        expect(app.getResource(ImpostorAtlasesRes).kinds.size).toBe(0);
    } finally {
        create.mockRestore();
        release.mockRestore();
        setLinearColorSpace(previous);
    }
});

it('keeps failed targets off screen and lets other kinds bake before retrying', async () => {
    const { app, module } = bootMockApp();
    ensureBuiltinComponentsRegistered();
    const assign = vi.fn();
    Object.assign(module, { renderer_setImpostorAtlas: assign });
    const target = (id: number, textureId: number) => ({
        target: id, textureId, _drawn: deviceStamp(),
    } as ReturnType<typeof RenderTexture.create>);
    const create = vi.spyOn(RenderTexture, 'create')
        .mockReturnValueOnce(target(0, 0))
        .mockReturnValueOnce(target(7, 0))
        .mockReturnValue(target(8, 22));
    const release = vi.spyOn(RenderTexture, 'release').mockImplementation(() => {});
    try {
        app.insertResource(Assets, { readMeshData: async () => ({
            aabbMin: [-1, -1, -1], aabbMax: [1, 1, 1],
        }) } as never);
        app.addPlugin(impostorPlugin);
        const objects = [app.world.spawn(), app.world.spawn(), app.world.spawn()];
        objects.forEach((e, index) => {
            app.world.insert(e, MeshRenderer, { mesh: index + 1, enabled: true });
            app.world.insert(e, Impostor, { enabled: true, frames: 2 });
        });
        for (let i = 0; i < 2; i++) {
            await app.tick(1 / 60);
            expect([...app.world.getEntitiesWithComponents([Camera])]).toHaveLength(0);
        }
        expect(release).toHaveBeenCalledWith(expect.objectContaining({ target: 7 }));
        for (let i = 0; i < 6; i++) await app.tick(1 / 60);
        expect(create).toHaveBeenCalledTimes(3);
        expect(assign).toHaveBeenCalledTimes(1);
        expect(assign).toHaveBeenCalledWith(objects[2], 22, 2);
        create.mockReturnValueOnce(target(9, 23)).mockReturnValueOnce(target(10, 24));
        for (let i = 0; i < 60; i++) await app.tick(1 / 60);
        expect(assign).toHaveBeenCalledWith(objects[0], 23, 2);
        expect(assign).toHaveBeenCalledWith(objects[1], 24, 2);
    } finally {
        create.mockRestore();
        release.mockRestore();
    }
});

it('waits for two fresh frames when a device rebuild interrupts the bake', async () => {
    const { app, module } = bootMockApp();
    ensureBuiltinComponentsRegistered();
    const assign = vi.fn();
    Object.assign(module, { renderer_setImpostorAtlas: assign });
    let generation = 1;
    setDeviceGenerationReader(() => generation);
    const create = vi.spyOn(RenderTexture, 'create').mockReturnValue({
        target: 5, textureId: 6, _drawn: deviceStamp(),
    } as ReturnType<typeof RenderTexture.create>);
    try {
        app.insertResource(Assets, { readMeshData: async () => ({
            aabbMin: [-1, -1, -1], aabbMax: [1, 1, 1],
        }) } as never);
        app.addPlugin(impostorPlugin);
        const e = app.world.spawn();
        app.world.insert(e, MeshRenderer, { mesh: 3, enabled: true });
        app.world.insert(e, Impostor, { enabled: true, frames: 2 });
        await app.tick(1 / 60);
        await app.tick(1 / 60);
        generation = 2;
        await app.tick(1 / 60);
        await app.tick(1 / 60);
        expect(assign).not.toHaveBeenCalled();
        expect([...app.world.getEntitiesWithComponents([Camera])]).toHaveLength(4);
        await app.tick(1 / 60);
        expect(assign).toHaveBeenCalledWith(e, 6, 2);
        expect([...app.world.getEntitiesWithComponents([Camera])]).toHaveLength(0);
    } finally {
        setDeviceGenerationReader(() => 0);
        create.mockRestore();
    }
});

it('skips unchanged atlas inputs but follows SDK writes, native revisions and membership', async () => {
    const { app, module } = bootMockApp();
    ensureBuiltinComponentsRegistered();
    const assign = vi.fn();
    let nativeRevision = 0;
    Object.assign(module, { renderer_setImpostorAtlas: assign,
        registry_componentMutationRevision: (_registry: unknown, id: number) => id === 2 ? nativeRevision : 0 });
    Object.assign(app.world.getCppRegistry()!, { componentTypeId: (name: string) =>
        name === 'Impostor' ? 1 : name === 'MeshRenderer' ? 2 : -1 });
    const create = vi.spyOn(RenderTexture, 'create').mockImplementation(() => ({
        target: 7, textureId: 12, _drawn: deviceStamp(),
    } as ReturnType<typeof RenderTexture.create>));
    const release = vi.spyOn(RenderTexture, 'release').mockImplementation(() => {});
    const reads = vi.spyOn(app.world, 'get');
    const tick = async (count = 1) => { for (let i = 0; i < count; i++) await app.tick(1 / 60); };
    try {
        app.insertResource(Assets, { readMeshData: async () => ({
            aabbMin: [-1, -1, -1], aabbMax: [1, 1, 1],
        }) } as never);
        app.addPlugin(impostorPlugin);
        const a = app.world.spawn(), b = app.world.spawn();
        for (const e of [a, b]) {
            app.world.insert(e, MeshRenderer, { mesh: 3, enabled: true });
            app.world.insert(e, Impostor, { enabled: true, frames: 2 });
        }
        await tick(6);
        expect(assign).toHaveBeenCalledWith(a, 12, 2);
        reads.mockClear();
        await tick(3);
        expect(reads).not.toHaveBeenCalledWith(a, MeshRenderer);
        nativeRevision++;
        await tick();
        expect(reads).toHaveBeenCalledWith(a, MeshRenderer);
        // A core with a journal can distinguish edits to a nearby mesh from
        // edits to the meshes sharing this atlas.
        const unwatch = vi.fn(), watch = vi.fn(() => 7);
        let sequence = 0;
        Object.assign(module, {
            registry_watchEntityChanges: watch, registry_unwatchEntityChanges: unwatch,
            registry_entityChangeSequence: () => sequence, registry_entityChangeResetEpoch: () => 0,
            registry_readEntityChanges: () => -1,
            HEAPU32: new Uint32Array(16), _malloc: () => 4, _free: () => {},
        });
        const actor = app.world.spawn();
        app.world.insert(actor, MeshRenderer, { mesh: 5, enabled: true });
        await tick();
        app.world.update(actor, MeshRenderer, m => { m.material = 10; });
        await tick();
        reads.mockClear();
        app.world.update(actor, MeshRenderer, m => { m.material = 11; });
        await tick();
        expect(reads).not.toHaveBeenCalledWith(a, MeshRenderer);
        // The SDK knows about the actor edit, but the native journal overflowed.
        // A partial list cannot rule out simultaneous changes to an impostor.
        sequence++;
        nativeRevision++;
        app.world.update(actor, MeshRenderer, m => { m.material = 12; });
        await tick();
        expect(reads).toHaveBeenCalledWith(a, MeshRenderer);
        app.world.update(a, MeshRenderer, m => { m.material = 42; });
        await tick();
        expect(assign).toHaveBeenLastCalledWith(a, 0, 0);
        await tick(5);
        expect(create).toHaveBeenCalledTimes(2);
        expect(assign).toHaveBeenLastCalledWith(a, 12, 2);
        app.world.insert(b, RuntimeOnly);
        await tick();
        expect(assign).toHaveBeenLastCalledWith(b, 0, 0);
        app.world.update(a, Impostor, imp => { imp.enabled = false; });
        await tick();
        expect(assign).toHaveBeenLastCalledWith(a, 0, 0);
        expect(release).toHaveBeenCalledTimes(2);
        app.world.despawn(a);
        app.world.despawn(b);
        await tick();
        expect(watch).toHaveBeenCalled();
        expect(unwatch).toHaveBeenCalledTimes(watch.mock.calls.length);
    } finally {
        reads.mockRestore();
        create.mockRestore();
        release.mockRestore();
    }
});
