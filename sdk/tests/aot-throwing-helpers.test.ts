// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-throwing-helpers.test.ts
 * @brief   A compiled system whose helpers throw, in the App: frame for frame it throws the TypeError the
 *          interpreted system throws, on the same frames, after the same writes and despawns.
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
const FIXTURE = path.resolve(__dirname, 'fixtures/throwing-helper-systems.ts');
const FRAMES = 24;
const DT = 1 / 60;

function compileFixture(emcc: string): { wasm: Uint8Array; manifest: AotManifest } {
    const lowered = lowerProgram([FIXTURE], builtinShapes());
    expect(brokenPromises(lowered), 'the fixture must compile').toEqual([]);
    const inlined = lowered.module.systems.map((s) => inlineSystem(s, lowered.module.fns));
    const c = emitC(lowered.module, packLayout(lowered.module.comps), inlined, 4);
    expect(c.symbols).toEqual(expect.arrayContaining(['es_take_thrown', 'es_thrown_field_id']));
    const wasm = buildAotModule(emcc, c.source, c.symbols, { 'estella_abi.h': c.header, 'estella_offsets.h': c.offsets });
    return {
        wasm,
        manifest: {
            engineAbi: c.handshake.engineAbi,
            projectShapes: c.handshake.projectShapes,
            moduleContract: c.handshake.moduleContract,
            systems: moduleDeclarations(lowered.module, inlined),
            throwNames: [...c.throwNames],
        },
    };
}

/** Each frame: what each entity holds (or null once despawned), and what the frame threw. */
async function play(compiled: { wasm: Uint8Array; manifest: AotManifest } | null): Promise<{
    frames: { rows: (number[] | null)[]; threw: string | null }[]; calls: number; intact: boolean;
}> {
    useBytesPlatform();
    const fixture = await import('./fixtures/throwing-helper-systems');
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    app.addSystemToSchedule(Schedule.Update, fixture.probeSystem);
    // A system's throw is reported, not thrown out of the frame: what each frame reported.
    let threw: string | null = null;
    app.onError((e) => { threw = e instanceof TypeError ? e.message : `not a TypeError: ${String(e)}`; });
    const host = new FakeEngine();
    if (compiled) await app.useCompiledSystems({ host, manifest: compiled.manifest, wasm: Uint8Array.from(compiled.wasm) });
    const runtime = (app as unknown as { aot_: { systems: { calls: number } } | null }).aot_;
    const entities: Entity[] = [1, 4, 6, 10, 11, 15].map((steps) => {
        const e = app.world.spawn();
        app.world.insert(e, fixture.Probe, { steps, hits: 0 });
        return e;
    });
    const frames: { rows: (number[] | null)[]; threw: string | null }[] = [];
    for (let f = 0; f < FRAMES; f++) {
        threw = null;
        await app.tick(DT);
        frames.push({
            threw,
            rows: entities.map((e) => {
                if (!app.world.valid(e)) return null;
                const p = app.world.get(e, fixture.Probe) as { steps: number; hits: number };
                return [p.steps, p.hits];
            }),
        });
    }
    app.quit({ keepRenderer: true });
    return { frames, calls: runtime?.systems.calls ?? 0, intact: host.staticsIntact() };
}

describe.skipIf(!EMCC)('a compiled system whose helpers throw', () => {
    it('throws what the interpreted system throws, on the same frames, after the same writes and despawns', async () => {
        const artifact = compileFixture(EMCC!);
        expect(artifact.manifest.systems[0]!.throws).toBe(true);
        const compiled = await play(artifact);
        const interpreted = await play(null);
        // Compiled every frame, a frame that threw included: the throw is the twin's, not a fallback's.
        expect(compiled.calls).toBe(FRAMES);
        expect(compiled.intact).toBe(true);
        expect(compiled.frames).toEqual(interpreted.frames);
        // The premise: some frames throw, some do not, and something was despawned.
        const threw = interpreted.frames.filter((f) => f.threw !== null).length;
        expect(threw).toBeGreaterThan(0);
        expect(threw).toBeLessThan(FRAMES);
        expect(interpreted.frames.at(-1)!.rows).toContain(null);
    });
});
