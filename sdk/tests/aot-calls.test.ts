// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-calls.test.ts
 * @brief   Deferred calls on both roads, in the App that runs them.
 *
 * @details A compiled system records each call it cannot make; the runtime makes
 *          it after the system, in order. Played interpreted and compiled, the
 *          service must hear the same calls and Commands must spawn the same
 *          entities, frame by frame.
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
const FIXTURE = path.resolve(__dirname, 'fixtures/call-systems.ts');
const FRAMES = 6;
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
            calls: Object.fromEntries(c.calls.map((site) => [site.name, site])) as never,
        },
    };
}

async function play(compiled: { wasm: Uint8Array; manifest: AotManifest } | null): Promise<{
    trace: unknown[]; calls: number;
}> {
    useBytesPlatform();
    const fixture = await import('./fixtures/call-systems');
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    app.insertResource(fixture.Signals, { ...fixture.Signals._default, heard: [] });
    app.addSystemToSchedule(Schedule.Update, fixture.beaconSystem);
    let runtime = null as { systems: { calls: number } } | null;
    if (compiled) {
        await app.useCompiledSystems({
            host: new FakeEngine(), manifest: compiled.manifest, wasm: Uint8Array.from(compiled.wasm),
        });
        runtime = (app as unknown as { aot_: { systems: { calls: number } } }).aot_;
    }
    const beacons: Entity[] = ['blue', 'red'].map((tag, i) => {
        const e = app.world.spawn();
        app.world.insert(e, fixture.Beacon, { pulses: i, tag });
        return e;
    });
    const trace: unknown[] = [];
    for (let f = 0; f < FRAMES; f++) {
        await app.tick(DT);
        const heard = (app.getResource(fixture.Signals) as { heard: unknown[][] }).heard.splice(0);
        const echoes = app.world.getEntitiesWithComponents([fixture.Echo]).map((entity) => {
            const { from, strength, tag } = app.world.get(entity, fixture.Echo) as { from: number; strength: number; tag: string };
            return [beacons.indexOf(from as Entity), strength, tag];
        });
        const tally = app.hasResource(fixture.Tally) ? { ...(app.getResource(fixture.Tally) as object) } : null;
        trace.push([heard.map(([e, s, loud, label]) => [beacons.indexOf(e as Entity), s, loud, label]), echoes, tally]);
    }
    app.quit({ keepRenderer: true });
    return { trace, calls: runtime?.systems.calls ?? 0 };
}

describe.skipIf(!EMCC)('deferred calls, interpreted and compiled', () => {
    it('make the same calls and spawn the same entities, frame by frame', async () => {
        const artifact = compileFixture(EMCC!);
        expect(Object.keys(artifact.manifest.calls ?? {})).toEqual(['call:0', 'call:1', 'call:2']);
        const interpreted = await play(null);
        const twins = await play(artifact);
        expect(twins.calls).toBe(FRAMES);
        for (let f = 0; f < FRAMES; f++) expect([f, twins.trace[f]]).toEqual([f, interpreted.trace[f]]);
        // It did something: every frame was heard, and the echoes were spawned.
        expect((interpreted.trace[0] as unknown[][])[0]).toHaveLength(2);
        expect((interpreted.trace[FRAMES - 1] as unknown[][])[1]).toHaveLength(2);
    });
});
