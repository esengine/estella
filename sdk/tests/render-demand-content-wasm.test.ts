// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
//
// Render-on-demand asks the engine what was written since the frame on screen, so a game's own writes draw with no request.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { Sprite, Transform, type SpriteData } from '../src/ecs/component';
import { DrawnContent } from '../src/render/renderDemand';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import { getResourceManager, initResourceManager } from '../src/wasm/resourceManager';
import type { CppResourceManager } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

describe.skipIf(!HAS_WASM)('what was written since the frame on screen', () => {
    let engine: ESEngineModule;
    let registry: CppRegistry;
    let app: App;
    let drawn: DrawnContent;
    beforeAll(async () => { engine = await loadWasmModule(); });
    beforeEach(() => {
        setDefaultContext(new AppContext());
        registry = new engine.Registry();
        app = App.new();
        app.connectCpp(registry, engine);
        drawn = new DrawnContent();
    });
    afterEach(() => {
        app.world.disconnectCpp();
        registry.delete();
    });

    it('a first look, and a look at another world, are changes', () => {
        expect(drawn.changed(registry, 0)).toBe(true);
        drawn.take(registry, 0);
        expect(drawn.changed(registry, 0)).toBe(false);
        const other = new engine.Registry();
        expect(drawn.changed(other, 0)).toBe(true);
        other.delete();
    });

    it('a script setting a colour is seen until the next frame is drawn, and a read is not', () => {
        const entity = app.world.spawn();
        app.world.insert(entity, Transform);
        app.world.insert(entity, Sprite);
        drawn.take(registry, 0);
        app.world.get(entity, Sprite);
        expect(drawn.changed(registry, 0)).toBe(false);
        app.world.update(entity, Sprite, (s: SpriteData) => { s.color.r = 0.25; });
        expect(drawn.changed(registry, 0)).toBe(true);
        expect(drawn.changed(registry, 0)).toBe(true);
        drawn.take(registry, 0);
        expect(drawn.changed(registry, 0)).toBe(false);
    });

    it('a removed component and a despawned entity are seen', () => {
        const entity = app.world.spawn();
        app.world.insert(entity, Transform);
        app.world.insert(entity, Sprite);
        drawn.take(registry, 0);
        app.world.remove(entity, Sprite);
        expect(drawn.changed(registry, 0)).toBe(true);
        app.world.insert(entity, Sprite);
        drawn.take(registry, 0);
        app.world.despawn(entity);
        expect(drawn.changed(registry, 0)).toBe(true);
    });

    it('a frame that drew by the clock is stale once the clock moves, and one that did not is not', () => {
        const before = getResourceManager();
        let reads = 0;
        initResourceManager({ getClockReads: () => reads } as unknown as CppResourceManager);
        try {
            drawn.begin();
            ++reads;
            drawn.take(registry, 1);
            expect(drawn.changed(registry, 1)).toBe(false);  // a paused game holds the clock, and the picture with it
            expect(drawn.changed(registry, 1.016)).toBe(true);
            drawn.begin();
            drawn.take(registry, 2);
            expect(drawn.changed(registry, 3)).toBe(false);
        } finally {
            if (before) initResourceManager(before);
        }
    });
});
