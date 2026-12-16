// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-random.test.ts
 * @brief   `Math.random` in a compiled system, in the App that runs it.
 *
 * @details No frame-for-frame comparison: ECMAScript specifies no sequence, and
 *          the compiled build draws the engine's own. What must hold is that it
 *          installs (its random state is a resource the runtime supplies), runs
 *          compiled every frame, and draws numbers in [0, 1) that advance.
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
const FIXTURE = path.resolve(__dirname, 'fixtures/random-systems.ts');
const FRAMES = 40;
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

async function play(compiled: { wasm: Uint8Array; manifest: AotManifest }): Promise<{
    draws: number[]; counts: number[]; calls: number;
}> {
    useBytesPlatform();
    const fixture = await import('./fixtures/random-systems');
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    app.addSystemToSchedule(Schedule.Update, fixture.wanderSystem);
    await app.useCompiledSystems({
        host: new FakeEngine(), manifest: compiled.manifest, wasm: Uint8Array.from(compiled.wasm),
    });
    const runtime = (app as unknown as { aot_: { systems: { calls: number } } }).aot_;
    const e: Entity = app.world.spawn();
    app.world.insert(e, fixture.Wander, { x: -1, low: 0, high: 0 });
    const draws: number[] = [];
    for (let f = 0; f < FRAMES; f++) {
        await app.tick(DT);
        draws.push((app.world.get(e, fixture.Wander) as { x: number }).x);
    }
    const w = app.world.get(e, fixture.Wander) as { low: number; high: number };
    app.quit({ keepRenderer: true });
    return { draws, counts: [w.low, w.high], calls: runtime.systems.calls };
}

describe.skipIf(!EMCC)('Math.random in a compiled system', () => {
    it('installs, runs compiled every frame, and draws numbers in [0, 1) that advance', async () => {
        const artifact = compileFixture(EMCC!);
        const decl = artifact.manifest.systems.find((s) => s.name === 'RngWanderStep')!;
        expect(decl.resources.map((r) => r.name)).toEqual(['aot:random']);
        const run = await play(artifact);
        expect(run.calls).toBe(FRAMES);
        for (const d of run.draws) expect(d >= 0 && d < 1, String(d)).toBe(true);
        expect(new Set(run.draws).size).toBe(FRAMES);
        expect(run.counts[0]! + run.counts[1]!).toBe(FRAMES);
    });
});
