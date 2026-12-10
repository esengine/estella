// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawPreview, renderMeshPreview, renderMeshSetPreview, type PreviewCore } from '../src/render/assetPreview';
import { aimPreviewWorld, framePreview, renderPreviewWorld } from '../src/app/previewApp';
import type { App } from '../src/app/app';
import { Material, initMaterialAPI, shutdownMaterialAPI } from '../src/render/material';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';
afterEach(() => { shutdownMaterialAPI(); vi.unstubAllGlobals(); });
const core = () => ({ HEAPU8: new Uint8Array(8), renderer_pollPreviewReadback: () => 1,
    renderer_getPreviewSize: () => 4, renderer_getPreviewWidth: () => 1,
    renderer_getPreviewHeight: () => 1, renderer_getPreviewPtr: () => 4 } as unknown as PreviewCore);
const imageData = () => vi.stubGlobal('ImageData', class {
    constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
});

it.skipIf(!HAS_WASM)('reports a rejected preview submission at the core boundary', async () => {
    const module = await loadWasmModule();
    expect(module.renderer_renderMeshPreview(1, 1, 1)).toBe(false);
    expect(module.renderer_renderMaterialPreview(1, 1, 1, 0, 0)).toBe(false);
});

it('skips a previous frame when asset or scene submission is rejected', async () => {
    imageData();
    const m = {
        ...core(), HEAPU8: new Uint8Array(256),
        renderer_pollPreviewReadback: vi.fn(() => 1),
        renderer_renderMaterialPreview: vi.fn(() => false),
        renderer_renderMeshPreview: vi.fn(() => false),
        renderer_renderMeshSetPreview: vi.fn(() => false),
        renderer_renderRegistryPreview: vi.fn(() => false),
        _malloc: vi.fn(() => 32), _free: vi.fn(),
    };
    const app = { wasmModule: m, world: { getCppRegistry: () => ({}) } } as unknown as App;
    const framing = { world: new Float32Array(16), screen: null };
    expect(await renderMeshPreview(m, 1, 1, 1)).toBeNull();
    expect(await renderMeshSetPreview(m, [{ mesh: 1, material: 0 }], 1, 1)).toBeNull();
    expect(await renderPreviewWorld(app, framing, 1, 1)).toBeNull();
    expect(m.renderer_pollPreviewReadback).not.toHaveBeenCalled();
    m.renderer_renderMeshPreview.mockReturnValueOnce(true);
    expect((await renderMeshPreview(m, 1, 1, 1))?.width).toBe(1);
    expect(m.renderer_pollPreviewReadback).toHaveBeenCalledOnce();
});

