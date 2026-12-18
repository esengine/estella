// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-record-growth.test.ts
 * @brief   A compiled system appending more commands and events in one call than its first buffers hold, in the
 *          App: the records grow, none is dropped, and frame for frame the world and the events agree with the
 *          interpreted system's.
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
import { Schedule, defineSystem } from '../src/ecs/system';
import { EventReader } from '../src/ecs/event';
import type { AotManifest } from '../src/ecs/aot/AotSystems';
import type { Entity } from '../src/types';

const EMCC = emccPath();
const FIXTURE = path.resolve(__dirname, 'fixtures/flood-systems.ts');
const COUNT = 1200;
const FRAMES = 5;

function compileFixture(emcc: string): { wasm: Uint8Array; manifest: AotManifest } {
    const lowered = lowerProgram([FIXTURE], builtinShapes());
    expect(brokenPromises(lowered), 'the fixture must compile').toEqual([]);
    const inlined = lowered.module.systems.map((s) => inlineSystem(s, lowered.module.fns));
    const c = emitC(lowered.module, packLayout(lowered.module.comps), inlined, 4);
    expect(c.symbols).toContain('es_records_free');
    return {
        wasm: buildAotModule(emcc, c.source, c.symbols, { 'estella_abi.h': c.header, 'estella_offsets.h': c.offsets }),
        manifest: {
            engineAbi: c.handshake.engineAbi, projectShapes: c.handshake.projectShapes,
            moduleContract: c.handshake.moduleContract, systems: moduleDeclarations(lowered.module, inlined),
        },
    };
}

async function play(compiled: { wasm: Uint8Array; manifest: AotManifest } | null): Promise<{
    frames: { alive: number; flares: number; sum: number }[]; calls: number; intact: boolean;
}> {
    useBytesPlatform();
    const fixture = await import('./fixtures/flood-systems');
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    app.addSystemToSchedule(Schedule.Update, fixture.floodSystem);
    // Interpreted, after it: what every flare the frame sent adds up to.
    let flares = 0;
    let sum = 0;
    app.addSystemToSchedule(Schedule.Update, defineSystem([EventReader(fixture.Flare)], (read) => {
        for (const f of read) { flares++; sum += f.heat * 3 + f.twice; }
    }, { name: 'FloodCount' }));
    const host = new FakeEngine();
    if (compiled) await app.useCompiledSystems({ host, manifest: compiled.manifest, wasm: Uint8Array.from(compiled.wasm) });
    const runtime = (app as unknown as { aot_: { systems: { calls: number } } | null }).aot_;
    const entities: Entity[] = [];
    for (let i = 0; i < COUNT; i++) {
        const e = app.world.spawn();
        app.world.insert(e, fixture.Spark, { heat: 1 + (i % 4) });
        entities.push(e);
    }
    const frames: { alive: number; flares: number; sum: number }[] = [];
    for (let f = 0; f < FRAMES; f++) {
        await app.tick(1 / 60);
        frames.push({ alive: entities.filter((e) => app.world.valid(e)).length, flares, sum });
    }
    app.quit({ keepRenderer: true });
    return { frames, calls: runtime?.systems.calls ?? 0, intact: host.staticsIntact() };
}

describe.skipIf(!EMCC)('records that outgrow a call\'s first buffers', () => {
    it('arrive, every command and every event, as the interpreted system\'s do', async () => {
        const artifact = compileFixture(EMCC!);
        const compiled = await play(artifact);
        const interpreted = await play(null);
        expect(compiled.calls).toBe(FRAMES);
        expect(compiled.intact).toBe(true);
        expect(compiled.frames).toEqual(interpreted.frames);
        // The premise: a frame despawned hundreds (past 256 commands) and sent thousands of doubles (past 512).
        expect(interpreted.frames[0]!.alive).toBe(COUNT - COUNT / 4);
        expect(interpreted.frames.at(-1)!.alive).toBe(0);
        expect(interpreted.frames.at(-1)!.flares).toBeGreaterThan(1000);
    });
});
