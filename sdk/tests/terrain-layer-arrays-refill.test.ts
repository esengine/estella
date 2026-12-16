// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A ground's layer arrays are not kept by the device: after a loss they are packed again, once for every kind, and moved behind the
 *        handles they had.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../src/app/app';
import { ownedAssetLease } from '../src/asset/AssetLease';
import { Assets } from '../src/asset/Assets';
import { HttpBackend } from '../src/asset/Backend';
import { setTextureRecipeDrawer } from '../src/asset/textureRecipe';
import { DeviceStatus } from '../src/render/renderer';
import { TextureContent, type CppResourceManager } from '../src/wasm';
import { getTextureDimensions, initResourceManager, shutdownResourceManager, textureRefill } from '../src/wasm/resourceManager';
import { createLayerArrays, ImageRevisions, refreshGroundLayers, releaseLayerArrays } from '../src/terrain/layerArrays';
import type { PackedLayers } from '../src/terrain/layers';
import { setDeviceGenerationReader } from '../src/render/deviceSource';
import { setDeviceGenerationReader } from '../src/render/deviceSource';

const device = vi.hoisted(() => ({ generation: 0, status: 0 }));
vi.mock('../src/render/renderer', async (importOriginal) => ({
    ...await importOriginal<typeof import('../src/render/renderer')>(),
    deviceGeneration: () => device.generation,
    getDeviceStatus: () => device.status,
}));

const packed = (size = 2): PackedLayers => {
    const layer = (): Uint8Array => new Uint8Array(size * size * 4);
    return { size, albedo: [layer()], normal: [layer()], mask: [layer()], tiles: [4], heightBlends: [-1] };
};

function engine() {
    let next = 10;
    const content = new Map<number, number>();
    const dimensions = new Map<number, { width: number; height: number }>();
    const owed = new Set<number>();
    const rm = {
        createTextureArrayFromBytes: vi.fn((w: number, h: number, _n: number, _bytes: Uint8Array, _f: number, _fi: number, _wr: number, c: number) => {
            const handle = next++;
            content.set(handle, c);
            dimensions.set(handle, { width: w, height: h });
            return handle;
        }),
        getTextureDimensions: (handle: number) => dimensions.get(handle) ?? null,
        texturesAwaitingReupload: () => [...owed].map(h => `${h}|${TextureContent.Composed}|`).join('\n'),
        adoptTextureContent: vi.fn((into: number, from: number) => {
            const size = dimensions.get(from);
            if (!size || !owed.delete(into)) return false;
            dimensions.set(into, size);
            return true;
        }),
        releaseTexture: vi.fn(),
    };
    initResourceManager(rm as unknown as CppResourceManager);
    const assets = Assets.create({ backend: new HttpBackend({ baseUrl: '' }), module: null });
    return { rm, content, owed, assets, app: { wasmModule: null } as unknown as App };
}

afterEach(() => {
    shutdownResourceManager();
    setTextureRecipeDrawer(null);
    device.generation = 0;
    device.status = DeviceStatus.Live;
});

it('reloads a terrain layer selected again after its earlier pack was superseded', async () => {
    const { rm } = engine();
    const lease = () => ownedAssetLease('green.esterrainlayer', 1, { tile: 4, normalStrength: 0, tint: [0, 1, 0] }, () => {});
    let finish!: (value: ReturnType<typeof lease>) => void;
    const slow = new Promise<ReturnType<typeof lease>>(resolve => { finish = resolve; });
    const acquireTyped = vi.fn(async () => lease()).mockImplementationOnce(() => slow);
    const assets = { acquireTyped, sourceIdentity: (ref: string) => ref, onSourceChanged: () => () => {} };
    const request = vi.fn();
    const app = { getResource: () => assets, hasResource: () => true, pipeline: { demand: { request } } } as unknown as App;
    const ground = {
        data: { layers: ['green.esterrainlayer'] }, instance: 1, epoch: 1,
        arrays: [4, 5, 6], packed: '["red.esterrainlayer"]', packing: false,
    };
    const revisions = new ImageRevisions();
    const bound = vi.fn();
    const update = () => refreshGroundLayers(app, ground, revisions, 4, 'terrain', bound);

    const obsolete = update();
    ground.data.layers = ['blue.esterrainlayer'];
    expect(update()).toBeUndefined();
    finish(lease());
    expect(await obsolete).toBe(false);
    expect(ground.packed).toBe('["red.esterrainlayer"]');
    expect(ground.arrays).toEqual([4, 5, 6]);
    expect(rm.createTextureArrayFromBytes).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();

    ground.data.layers = ['green.esterrainlayer'];
    expect(await update()).toBe(true);
    expect(acquireTyped).toHaveBeenCalledTimes(2);
    expect(ground.arrays).toEqual([10, 11, 12]);
    expect(rm.releaseTexture.mock.calls.flat()).toEqual([4, 5, 6]);
    expect(bound).toHaveBeenCalledTimes(1);
    expect(bound).toHaveBeenCalledWith(ground, [4]);
    expect(update()).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);

    ground.data.layers = [];
    expect(update()).toBeUndefined();
    expect(ground.arrays).toEqual([]);
    expect(ground.packed).toBe('');
    expect(rm.releaseTexture.mock.calls.flat()).toEqual([4, 5, 6, 10, 11, 12]);
    expect(bound).toHaveBeenLastCalledWith(ground, []);
    expect(update()).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
    revisions.stop();
});

