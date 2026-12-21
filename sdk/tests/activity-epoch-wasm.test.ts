// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
//
// The activity epoch is read out of the core's heap: a change the World was not told of is seen, before and after the heap grows.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { Transform } from '../src/ecs/component';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

describe.skipIf(!HAS_WASM)('the core activity epoch read from the heap', () => {
    let engine: ESEngineModule;
    let registry: CppRegistry;
    let app: App;
    beforeAll(async () => { engine = await loadWasmModule(); });
    beforeEach(() => {
        setDefaultContext(new AppContext());
        registry = new engine.Registry();
        app = App.new();
        app.connectCpp(registry, engine);
    });
    afterEach(() => {
        app.world.disconnectCpp();
        registry.delete();
    });
    const seen = () => app.world.queryEntities([Transform]).length;

    it('sees an entity the core turned off and on again', () => {
        const entity = app.world.spawn();
        app.world.insert(entity, Transform);
        expect(seen()).toBe(1);
        registry.setEntityEnabled(entity, false);
        expect(seen()).toBe(0);
        registry.setEntityEnabled(entity, true);
        expect(seen()).toBe(1);
    });

    it('asks the core nothing while no entity changed', () => {
        const entity = app.world.spawn();
        app.world.insert(entity, Transform);
        seen();
        const asked = vi.spyOn(registry, 'activityEpoch');
        for (let i = 0; i < 10; i++) seen();
        expect(asked).not.toHaveBeenCalled();
    });

    it('still sees a change after the heap has grown', () => {
        const entity = app.world.spawn();
        app.world.insert(entity, Transform);
        expect(seen()).toBe(1);
        const before = engine.HEAPU32.buffer;
        const held = engine._malloc(before.byteLength);
        expect(engine.HEAPU32.buffer).not.toBe(before);
        registry.setEntityEnabled(entity, false);
        expect(seen()).toBe(0);
        engine._free(held);
    });
});
