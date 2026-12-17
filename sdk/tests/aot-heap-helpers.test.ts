// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-heap-helpers.test.ts
 * @brief   A compiled system whose helpers hold arrays and strings, in the App.
 *
 * @details The module shares the engine's memory: it allocates through the
 *          engine's allocator, keeps its literals in the block its loader puts
 *          above its stack, and so writes nothing where the engine keeps its own
 *          data. Frame for frame it answers what the interpreted system does.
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
const FIXTURE = path.resolve(__dirname, 'fixtures/helper-systems.ts');
const FRAMES = 30;
const DT = 1 / 60;

function compileFixture(emcc: string): { wasm: Uint8Array; manifest: AotManifest; symbols: readonly string[] } {
    const lowered = lowerProgram([FIXTURE], builtinShapes());
    expect(brokenPromises(lowered), 'the fixture must compile').toEqual([]);
    const inlined = lowered.module.systems.map((s) => inlineSystem(s, lowered.module.fns));
    const c = emitC(lowered.module, packLayout(lowered.module.comps), inlined, 4);
    const wasm = buildAotModule(emcc, c.source, c.symbols, { 'estella_abi.h': c.header, 'estella_offsets.h': c.offsets });
    return {
        wasm, symbols: c.symbols,
        manifest: {
            engineAbi: c.handshake.engineAbi,
            projectShapes: c.handshake.projectShapes,
            moduleContract: c.handshake.moduleContract,
            systems: moduleDeclarations(lowered.module, inlined),
        },
    };
}

async function play(compiled: { wasm: Uint8Array; manifest: AotManifest } | null): Promise<{
    frames: number[][]; calls: number; intact: boolean;
}> {
    useBytesPlatform();
    const fixture = await import('./fixtures/helper-systems');
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    app.addSystemToSchedule(Schedule.Update, fixture.gaugeSystem);
    const host = new FakeEngine();
    if (compiled) await app.useCompiledSystems({ host, manifest: compiled.manifest, wasm: Uint8Array.from(compiled.wasm) });
    const runtime = (app as unknown as { aot_: { systems: { calls: number } } | null }).aot_;
    const entities: Entity[] = [1.5, -2.25, 7].map((v) => {
        const e = app.world.spawn();
        app.world.insert(e, fixture.Gauge, { v, sum: 0, text: 0 });
        return e;
    });
    const frames: number[][] = [];
    for (let f = 0; f < FRAMES; f++) {
        await app.tick(DT);
        frames.push(entities.flatMap((e) => {
            const g = app.world.get(e, fixture.Gauge) as { v: number; sum: number; text: number };
            return [g.v, g.sum, g.text];
        }));
    }
    app.quit({ keepRenderer: true });
    return { frames, calls: runtime?.systems.calls ?? 0, intact: host.staticsIntact() };
}

describe.skipIf(!EMCC)('a compiled system whose helpers hold arrays and strings', () => {
    it('exports its state, runs compiled every frame, answers as the interpreted system, and leaves the engine\'s data alone', async () => {
        const artifact = compileFixture(EMCC!);
        expect(artifact.symbols).toEqual(expect.arrayContaining(['es_state_bytes', 'es_state_init']));
        const compiled = await play(artifact);
        const interpreted = await play(null);
        expect(compiled.calls).toBe(FRAMES);
        expect(compiled.intact).toBe(true);
        expect(compiled.frames).toEqual(interpreted.frames);
    });
});
