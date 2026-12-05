// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, expect, it, vi } from 'vitest';
import { Assets } from '../src/asset/Assets';
import { HttpBackend } from '../src/asset/Backend';
import { encodeMesh, decodeMesh } from '../src/asset/meshFormat';
import { builtinMeshTemplate } from '../src/asset/builtinMeshes';
import { MeshAssetLoader } from '../src/asset/loaders/MeshAssetLoader';
import type { MeshResult } from '../src/asset/loaders/MeshAssetLoader';
import type { CppResourceManager } from '../src/wasm';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';

afterEach(() => { shutdownResourceManager(); vi.restoreAllMocks(); });

function realm(baseUrl: string) {
    const assets = Assets.create({ module: null, backend: new HttpBackend({ baseUrl }) });
    return { assets, loader: assets.getLoader('mesh') as MeshAssetLoader };
}

it('rebuilds files and runtime geometry from their owner when another loader drives recovery', async () => {
    const owed = [11, 12, 13];
    initResourceManager({ meshesAwaitingRemat: () => owed.join(',') } as CppResourceManager);
    const a = realm('/a'), b = realm('/b'), driver = realm('/driver');
    const mesh = builtinMeshTemplate('builtin:cube')!.build();
    vi.spyOn(a.loader, 'load').mockResolvedValue({ handle: 11 });
    vi.spyOn(b.loader, 'load').mockResolvedValue({ handle: 12 });
    const bytes = Uint8Array.from(encodeMesh(mesh));
    const fromFile = decodeMesh(bytes);
    const aRead = vi.spyOn(a.assets.backend, 'fetchBinary').mockResolvedValue(bytes.buffer);
    const bRead = vi.spyOn(b.assets.backend, 'fetchBinary').mockResolvedValue(bytes.buffer);
    const aUpload = vi.spyOn(a.loader, 'uploadData').mockImplementation((_mesh, target) => target || 13);
    const bUpload = vi.spyOn(b.loader, 'uploadData').mockImplementation((_mesh, target) => target || 0);
    const first = await a.assets.acquireTyped<MeshResult>('mesh', 'shared.esmesh');
    const second = await b.assets.acquireTyped<MeshResult>('mesh', 'shared.esmesh');
    const built = a.assets.createMesh(mesh);
    expect(built).toBe(13);
    try {
        expect(await driver.assets.rematerializeMeshesAfterDeviceLoss()).toBe(3);
        expect(aRead).toHaveBeenCalledWith('/a/shared.esmesh');
        expect(bRead).toHaveBeenCalledWith('/b/shared.esmesh');
        expect(aUpload).toHaveBeenCalledWith(fromFile, first.value.handle);
        expect(bUpload).toHaveBeenCalledWith(fromFile, second.value.handle);
        expect(aUpload).toHaveBeenCalledWith(mesh, built);
        first.release();
        a.assets.releaseBuiltMesh(built);
        b.assets.releaseAll();
        expect(await driver.assets.rematerializeMeshesAfterDeviceLoss()).toBe(0);
        expect(aRead).toHaveBeenCalledTimes(1);
        expect(bRead).toHaveBeenCalledTimes(1);
    } finally { a.assets.releaseAll(); b.assets.releaseAll(); driver.assets.releaseAll(); }
});

it.each(['release', 'invalidate', 'teardown'])('discards a pending mesh replay after %s', async change => {
    initResourceManager({ meshesAwaitingRemat: () => '7' } as CppResourceManager);
    const a = realm('/a'), driver = realm('/driver');
    const mesh = builtinMeshTemplate('builtin:cube')!.build();
    vi.spyOn(a.loader, 'load').mockResolvedValue({ handle: 7 });
    const lease = await a.assets.acquireTyped('mesh', 'held.esmesh');
    let resume!: (value: typeof mesh) => void;
    const pending = new Promise<typeof mesh>(resolve => { resume = resolve; });
    const read = vi.spyOn(a.loader, 'readSource').mockReturnValue(pending);
    const upload = vi.spyOn(a.loader, 'uploadData');
    const recovering = driver.assets.rematerializeMeshesAfterDeviceLoss();
    const concurrent = a.assets.rematerializeMeshesAfterDeviceLoss();
    try {
        await Promise.resolve();
        expect(read).toHaveBeenCalledOnce();
        if (change === 'invalidate') a.assets.invalidate('held.esmesh');
        else if (change === 'teardown') a.assets.releaseAll();
        else lease.release();
        resume(mesh);
        expect(await Promise.all([recovering, concurrent])).toEqual([0, 0]);
        expect(upload).not.toHaveBeenCalled();
    } finally { resume(mesh); await Promise.all([recovering, concurrent]); a.assets.releaseAll(); driver.assets.releaseAll(); }
});