it('keeps the last complete layer pack while a named texture is unavailable during a reload', async () => {
    const { rm } = engine();
    const texture = 'albedo.png';
    const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAADCAAAAAB3tjpeAAAADklEQVR4nGNgYGhg+A8AAoUBgC71XtkAAAAASUVORK5CYII=', 'base64'));
    const fetchBinary = vi.fn(async () => bytes.buffer);
    let sourceChanged!: (path: string) => void;
    const assets = {
        acquireTyped: async () => ownedAssetLease('ground.esterrainlayer', 1,
            { tile: 4, tint: [1, 1, 1], albedo: texture }, () => {}),
        sourceIdentity: (ref: string) => ref, resolveLoadPath: (ref: string) => ref, fetchBinary,
        catalog: { getBuildPath: (ref: string) => ref },
        onSourceChanged: (listener: (path: string) => void) => { sourceChanged = listener; return () => {}; },
    };
    const app = { getResource: () => assets, hasResource: () => true, wasmModule: null,
        pipeline: { demand: { request: vi.fn() } } } as unknown as App;
    const ground = {
        data: { layers: ['ground.esterrainlayer'] }, instance: 1, epoch: 1, arrays: [],
        packed: '', packing: false,
    };
    const revisions = new ImageRevisions();
    const bound = vi.fn();
    const update = () => refreshGroundLayers(app, ground, revisions, 4, 'terrain', bound);

    expect(await update()).toBe(true);
    const good = ground.arrays;
    fetchBinary.mockRejectedValueOnce(new Error('unavailable during reload'));
    sourceChanged(texture);
    expect(await update()).toBe(false);
    expect(ground.arrays).toBe(good);
    expect(bound).toHaveBeenCalledOnce();
    expect(rm.createTextureArrayFromBytes).toHaveBeenCalledTimes(3);
    expect(update()).toBeUndefined();

    sourceChanged(texture);
    expect(await update()).toBe(true);
    expect(ground.arrays).not.toBe(good);
    expect(rm.releaseTexture.mock.calls.flat()).toEqual(good);
    expect(bound).toHaveBeenCalledTimes(2);

    const lastGood = ground.arrays;
    ground.data.layers = ['replacement.esterrainlayer'];
    fetchBinary.mockRejectedValueOnce(new Error('replacement texture is not ready'));
    expect(await update()).toBe(false);
    expect(ground.arrays).toBe(lastGood);
    expect(ground.packed).toBe('["ground.esterrainlayer"]');
    expect(update()).toBeUndefined();

    sourceChanged(texture);
    expect(await update()).toBe(true);
    expect(ground.packed).toBe('["replacement.esterrainlayer"]');

    const replacement = {
        ...ground, arrays: [], packed: '', completeLayerPack: undefined,
        attemptedLayerPack: undefined, layerSources: undefined,
    };
    fetchBinary.mockRejectedValueOnce(new Error('replacement texture is not ready'));
    expect(await refreshGroundLayers(app, replacement, revisions, 4, 'terrain', bound, true)).toBe(false);
    expect(replacement.packed).toBe('');
    expect(replacement.arrays).toEqual([]);
    revisions.stop();
});

