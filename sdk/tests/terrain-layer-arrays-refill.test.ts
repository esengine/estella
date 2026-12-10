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
import { TextureContent, type CppResourceManager } from '../src/wasm';
import { initResourceManager, shutdownResourceManager, textureRefill } from '../src/wasm/resourceManager';
import { createLayerArrays, ImageRevisions, refreshGroundLayers, releaseLayerArrays } from '../src/terrain/layerArrays';
import type { PackedLayers } from '../src/terrain/layers';

const layer = (): Uint8Array => new Uint8Array(2 * 2 * 4);
const packed = (): PackedLayers => ({ size: 2, albedo: [layer()], normal: [layer()], mask: [layer()], tiles: [4], heightBlends: [-1] });

function engine() {
    let next = 10;
    const content = new Map<number, number>();
    const owed = new Set<number>();
    const rm = {
        createTextureArrayFromBytes: vi.fn((_w: number, _h: number, _n: number, _bytes: Uint8Array, _f: number, _fi: number, _wr: number, c: number) => {
            const handle = next++;
            content.set(handle, c);
            return handle;
        }),
        texturesAwaitingReupload: () => [...owed].map(h => `${h}|${TextureContent.Composed}|`).join('\n'),
        adoptTextureContent: vi.fn((into: number, _from: number) => owed.delete(into)),
        releaseTexture: vi.fn(),
    };
    initResourceManager(rm as unknown as CppResourceManager);
    const assets = Assets.create({ backend: new HttpBackend({ baseUrl: '' }), module: null });
    return { rm, content, owed, assets, app: { wasmModule: null } as unknown as App };
}

afterEach(() => shutdownResourceManager());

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

describe('terrain layer arrays after a device loss', () => {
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