it('shares a reentrant restore and retries the source after a failed read', async () => {
    initResourceManager({ meshesAwaitingRemat: () => '7' } as CppResourceManager);
    const a = realm('/a'), driver = realm('/driver');
    const mesh = builtinMeshTemplate('builtin:cube')!.build();
    vi.spyOn(a.loader, 'load').mockResolvedValue({ handle: 7 });
    const lease = await a.assets.acquireTyped('mesh', 'retry.esmesh');
    let nested: Promise<number> | undefined;
    const read = vi.spyOn(a.loader, 'readSource').mockResolvedValue(mesh).mockImplementationOnce(async () => {
        nested = driver.assets.rematerializeMeshesAfterDeviceLoss();
        throw new Error('offline');
    });
    const upload = vi.spyOn(a.loader, 'uploadData').mockReturnValue(7);
    try {
        expect(await driver.assets.rematerializeMeshesAfterDeviceLoss()).toBe(0);
        expect(await nested).toBe(0);
        expect(read).toHaveBeenCalledOnce();
        expect(await driver.assets.rematerializeMeshesAfterDeviceLoss()).toBe(1);
        expect(upload).toHaveBeenCalledOnce();
    } finally { lease.release(); a.assets.releaseAll(); }
});

it('uses the producing mesh loader after a registration changes during a read', async () => {
    initResourceManager({ meshesAwaitingRemat: () => '7' } as CppResourceManager);
    const a = realm('/a'), driver = realm('/driver');
    const replacement = new MeshAssetLoader(() => null);
    const geometry = builtinMeshTemplate('builtin:cube')!.build();
    let entered!: () => void, finish!: (mesh: MeshResult) => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<MeshResult>(resolve => { finish = resolve; });
    vi.spyOn(a.loader, 'load').mockImplementation(() => { entered(); return pending; });
    const read = vi.spyOn(a.loader, 'readSource').mockResolvedValue(geometry);
    const upload = vi.spyOn(a.loader, 'uploadData').mockReturnValue(7);
    const unload = vi.spyOn(a.loader, 'unload').mockImplementation(() => {});
    const otherRead = vi.spyOn(replacement, 'readSource').mockResolvedValue(geometry);
    const otherUnload = vi.spyOn(replacement, 'unload').mockImplementation(() => {});
    const acquiring = a.assets.acquireTyped<MeshResult>('mesh', 'held.esmesh');
    await started;
    a.assets.register(replacement);
    finish({ handle: 7 });
    const held = await acquiring;
    try {
        expect(await a.assets.readMeshData(held.value.handle)).toBe(geometry);
        expect(await driver.assets.rematerializeMeshesAfterDeviceLoss()).toBe(1);
        expect(read).toHaveBeenCalledTimes(2);
        expect(upload).toHaveBeenCalledWith(geometry, 7);
        expect(otherRead).not.toHaveBeenCalled();
        held.release();
        expect(unload).toHaveBeenCalledOnce();
        expect(otherUnload).not.toHaveBeenCalled();
    } finally { a.assets.releaseAll(); driver.assets.releaseAll(); }
});

it('finishes releasing the other built meshes when one native release fails', async () => {
    initResourceManager({ meshesAwaitingRemat: () => '1,2' } as CppResourceManager);
    const a = realm('/a');
    const mesh = builtinMeshTemplate('builtin:cube')!.build();
    vi.spyOn(a.loader, 'uploadData').mockReturnValueOnce(1).mockReturnValueOnce(2);
    a.assets.createMesh(mesh); a.assets.createMesh(mesh);
    const release = vi.spyOn(a.loader, 'releaseData').mockImplementationOnce(() => {
        expect(() => a.assets.createMesh(mesh)).toThrow(/released/);
        throw new Error('native release');
    }).mockImplementation(() => {});
    expect(() => a.assets.releaseAll()).toThrow('native release');
    expect(release.mock.calls).toEqual([[1], [2]]);
    expect(await a.assets.rematerializeMeshesAfterDeviceLoss()).toBe(0);
});