it('repacks after a nested recipe input changes and discards a pack read during another edit', async () => {
    const { rm } = engine();
    const recipe = 'ground.esimage', child = 'bands.esimage', map = 'base.png';
    setTextureRecipeDrawer({
        revision: 'terrain-layer-source-watch-test',
        needs: source => JSON.parse(source) as string[],
        draw: (_source, files) => ({
            width: 1, height: 1, pixels: Uint8Array.of(new Uint8Array(files.get(map)!)[0]!, 0, 0, 255),
        }),
    });
    const encode = (value: string) => new TextEncoder().encode(value).buffer;
    let red = 32;
    let sourceChanged!: (path: string) => void;
    const readMap = vi.fn(async () => Uint8Array.of(red).buffer);
    const assets = {
        acquireTyped: async () => ownedAssetLease('ground.esterrainlayer', 1, { tile: 4, tint: [1, 1, 1], albedo: recipe }, () => {}),
        sourceIdentity: (ref: string) => ref, resolveLoadPath: (ref: string) => ref, catalog: { getBuildPath: (ref: string) => ref },
        fetchBinary: (ref: string) => ref === map ? readMap() : Promise.resolve(encode(JSON.stringify([ref === recipe ? child : map]))),
        onSourceChanged: (listener: (path: string) => void) => { sourceChanged = listener; return () => {}; },
    };
    const app = { getResource: () => assets, hasResource: () => true, wasmModule: null,
        pipeline: { demand: { request: vi.fn() } } } as unknown as App;
    const ground = { data: { layers: ['ground.esterrainlayer'] }, instance: 1, epoch: 1, arrays: [], packed: '', packing: false };
    const revisions = new ImageRevisions();
    const update = () => refreshGroundLayers(app, ground, revisions, 4, 'terrain');
    expect(await update()).toBe(true);
    const initial = ground.arrays;

    let finish!: (bytes: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
    readMap.mockReturnValueOnce(pending);
    sourceChanged(map);
    const obsolete = update();
    expect(obsolete).toBeDefined();
    await vi.waitFor(() => expect(readMap).toHaveBeenCalledTimes(2));
    red = 192;
    sourceChanged(map);
    finish(Uint8Array.of(96).buffer);
    expect(await obsolete).toBe(false);
    expect(ground.arrays).toBe(initial);
    expect(rm.createTextureArrayFromBytes).toHaveBeenCalledTimes(3);

    expect(await update()).toBe(true);
    expect(rm.createTextureArrayFromBytes.mock.calls[3]?.[3][0]).toBe(192);
    expect(update()).toBeUndefined();
    revisions.stop();
});

// The device source reads the generation the mocked renderer reports.
setDeviceGenerationReader(() => device.generation);

describe('terrain layer arrays after a device loss', () => {
    it('retries a refused layer pack once the rebuilt device is live', async () => {
        const { rm } = engine();
        const acquireTyped = vi.fn(async () => ownedAssetLease('ground.esterrainlayer', 1,
            { tile: 4, tint: [0.2, 0.4, 0.1] }, () => {}));
        const assets = { acquireTyped, sourceIdentity: (ref: string) => ref, onSourceChanged: () => () => {} };
        const request = vi.fn();
        const app = { getResource: () => assets, hasResource: () => true, pipeline: { demand: { request } } } as unknown as App;
        const ground = {
            data: { layers: ['ground.esterrainlayer'] }, instance: 1, epoch: 1,
            arrays: [4, 5, 6], packed: '', packing: false,
        };
        const revisions = new ImageRevisions();
        const bound = vi.fn();
        const update = () => refreshGroundLayers(app, ground, revisions, 4, 'terrain', bound);
        rm.createTextureArrayFromBytes.mockReturnValueOnce(0);

        expect(await update()).toBe(false);
        expect(ground.packed).toBe('');
        expect(ground.arrays).toEqual([4, 5, 6]);
        expect(rm.releaseTexture.mock.calls.flat()).toEqual([10, 11]);
        expect(update()).toBeUndefined();
        device.generation++;
        device.status = DeviceStatus.Recovering;
        expect(update()).toBeUndefined();
        expect(acquireTyped).toHaveBeenCalledTimes(1);
        expect(request).not.toHaveBeenCalled();

        device.status = DeviceStatus.Live;
        expect(await update()).toBe(true);
        expect(ground.arrays).toEqual([12, 13, 14]);
        expect(bound).toHaveBeenCalledOnce();
        expect(request).toHaveBeenCalledOnce();
        device.generation++;
        expect(update()).toBeUndefined();
        expect(acquireTyped).toHaveBeenCalledTimes(2);
        revisions.stop();
    });

    it('are made as content their creator composes, not bytes the device keeps', () => {
        const { content, app } = engine();
        const handles = createLayerArrays(app, packed(), ['albedo', 'normal', 'mask'], async () => packed())!;
        expect(handles.map((h) => content.get(h))).toEqual([TextureContent.Composed, TextureContent.Composed, TextureContent.Composed]);
    });

    it('are packed again once for all three and moved behind the handles they had, at every loss', async () => {
        const { rm, content, owed, assets, app } = engine();
        const repack = vi.fn(async () => packed());
        const handles = createLayerArrays(app, packed(), ['albedo', 'normal', 'mask'], repack)!;

        for (const loss of [1, 2]) {
            rm.adoptTextureContent.mockClear();
            for (const h of handles) owed.add(h);
            expect(await assets.reuploadTexturesAfterDeviceLoss()).toBe(3);
            expect(repack).toHaveBeenCalledTimes(loss);
            expect(rm.adoptTextureContent.mock.calls.map(([into]) => into)).toEqual(handles);
            for (const [, fresh] of rm.adoptTextureContent.mock.calls) {
                expect(content.get(fresh)).toBe(TextureContent.Transient);
                expect(rm.releaseTexture).toHaveBeenCalledWith(fresh);
            }
        }
    });

    it('restores existing layer handles at the repacked size when source images change dimensions', async () => {
        const { rm, owed, assets, app } = engine();
        const repack = vi.fn().mockResolvedValueOnce(packed(4)).mockResolvedValueOnce(packed(2));
        const handles = createLayerArrays(app, packed(2), ['albedo', 'normal', 'mask'], repack)!;
        const sizes = (size: number) => handles.map(() => ({ width: size, height: size }));
        expect(handles.map(getTextureDimensions)).toEqual(sizes(2));

        for (const size of [4, 2]) {
            rm.createTextureArrayFromBytes.mockClear();
            rm.adoptTextureContent.mockClear();
            for (const handle of handles) owed.add(handle);
            expect(await assets.reuploadTexturesAfterDeviceLoss()).toBe(3);
            expect(rm.createTextureArrayFromBytes.mock.calls.map(([w, h, n, bytes]) => [w, h, n, bytes.length]))
                .toEqual(Array.from({ length: 3 }, () => [size, size, 1, size * size * 4]));
            expect(rm.adoptTextureContent.mock.calls.map(([into]) => into)).toEqual(handles);
            expect(handles.map(getTextureDimensions)).toEqual(sizes(size));
        }
        expect(repack).toHaveBeenCalledTimes(2);
    });

    it('retries an individual failed array with a fresh pack on every recovery pass', async () => {
        const { rm, owed, assets, app } = engine();
        let normalPixel = 16;
        const repack = vi.fn(async () => {
            const data = packed();
            data.normal[0]!.fill(normalPixel);
            return data;
        });
        const handles = createLayerArrays(app, packed(), ['albedo', 'normal', 'mask'], repack)!;
        const normal = handles[1]!;
        handles.forEach(h => owed.add(h));
        rm.adoptTextureContent.mockImplementation((into) => into !== normal && owed.delete(into));
        expect(await assets.reuploadTexturesAfterDeviceLoss()).toBe(2);
        expect(repack).toHaveBeenCalledTimes(1);
        expect([...owed]).toEqual([normal]);

        expect(await assets.reuploadTexturesAfterDeviceLoss()).toBe(0);
        expect(repack).toHaveBeenCalledTimes(2);
        normalPixel = 128;
        rm.adoptTextureContent.mockImplementation((into) => owed.delete(into));
        expect(await assets.reuploadTexturesAfterDeviceLoss()).toBe(1);
        expect(repack).toHaveBeenCalledTimes(3);
        expect(rm.createTextureArrayFromBytes.mock.lastCall?.[3][0]).toBe(128);
    });

    it('discards a completed pack when the terrain was released during recovery', async () => {
        const { rm, owed, assets, app } = engine();
        const handles = createLayerArrays(app, packed(), ['albedo'], async () => packed())!;
        owed.add(handles[0]!);
        const restoring = assets.reuploadTexturesAfterDeviceLoss();
        releaseLayerArrays(handles);
        expect(await restoring).toBe(0);
        expect(rm.createTextureArrayFromBytes).toHaveBeenCalledTimes(1);
        expect(rm.adoptTextureContent).not.toHaveBeenCalled();
    });

    it('take their refills with them when released', () => {
        const { app } = engine();
        const handles = createLayerArrays(app, packed(), ['albedo', 'normal'], async () => packed())!;
        releaseLayerArrays(handles);
        expect(handles.map((h) => textureRefill(h))).toEqual([undefined, undefined]);
    });
});

// The device source reads the generation the mocked renderer reports.
setDeviceGenerationReader(() => device.generation);