it('rejects invalid preview dimensions before touching the scene or the shared renderer', async () => {
    imageData();
    const m = {
        ...core(), HEAPU8: new Uint8Array(256),
        renderer_renderMaterialPreview: vi.fn(),
        renderer_renderMeshPreview: vi.fn(),
        renderer_renderMeshSetPreview: vi.fn(),
        renderer_renderRegistryPreview: vi.fn(),
        material_define: vi.fn(), material_setUniform: vi.fn(), material_setTexture: vi.fn(), material_undefine: vi.fn(),
        _malloc: vi.fn(() => 16), _free: vi.fn(),
    };
    initMaterialAPI(m as never);
    const material = Material.create({ shader: 1 });
    const app = {
        wasmModule: m,
        world: { getCppRegistry: vi.fn(() => ({})), getWasmModule: () => m },
        getResource: vi.fn(),
    } as unknown as App;
    const framing = { world: new Float32Array(16), screen: null };
    for (const [w, h] of [[0, 8], [8, -1], [NaN, 8], [8, Infinity], [1.5, 8], [2 ** 32 + 1, 1], [2 ** 16, 2 ** 16]] as const) {
        expect(await renderMeshPreview(m, 1, w, h)).toBeNull();
        expect(await renderMeshSetPreview(m, [{ mesh: 1, material: 0 }], w, h)).toBeNull();
        expect(await Material.renderPreview(material, w, h)).toBeNull();
        expect(await renderPreviewWorld(app, framing, w, h)).toBeNull();
        expect(framePreview(app, [], w, h)).toBeNull();
        aimPreviewWorld(app, framing, w, h);
    }
    expect(m.renderer_renderMeshPreview).not.toHaveBeenCalled();
    expect(m.renderer_renderMeshSetPreview).not.toHaveBeenCalled();
    expect(m.renderer_renderMaterialPreview).not.toHaveBeenCalled();
    expect(m.renderer_renderRegistryPreview).not.toHaveBeenCalled();
    expect(m._malloc).not.toHaveBeenCalled();
    expect(app.world.getCppRegistry).not.toHaveBeenCalled();
    expect(app.getResource).not.toHaveBeenCalled();
});
describe('shared preview readback ownership', () => {
    it('discards incompatible readback metadata and leaves the next request usable', async () => {
        imageData();
        const heap = new Uint8Array(24).subarray(8, 16);
        const m = { ...core(), HEAPU8: heap };
        const size = vi.spyOn(m, 'renderer_getPreviewSize');
        const width = vi.spyOn(m, 'renderer_getPreviewWidth');
        const ptr = vi.spyOn(m, 'renderer_getPreviewPtr');

        size.mockReturnValueOnce(5);
        expect(await drawPreview(m, () => {})).toBeNull();
        width.mockReturnValueOnce(1.5);
        expect(await drawPreview(m, () => {})).toBeNull();
        ptr.mockReturnValueOnce(0);
        expect(await drawPreview(m, () => {})).toBeNull();
        ptr.mockReturnValueOnce(5);
        expect(await drawPreview(m, () => {})).toBeNull();

        ptr.mockReturnValueOnce(4);
        const image = await drawPreview(m, () => { heap.set([1, 2, 3, 4], 4); });
        expect(Array.from(image!.data)).toEqual([1, 2, 3, 4]);
    });

    it('copies each result before a concurrent request overwrites the core buffer', async () => {
        imageData(); const m = core();
        const images = await Promise.all([11, 22, 33].map(value => drawPreview(m, () => m.HEAPU8.fill(value))));
        expect(images.map(image => image!.data[0])).toEqual([11, 22, 33]);
    });
    it('does not poison subsequent requests after a draw throws', async () => {
        imageData(); const m = core();
        const bad = drawPreview(m, () => { throw Error('draw rejected'); });
        const next = drawPreview(m, () => m.HEAPU8.fill(44));
        await expect(bad).rejects.toThrow('draw rejected');
        expect((await next)!.data[0]).toBe(44);
    });
    it('allows another core to finish while the first core still owes a readback', async () => {
        imageData(); const first = core(), second = core(); let ready = false;
        first.renderer_pollPreviewReadback = () => ready ? 1 : 0;
        const pending = drawPreview(first, () => first.HEAPU8.fill(55));
        try {
            const image = await Promise.race([drawPreview(second, () => second.HEAPU8.fill(66)),
                new Promise<never>((_, reject) => setTimeout(() => reject(Error('independent core blocked')), 100))]);
            expect(image!.data[0]).toBe(66);
        } finally { ready = true; await pending; }
    });
    it('skips canceled submissions and pixel copies while draining the active readback', async () => {
        imageData();
        const m = core();
        const active = new AbortController(), queued = new AbortController();
        let ready = false;
        m.renderer_pollPreviewReadback = () => ready ? 1 : 0;
        const getPixels = vi.spyOn(m, 'renderer_getPreviewPtr');
        const submitActive = vi.fn(), submitQueued = vi.fn();
        const first = drawPreview(m, submitActive, active.signal);
        await Promise.resolve();
        expect(submitActive).toHaveBeenCalledOnce();
        const obsolete = drawPreview(m, submitQueued, queued.signal);
        active.abort(); queued.abort();
        const submitNext = vi.fn(() => m.HEAPU8.fill(77));
        const next = drawPreview(m, submitNext);
        await Promise.resolve();
        const overlap = submitNext.mock.calls.length;
        ready = true;
        expect(overlap).toBe(0);
        expect(await first).toBeNull();
        expect(await obsolete).toBeNull();
        expect(submitQueued).not.toHaveBeenCalled();
        expect((await next)!.data[0]).toBe(77);
        expect(getPixels).toHaveBeenCalledOnce();
    });
});

describe('a preview whose programs are still compiling', () => {
    it('is taken again each frame until nothing is left out, rather than answered with the parts missing', async () => {
        imageData();
        const waiting = [3, 1, 0];
        const m = {
            ...core(), HEAPU8: new Uint8Array(256),
            renderer_renderMaterialPreview: vi.fn(), renderer_renderMeshPreview: vi.fn(() => true),
            renderer_getPreviewWaitingForPrograms: vi.fn(() => waiting.shift() ?? 0),
        };
        expect((await renderMeshPreview(m, 1, 1, 1))?.width).toBe(1);
        expect(m.renderer_renderMeshPreview).toHaveBeenCalledTimes(3);
        expect(m.renderer_getPreviewWaitingForPrograms).toHaveBeenCalledTimes(3);
    });

    it('is answered as it is once a program has compiled for longer than any should, rather than never', async () => {
        imageData();
        let now = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => (now += 4_000));
        const m = {
            ...core(), HEAPU8: new Uint8Array(256),
            renderer_renderMaterialPreview: vi.fn(), renderer_renderMeshPreview: vi.fn(() => true),
            renderer_getPreviewWaitingForPrograms: vi.fn(() => 2),
        };
        expect((await renderMeshPreview(m, 1, 1, 1))?.width).toBe(1);
        expect(m.renderer_renderMeshPreview.mock.calls.length).toBeLessThan(10);
        vi.restoreAllMocks();
    });

    it('is drawn once by a core that cannot say', async () => {
        imageData();
        const m = { ...core(), HEAPU8: new Uint8Array(256), renderer_renderMaterialPreview: vi.fn(), renderer_renderMeshPreview: vi.fn(() => true) };
        expect((await renderMeshPreview(m, 1, 1, 1))?.width).toBe(1);
        expect(m.renderer_renderMeshPreview).toHaveBeenCalledOnce();
    });
});
