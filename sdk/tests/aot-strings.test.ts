// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-strings.test.ts
 * @brief   String fields on both roads, in the App that runs them.
 *
 * @details A compiled system compares and stores a string as its id in the
 *          pool slot; the world reads it back as text. This plays one source
 *          interpreted and compiled and compares what the world reads, frame by
 *          frame — including strings a compiled system wrote, which exist on
 *          the JS side only because the module's literals were pinned first.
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
import { Health } from '../src/gameplay/Health';
import { Physics3DDebugDraw } from '../src/physics3d/Physics3DDebugDraw';

const EMCC = emccPath();
const FIXTURE = path.resolve(__dirname, 'fixtures/string-systems.ts');
const FRAMES = 10;
const DT = 1 / 60;
const SEEDS = [
    { kind: 'grunt', state: 'idle', hp: 10, alert: 0 },
    { kind: 'captain', state: 'idle', hp: 3, alert: 0 },
    { kind: 'scout', state: 'idle', hp: 8, alert: 0.04 },
    { kind: 'grunt', state: 'patrol', hp: 2, alert: 1 },
    { kind: 'grunt', state: 'idle', hp: 9, alert: 0 },
];

function compileFixture(emcc: string): { wasm: Uint8Array; manifest: AotManifest } {
    const lowered = lowerProgram([FIXTURE], builtinShapes());
    expect(brokenPromises(lowered), 'the fixture must compile').toEqual([]);
    const inlined = lowered.module.systems.map((s) => inlineSystem(s, lowered.module.fns));
    const c = emitC(lowered.module, packLayout(lowered.module.comps), inlined, 4);
    const wasm = buildAotModule(emcc, c.source, c.symbols, {
        'estella_abi.h': c.header,
        'estella_offsets.h': c.offsets,
    });
    return {
        wasm,
        manifest: {
            engineAbi: c.handshake.engineAbi,
            projectShapes: c.handshake.projectShapes,
            moduleContract: c.handshake.moduleContract,
            systems: moduleDeclarations(lowered.module, inlined),
            strings: [...c.strings],
        },
    };
}

async function play(compiled: { wasm: Uint8Array; manifest: AotManifest } | null): Promise<{
    trace: unknown[][]; calls: number;
}> {
    useBytesPlatform();
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    const fixture = await import('./fixtures/string-systems');
    app.addSystemToSchedule(Schedule.Update, fixture.guardSystem);
    app.addSystemToSchedule(Schedule.Update, fixture.bleedSystem);
    app.addSystemToSchedule(Schedule.Update, fixture.overlaySystem);
    app.insertResource(Physics3DDebugDraw, { enabled: false, showColliders: true, showContacts: false });
    let runtime = null as { systems: { calls: number } } | null;
    if (compiled) {
        await app.useCompiledSystems({
            host: new FakeEngine(), manifest: compiled.manifest, wasm: Uint8Array.from(compiled.wasm),
        });
        runtime = (app as unknown as { aot_: { systems: { calls: number } } }).aot_;
    }
    const guards: Entity[] = SEEDS.map((seed) => {
        const e = app.world.spawn();
        app.world.insert(e, fixture.Guard, seed as never);
        return e;
    });
    // Not a string, written the way a script can: insert validates, assignment
    // does not. Compiled code must read it as equal to no literal.
    app.world.update(guards[4]!, fixture.Guard, (g) => { (g as { kind: unknown }).kind = 42; });
    const wounded: Entity[] = [100, 40, 5].map((max) => {
        const e = app.world.spawn();
        app.world.insert(e, Health, { current: max, max } as never);
        return e;
    });
    const trace: unknown[][] = [];
    for (let f = 0; f < FRAMES; f++) {
        await app.tick(DT);
        trace.push([
            ...guards.map((e) => ({ ...(app.world.get(e, fixture.Guard) as object) })),
            ...wounded.map((e) => (app.world.get(e, Health) as { current: number }).current),
            (app.getResource(Physics3DDebugDraw) as { enabled: boolean }).enabled,
        ]);
    }
    app.quit({ keepRenderer: true });
    return { trace, calls: runtime?.systems.calls ?? 0 };
}

describe.skipIf(!EMCC)('a string field, interpreted and compiled', () => {
    it('reads the same world after every frame', async () => {
        const artifact = compileFixture(EMCC!);
        expect(artifact.manifest.strings).toEqual(['captain', 'command', 'flee', 'grunt', 'idle', 'patrol']);
        const interpreted = await play(null);
        const twins = await play(artifact);
        expect(twins.calls).toBe(FRAMES * 3);
        expect(interpreted.calls).toBe(0);
        for (let f = 0; f < FRAMES; f++) expect([f, twins.trace[f]]).toEqual([f, interpreted.trace[f]]);
        // Strings the compiled code wrote, and a non-string it had to leave be.
        const last = interpreted.trace[FRAMES - 1]!.slice(0, 5) as { state: unknown; kind: unknown }[];
        expect(last.map((g) => g.state)).toEqual(['patrol', 'command', 'flee', 'flee', 'flee']);
        expect(last[4]!.kind).toBe(42);
        // The SDK's Health, written by compiled code.
        expect(interpreted.trace[FRAMES - 1]!.slice(5)).not.toEqual([100, 40, 5]);
    });
});
