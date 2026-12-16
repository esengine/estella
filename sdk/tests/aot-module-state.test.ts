// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-module-state.test.ts
 * @brief   A module's own `let`s on both roads, in the App that runs them.
 *
 * @details The compiled system reads and writes the bindings through a block
 *          the runtime fills from the module's accessors before each call and
 *          copies back after it. Played interpreted and compiled from the same
 *          start, the world and the bindings must agree frame by frame.
 */
import { describe, it, expect } from 'vitest';
import path from 'node:path';

import {
    lowerProgram, brokenPromises, builtinShapes, inlineSystem, packLayout, emitC, moduleDeclarations,
} from '../../compiler/src/index';
import { emccPath } from '../../build-tools/utils/emscripten.js';

import { App } from '../src/app/app';
import { createMockModule } from './mocks/wasm';
import { FakeEngine } from './fakeEngine';
import { buildAotModule, useBytesPlatform } from './helpers/aotFade';
import { Schedule } from '../src/ecs/system';
import type { AotManifest } from '../src/ecs/aot/AotSystems';
import type { Entity } from '../src/types';

const EMCC = emccPath();
const FIXTURE = path.resolve(__dirname, 'fixtures/module-systems.ts');
const FRAMES = 12;
const DT = 1 / 60;

function compileFixture(emcc: string): { wasm: Uint8Array; manifest: AotManifest } {
    const lowered = lowerProgram([FIXTURE], builtinShapes());
    expect(brokenPromises(lowered), 'the fixture must compile').toEqual([]);
    const inlined = lowered.module.systems.map((s) => inlineSystem(s, lowered.module.fns));
    const c = emitC(lowered.module, packLayout(lowered.module.comps), inlined, 4);
    const wasm = buildAotModule(emcc, c.source, c.symbols, { 'estella_abi.h': c.header, 'estella_offsets.h': c.offsets });
    return {
        wasm,
        manifest: {
            engineAbi: c.handshake.engineAbi,
            projectShapes: c.handshake.projectShapes,
            moduleContract: c.handshake.moduleContract,
            systems: moduleDeclarations(lowered.module, inlined),
        },
    };
}

async function play(compiled: { wasm: Uint8Array; manifest: AotManifest } | null): Promise<{
    trace: unknown[]; calls: number;
}> {
    useBytesPlatform();
    const fixture = await import('./fixtures/module-systems');
    fixture.resetState();
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    app.addSystemToSchedule(Schedule.Update, fixture.flipSystem);
    let runtime = null as { systems: { calls: number } } | null;
    if (compiled) {
        await app.useCompiledSystems({
            host: new FakeEngine(), manifest: compiled.manifest, wasm: Uint8Array.from(compiled.wasm),
        });
        runtime = (app as unknown as { aot_: { systems: { calls: number } } }).aot_;
    }
    const spinners: Entity[] = [0, 5].map((turns) => {
        const e = app.world.spawn();
        app.world.insert(e, fixture.Spinner, { turns });
        return e;
    });
    const trace: unknown[] = [];
    for (let f = 0; f < FRAMES; f++) {
        await app.tick(DT);
        trace.push([
            fixture.stateNow(),
            spinners.map((e) => (app.world.get(e, fixture.Spinner) as { turns: number }).turns),
        ]);
    }
    app.quit({ keepRenderer: true });
    return { trace, calls: runtime?.systems.calls ?? 0 };
}

describe.skipIf(!EMCC)("a module's own lets, interpreted and compiled", () => {
    it('agree frame by frame, in the world and in the bindings', async () => {
        const artifact = compileFixture(EMCC!);
        const decl = artifact.manifest.systems.find((s) => s.name === 'ModFlip')!;
        expect(decl.resources.map((r) => r.name)).toContain('module:module-systems.ts');
        const interpreted = await play(null);
        const twins = await play(artifact);
        expect(twins.calls).toBe(FRAMES);
        for (let f = 0; f < FRAMES; f++) expect([f, twins.trace[f]]).toEqual([f, interpreted.trace[f]]);
        const [last] = interpreted.trace[FRAMES - 1] as [{ flips: number }];
        expect(last.flips).toBeGreaterThan(1);
    });
});
