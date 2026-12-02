// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  An automatic label that scaled into SDF goes back to bitmaps only when the engine says its scale settled.
 *
 *        A pop-in scaling 0.8 -> 1.05 -> 1 passes 1:1 mid-animation. Switching pipelines there rasterizes every glyph again on that frame,
 *        which with an outline is a visible hitch (#249). The engine owns the wait (retainedTextAutoKindStale, test_retained_text.cpp);
 *        what is pinned here is that a layout for any other reason keeps the label SDF until the engine reports it.
 */
import { expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Transform } from '../src/ecs/component';
import { RenderPipeline } from '../src/render/renderPipeline';
import { Text } from '../src/ui/core/text';
import { TextPlugin } from '../src/ui/text/plugin';
import { RuntimeConfig } from '../src/defaults';
import { SdfTextRenderer } from '../src/ui/text/text-renderer';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';
import { createMockModule } from './mocks/wasm';

vi.mock('../src/platform', async (original) => ({
    ...await original<typeof import('../src/platform')>(),
    platformDevicePixelRatio: () => 1,
    platformHasGlyphRasterizer: () => false,
    platformCreateCanvas: (width: number, height: number) => ({ width, height, getContext: () => null }),
}));

it('keeps a label that scaled into SDF there until the engine reports its scale settled', async () => {
    const core = createMockModule(), registry = core.getRegistry();
    const heap = new Uint8Array(4096);
    let stale: number[] = [];
    Object.assign(core, {
        HEAPU8: heap, _malloc: () => 8, _free: () => {},
        renderer_retainedTextBeginInWorld: vi.fn(), renderer_retainedTextBatchInWorld: vi.fn(),
        renderer_retainedTextClearInWorld: vi.fn(), renderer_setRetainedTextCollectedInWorld: vi.fn(),
        renderer_retainedTextStale: (_registry: unknown, ptr: number) => {
            const ids = new Uint32Array(heap.buffer, ptr, stale.length);
            ids.set(stale);
            const count = stale.length;
            stale = [];
            return count;
        },
        renderer_retainedTextSubmit: vi.fn(),
        renderer_setTextBitmapSettle: vi.fn(),
        ui_isScreenDomain: () => false,
    });
    const retain = vi.spyOn(SdfTextRenderer.prototype, 'retain').mockReturnValue(12);
    const drawnSdf = (): boolean => retain.mock.calls.at(-1)![9] as boolean;
    const app = App.new();
    try {
        initResourceManager(core.getResourceManager());
        app.connectCpp(registry, core);
        app.setPipeline(new RenderPipeline());
        app.addPlugin(new TextPlugin());
        const entity = app.world.spawn();
        const scaled = (s: number) => app.world.insert(entity, Transform, { worldScale: { x: s, y: s, z: 1 } });
        scaled(0.8);
        app.world.insert(entity, Text, { content: 'Victory!' });
        await app.tick(1 / 60);
        expect(retain).toHaveBeenCalledTimes(1);
        expect(drawnSdf()).toBe(true);

        // Back at 1:1 mid-animation, and the text changes: laid out again, still SDF.
        scaled(1);
        app.world.insert(entity, Text, { content: 'Victory!!' });
        await app.tick(1 / 60);
        expect(retain).toHaveBeenCalledTimes(2);
        expect(drawnSdf()).toBe(true);

        // The engine says the scale settled: now bitmaps.
        stale = [entity as number];
        await app.tick(1 / 60);
        expect(retain).toHaveBeenCalledTimes(3);
        expect(drawnSdf()).toBe(false);
    } finally {
        app.quit({ keepRenderer: true });
        shutdownResourceManager();
        retain.mockRestore();
    }
});

it("hands the project's settle wait to the engine before asking it which labels are stale, and again only when it changes", async () => {
    const core = createMockModule(), registry = core.getRegistry();
    const settle = vi.fn();
    Object.assign(core, {
        HEAPU8: new Uint8Array(4096), _malloc: () => 8, _free: () => {},
        renderer_retainedTextBeginInWorld: vi.fn(), renderer_retainedTextBatchInWorld: vi.fn(),
        renderer_retainedTextClearInWorld: vi.fn(), renderer_setRetainedTextCollectedInWorld: vi.fn(),
        renderer_retainedTextStale: () => 0, renderer_retainedTextSubmit: vi.fn(),
        renderer_setTextBitmapSettle: settle,
        ui_isScreenDomain: () => false,
    });
    const retain = vi.spyOn(SdfTextRenderer.prototype, 'retain').mockReturnValue(12);
    const app = App.new();
    const before = RuntimeConfig.textBitmapSettle;
    try {
        initResourceManager(core.getResourceManager());
        app.connectCpp(registry, core);
        app.setPipeline(new RenderPipeline());
        app.addPlugin(new TextPlugin());
        const entity = app.world.spawn();
        app.world.insert(entity, Transform);
        app.world.insert(entity, Text, { content: 'Ready' });
        RuntimeConfig.textBitmapSettle = 1.5;
        await app.tick(1 / 60);
        await app.tick(1 / 60);
        expect(settle.mock.calls).toEqual([[1.5]]);
        RuntimeConfig.textBitmapSettle = 0;
        await app.tick(1 / 60);
        expect(settle.mock.calls).toEqual([[1.5], [0]]);
    } finally {
        RuntimeConfig.textBitmapSettle = before;
        app.quit({ keepRenderer: true });
        shutdownResourceManager();
        retain.mockRestore();
    }
});