it('attributes an asynchronous mesh load to the device that started it', async () => {
    const firstPool = { meshesAwaitingRemat: () => '7' } as CppResourceManager;
    const secondPool = { meshesAwaitingRemat: () => '7' } as CppResourceManager;
    initResourceManager(firstPool);
    const a = realm('/a'), driver = realm('/driver');
    let publish!: (result: MeshResult) => void, signal!: () => void;
    const started = new Promise<void>(resolve => { signal = resolve; });
    vi.spyOn(a.loader, 'load').mockImplementation(() => {
        signal();
        return new Promise(resolve => { publish = resolve; });
    });
    const restore = vi.spyOn(a.loader, 'rematerialize').mockResolvedValue(true);
    try {
        const loading = a.assets.acquireTyped('mesh', 'actor.esmesh');
        await started;
        initResourceManager(secondPool);
        publish({ handle: 7 });
        const mesh = await loading;
        expect(await driver.assets.rematerializeMeshesAfterDeviceLoss()).toBe(0);
        initResourceManager(firstPool);
        expect(await driver.assets.rematerializeMeshesAfterDeviceLoss()).toBe(1);
        expect(restore).toHaveBeenCalledOnce();
        mesh.release();
    } finally { a.assets.releaseAll(); driver.assets.releaseAll(); }
});

it('keeps the same numeric handle isolated between two resource managers', async () => {
    const pool = () => ({ meshesAwaitingRemat: () => '7' }) as CppResourceManager;
    const firstPool = pool(), secondPool = pool();
    const mesh = builtinMeshTemplate('builtin:cube')!.build();
    initResourceManager(firstPool);
    const a = realm('/a');
    vi.spyOn(a.loader, 'uploadData').mockReturnValue(7);
    a.assets.createMesh(mesh);
    initResourceManager(secondPool);
    const b = realm('/b');
    const upload = vi.spyOn(b.loader, 'uploadData').mockReturnValue(7);
    b.assets.createMesh(mesh);
    a.assets.releaseAll();
    try {
        expect(await realm('/driver').assets.rematerializeMeshesAfterDeviceLoss()).toBe(1);
        expect(upload).toHaveBeenCalledWith(mesh, 7);
    } finally { b.assets.releaseAll(); }
});

it('stops replaying an old mesh ledger when its renderer is replaced during a file read', async () => {
    const firstPool = { meshesAwaitingRemat: () => '7,8' } as CppResourceManager;
    const secondPool = { meshesAwaitingRemat: () => '7' } as CppResourceManager;
    initResourceManager(firstPool);
    const old = realm('/old'), driver = realm('/driver');
    const mesh = builtinMeshTemplate('builtin:cube')!.build();
    vi.spyOn(old.loader, 'load').mockResolvedValue({ handle: 7 });
    const oldUpload = vi.spyOn(old.loader, 'uploadData').mockImplementation((_mesh, target) => target || 8);
    const lease = await old.assets.acquireTyped('mesh', 'held.esmesh');
    old.assets.createMesh(mesh);
    oldUpload.mockClear();

    let finish!: (data: typeof mesh) => void;
    const read = vi.spyOn(old.loader, 'readSource').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const recovering = driver.assets.rematerializeMeshesAfterDeviceLoss();
    await Promise.resolve();
    expect(read).toHaveBeenCalledOnce();

    initResourceManager(secondPool);
    const current = realm('/current');
    const currentUpload = vi.spyOn(current.loader, 'uploadData').mockImplementation(() => 7);
    current.assets.createMesh(mesh);
    currentUpload.mockClear();
    finish(mesh);
    try {
        expect(await recovering).toBe(0);
        expect(oldUpload).not.toHaveBeenCalled();
        expect(currentUpload).not.toHaveBeenCalled();
        expect(await driver.assets.rematerializeMeshesAfterDeviceLoss()).toBe(1);
        expect(currentUpload).toHaveBeenCalledWith(mesh, 7);
    } finally {
        current.assets.releaseAll();
        initResourceManager(firstPool);
        lease.release();
        old.assets.releaseAll();
    }
});
