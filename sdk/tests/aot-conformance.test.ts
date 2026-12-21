// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-conformance.test.ts
 * @brief   One source on two roads, frame for frame.
 *
 * @details The compiler holds its emitted C against its OWN interpreter, and
 *          this suite held hand-written C against expectations. Neither asks
 *          the question a player asks: does the module the compiler makes of a
 *          system do what the author's closure does, in the App that runs it?
 *
 *          So the same file is read twice — as closures, and as the artifact a
 *          real build produces — and the worlds are compared after every frame.
 *          Loud skip without emsdk: a differential that never compiled anything
 *          agrees with itself.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
    lowerProgram, brokenPromises, builtinShapes, inlineSystem, packLayout, emitC, moduleDeclarations,
} from '../../compiler/src/index';
import { emccPath } from '../../build-tools/utils/emscripten.js';

import { App } from '../src/app/app';
import { MeshRenderer, registerComponent, Sprite, Transform } from '../src/ecs/component';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { createMockModule } from './mocks/wasm';
import { FakeEngine } from './fakeEngine';
import { buildAotModule, useBytesPlatform } from './helpers/aotFade';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';
import { Schedule, defineSystem } from '../src/ecs/system';
import { Query, Changed } from '../src/ecs/query';
import type { EventRegistry } from '../src/ecs/event';
import { Time } from '../src/ecs/resource';
import type { AotManifest } from '../src/ecs/aot/AotSystems';
import type { Entity } from '../src/types';

const EMCC = emccPath();
const FIXTURE = path.resolve(__dirname, 'fixtures/conformance-systems.ts');
const FRAMES = 12;
const DT = 1 / 60;

/** The seed world, at module scope because two readers need the same one: the
 *  suite that plays it, and the header the native harness starts from. */
const SEEDS: readonly (readonly [number, number])[] =
    [[0, 120], [9.5, 60], [-9.5, -60], [3, -300]];

/** The population an event feeds and a command removes, at three thresholds so
 *  they leave on three different frames rather than all at once. */
const DOOMED: readonly number[] = [0, 2, 4];

/** Where the native harness reads its inputs. Its own directory: the emitted C
 *  includes `estella_offsets.h` by that name and guards it by that name, so two
 *  fixtures cannot share one. */
const NATIVE_DIR = path.resolve(__dirname, '../../tests/aot/generated/conformance');
/** The project a native host runs the same fixture as, scripts and all. */
const PROJECT_DIR = path.resolve(__dirname, '../../fixtures/aot-conformance/src');
const WRITE = process.env['ESTELLA_AOT_WRITE'] === '1';

/** The artifact a build makes of the fixture: the module, and what it declares. */
function compileFixture(emcc: string, source = FIXTURE): { wasm: Uint8Array; manifest: AotManifest } {
    const lowered = lowerProgram([source], builtinShapes());
    expect(brokenPromises(lowered), 'the fixture must compile').toEqual([]);
    const inlined = lowered.module.systems.map((s) => inlineSystem(s, lowered.module.fns));
    const c = emitC(lowered.module, packLayout(lowered.module.comps), inlined, 4);

    // Through the one spelling of "how the emitted C is compiled", so this road
    // is built the way a shipped project's is rather than nearly that way.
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
            // As a build writes it (buildCompiledSystems): the literals pinned, so the text behind an id is known.
            ...(c.strings.length > 0 ? { strings: [...c.strings] } : {}),
            ...(c.throwNames.length > 0 ? { throwNames: [...c.throwNames] } : {}),
        },
    };
}

/** The world the fixture's systems touch, after each frame. */
type Trace = number[][][];
/** The resource one of them WRITES, after each frame: [bounces, frames]. */
type ResTrace = number[][];
/** How many rows a `Changed(Mover)` watcher matched, after each frame. */
type TickTrace = number[];
/** The despawned population, after each frame: [alive, total ttl]. */
type PopTrace = number[][];
/** What the probe wrote back, after each frame: [marks]. */
type ProbeTrace = number[][];
/** What each frame threw (a system's TypeError, as the App reports it), or null. */
type ThrowTrace = (string | null)[];

async function play(compiled: { wasm: Uint8Array; manifest: AotManifest } | null): Promise<{
    trace: Trace; resource: ResTrace; ticks: TickTrace; pop: PopTrace; probe: ProbeTrace; throws: ThrowTrace;
    calls: number; delta: number; label: unknown; heap: number[][];
}> {
    // One context for both roads on purpose: the fixture's `defineComponent`
    // runs once, at import, and a road that reset the registry under it would
    // hand the runtime a project with no components at all.
    useBytesPlatform();
    const app = App.new();
    const module = createMockModule();
    app.connectCpp(module.getRegistry(), module);
    const fixture = await import('./fixtures/conformance-systems');
    app.addSystemToSchedule(Schedule.Update, fixture.driftSystem);
    app.addSystemToSchedule(Schedule.Update, fixture.clampSystem);
    app.addSystemToSchedule(Schedule.Update, fixture.tallySystem);
    // The three the LOADING road refuses: a writer, a reader and a despawn.
    // On that road they interpret, which is what makes the trace one answer.
    app.addSystemToSchedule(Schedule.Update, fixture.announceSystem);
    app.addSystemToSchedule(Schedule.Update, fixture.absorbSystem);
    app.addSystemToSchedule(Schedule.Update, fixture.reapSystem);
    // After the reap, so its query walks a set that SHRANK this frame.
    app.addSystemToSchedule(Schedule.Update, fixture.censusSystem);
    // Throws on some frames, part way through its rows; the App reports it and the frame goes on.
    app.addSystemToSchedule(Schedule.Update, fixture.probeSystem);
    // Holds arrays, objects and text of its own, which every road lets go of by the end of each call.
    app.addSystemToSchedule(Schedule.Update, fixture.heapSystem);
    let threw: string | null = null;
    app.onError((e) => { threw = e instanceof TypeError ? e.message : `not a TypeError: ${String(e)}`; });
    // Interpreted, and last: the Changed ticks a twin leaves are the one duty
    // no value in the trace can show. A watcher counts what a filter matched,
    // which is the same question a game asks of change detection.
    const ticks: TickTrace = [];
    app.addSystemToSchedule(Schedule.Update, defineSystem([Query(Changed(fixture.Mover))],
        (query) => {
            let n = 0;
            for (const _row of query) n++;
            ticks.push(n);
        }, { name: 'ConfWatch' }));
    // NOT inserted: a project resource nothing has touched yet is exactly the
    // case a shipped game boots in, and the handshake has to find it by the name
    // the manifest carries or refuse the module over a resource that is there.

    // Before the first pooled component: a pool cannot move to other memory
    // once it has rows, and the module addresses only the heap it was given.
    let runtime = null as { systems: { calls: number } } | null;
    if (compiled) {
        await app.useCompiledSystems({
            host: new FakeEngine(), manifest: compiled.manifest, wasm: compiled.wasm,
        });
        runtime = (app as unknown as { aot_: { systems: { calls: number } } }).aot_;
    }

    const entities: Entity[] = SEEDS.map(([x, speed]) => {
        const e = app.world.spawn();
        app.world.insert(e, fixture.Mover, { x, speed, bounces: 0 });
        return e;
    });

    const doomed: Entity[] = DOOMED.map((ttl) => {
        const e = app.world.spawn();
        app.world.insert(e, fixture.Doomed, { ttl });
        return e;
    });

    const trace: Trace = [];
    const resource: ResTrace = [];
    const pop: PopTrace = [];
    const probe: ProbeTrace = [];
    const throws: ThrowTrace = [];
    const heap: number[][] = [];
    for (let f = 0; f < FRAMES; f++) {
        threw = null;
        await app.tick(DT);
        throws.push(threw);
        const h = app.getResource(fixture.Heap) as { heaviest: number; chars: number };
        heap.push([h.heaviest, h.chars]);
        probe.push([(app.getResource(fixture.Probe) as { marks: number }).marks]);
        trace.push(entities.map((e) => {
            const m = app.world.get(e, fixture.Mover) as { x: number; speed: number; bounces: number };
            return [m.x, m.speed, m.bounces];
        }));
        // A ResMut is written into the MIRROR; this reads the world, which is
        // where it lands only if the road copied it back.
        const tally = app.getResource(fixture.Tally) as
            { bounces: number; frames: number; census: number };
        resource.push([tally.bounces, tally.frames, tally.census]);
        // What the event fed and the command removed. A despawn that reached
        // one world and not the other is a count that stops agreeing.
        const alive = doomed.filter((e) => app.world.valid(e));
        pop.push([alive.length, alive.reduce((n, e) =>
            n + (app.world.get(e, fixture.Doomed) as { ttl: number }).ttl, 0)]);
    }
    // The delta the interpreter was HANDED, which is what the native harness is
    // given: `tick` scales what it is asked for, and a harness restating 1/60
    // would be a second opinion about the frame rather than a reading of it.
    const time = (app as unknown as { resources_: { get: (r: unknown) => { delta: number } } })
        .resources_.get(Time);
    const label = (app.getResource(fixture.Tally) as { label: unknown }).label;
    return { trace, resource, ticks, pop, probe, throws, calls: runtime?.systems.calls ?? 0, delta: time.delta, label, heap };
}

describe.skipIf(!EMCC || !HAS_WASM)('compiled rows in a growing registry', () => {
    let artifact: ReturnType<typeof compileFixture>;
    beforeAll(() => {
        artifact = compileFixture(EMCC!, path.resolve(__dirname, 'fixtures/relocated-rows.ts'));
    }, 60_000);

    it('follows a relocated Transform pool with unchanged matching sprites and meshes', async () => {
        const { move, eventMove, Step, Travel, Pulse } = await import('./fixtures/relocated-rows');
        const core = await loadWasmModule();
        useBytesPlatform();

        async function trace(compiled: boolean, when: 'between' | 'resource' | 'event') {
            const app = App.new(), reg = new core.Registry(), world = app.world;
            app.connectCpp(reg, core);
            try {
                let onRead: (() => void) | undefined;
                function step() {
                    const action = onRead;
                    onRead = undefined;
                    action?.();
                    return 2;
                }
                app.insertResource(Step, { get delta() { return step(); } });
                const bus = (app as unknown as { eventRegistry_: EventRegistry }).eventRegistry_.getBus(Pulse);
                const send = () => { if (when === 'event') bus.send({ get distance() { return step(); } }); };
                if (compiled) await app.installCompiledSystems(Uint8Array.from(artifact.wasm), artifact.manifest);
                app.addSystem(when === 'event' ? eventMove : move);
                const sprite = world.spawn(), mesh = world.spawn();
                world.insert(sprite, Sprite); world.insert(mesh, MeshRenderer);
                world.insert(sprite, Transform, { position: { x: 10, y: 0, z: 0 } });
                world.insert(mesh, Transform, { position: { x: -10, y: 0, z: 2 } });
                world.insert(sprite, Travel, { units: 3 }); world.insert(mesh, Travel, { units: -4 });
                const xs = () => [reg.getTransform(sprite).position.x, reg.getTransform(mesh).position.x];
                const matches = world.queryEntities([Transform, Travel]);
                send();
                await app.tick(DT);
                const first = xs(), layout = world.layoutEpoch(), address = world.addressResolver(Transform);
                const previous = address(sprite);
                expect(previous).toBeGreaterThan(0);
                const transform = reg.getTransform(sprite);
                let bystander = sprite;
                const relocate = () => {
                    for (let i = 0; i < 512 && address(sprite) === previous; i++) {
                        bystander = reg.create();
                        reg.addTransform(bystander, transform);
                    }
                };
                if (when === 'between') relocate();
                else onRead = relocate;
                send();
                await app.tick(DT);
                expect(address(sprite), when).not.toBe(previous);
                expect(world.layoutEpoch()).not.toBe(layout);
                expect(world.queryEntities([Transform, Travel])).toBe(matches);
                expect(reg.getTransform(bystander).position.x).toBe(first[0]);
                expect(app.compiledSystems.calls).toBe(compiled ? 2 : 0);
                return [first, xs()];
            } finally { app.quit({ keepRenderer: true }); reg.delete(); }
        }

        for (const when of ['between', 'resource', 'event'] as const) {
            const interpreted = await trace(false, when);
            expect(interpreted, when).toEqual([[16, -18], [22, -26]]);
            expect(await trace(true, when), when).toEqual(interpreted);
        }
    });
});

describe.skipIf(!EMCC)('one source, interpreted and compiled', () => {
    let artifact: ReturnType<typeof compileFixture>;
    beforeAll(() => { artifact = compileFixture(EMCC!); }, 60_000);

    async function installFixture(app: App) {
        useBytesPlatform();
        const fixture = await import('./fixtures/conformance-systems');
        // Each test gets a clean component catalogue, including when the fixture module is cached.
        for (const def of [fixture.Mover, fixture.Doomed]) registerComponent(def._name, def);
        await app.installCompiledSystems(Uint8Array.from(artifact.wasm), artifact.manifest);
        return fixture;
    }

    it('answers the same world after every frame', async () => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const interpreted = await play(null);
        const twins = await play(artifact);

        // Installed is not the same question as ran, and a differential cannot
        // tell them apart — the closure that would have run produces the same
        // numbers. Three systems, every frame.
        expect(twins.calls).toBe(FRAMES * 9);
        expect(interpreted.calls).toBe(0);

        // Frame for frame, so a divergence names the frame it began on rather
        // than only the state it ended in.
        for (let f = 0; f < FRAMES; f++) {
            expect([f, twins.trace[f]]).toEqual([f, interpreted.trace[f]]);
            // The resource a twin WROTE, read back out of the world: the road
            // that never copied the mirror back would leave it at its default
            // while every row above still agreed.
            expect([f, twins.resource[f]]).toEqual([f, interpreted.resource[f]]);
            // The ticks the compiled code could not leave, which the host has
            // to mark instead. Nothing in the world's VALUES shows them.
            expect([f, twins.ticks[f]]).toEqual([f, interpreted.ticks[f]]);
            expect([f, twins.pop[f]]).toEqual([f, interpreted.pop[f]]);
            // The TypeError a helper threw part way through its rows, and what the rows before it wrote back.
            expect([f, twins.throws[f]]).toEqual([f, interpreted.throws[f]]);
            expect([f, twins.probe[f]]).toEqual([f, interpreted.probe[f]]);
            expect([f, twins.heap[f]]).toEqual([f, interpreted.heap[f]]);
        }
        // A string field compared and replaced by compiled code, copied back as its text.
        expect(interpreted.label).toBe('done');
        // The heap system ran on both roads: its text grew every frame, and it chose a mover.
        expect(interpreted.heap[FRAMES - 1]![1]).toBeGreaterThan(interpreted.heap[0]![1]!);
        expect(twins.label).toBe(interpreted.label);
        // Some frames throw and some do not, or the comparison above holds nothing.
        expect(interpreted.throws.some((t) => t !== null)).toBe(true);
        expect(interpreted.throws.some((t) => t === null)).toBe(true);
        // And the run went somewhere: a fixture whose systems do nothing agrees
        // on every road.
        expect(interpreted.trace[FRAMES - 1]).not.toEqual(interpreted.trace[0]);
        // A watcher that matched nothing agrees on every road: the tick
        // comparison above is only worth running if something was ticked.
        expect(interpreted.ticks.some((n) => n > 0)).toBe(true);
        // The event fed the population and the command emptied it: without both,
        // the five duties this fixture carries for the wasm road are untouched.
        expect(interpreted.pop[0]![1]).toBeGreaterThan(0);
        expect(interpreted.pop[FRAMES - 1]![0]).toBeLessThan(DOOMED.length);
    });

    it.skipIf(!HAS_WASM)('refuses an emitted module paired with a different build manifest', async () => {
        const engine = await loadWasmModule(), app = App.new(), reg = new engine.Registry();
        app.connectCpp(reg, engine);
        try {
            const fixture = await installFixture(app);
            const installed = app.compiledSystems.installed;
            const other = { ...artifact.manifest, moduleContract: '0000000000000000' };
            await expect(app.installCompiledSystems(Uint8Array.from(artifact.wasm), other))
                .rejects.toThrow(/module was built as/);
            expect(app.compiledSystems.installed).toEqual(installed);
            app.addSystem(fixture.censusSystem);
            await app.tick(DT);
            expect(app.compiledSystems.calls).toBe(1);
        } finally { app.quit({ keepRenderer: true }); reg.delete(); }
    });

    it.skipIf(!HAS_WASM)('delivers events between compiled systems through the packaged installation', async () => {
        const engine = await loadWasmModule(), app = App.new(), reg = new engine.Registry();
        app.connectCpp(reg, engine);
        try {
            const fixture = await installFixture(app);
            app.world.insert(app.world.spawn(), fixture.Mover, { x: 0, speed: 0, bounces: 3 });
            const target = app.world.spawn();
            app.world.insert(target, fixture.Doomed, { ttl: 0 });
            app.addSystem(fixture.announceSystem);
            app.addSystem(fixture.absorbSystem);
            await app.tick(DT);
            expect(app.world.get(target, fixture.Doomed).ttl).toBe(0);
            await app.tick(DT);
            expect(app.world.get(target, fixture.Doomed).ttl).toBe(1);
            expect(app.compiledSystems.calls).toBe(4);
        } finally { app.quit({ keepRenderer: true }); reg.delete(); }
    });

    it.skipIf(!HAS_WASM).each(['borrowed', 'owned'])('retires a compiled despawn batch on a %s registry restart', async ownership => {
        const engine = await loadWasmModule();
        const old = new engine.Registry(), next = new engine.Registry(), app = App.new();
        const owned = ownership === 'owned';
        app.connectCpp(old, engine, { ownedRegistry: owned });
        try {
            const fixture = await installFixture(app);
            app.addSystem(fixture.reapSystem);
            const targets = [app.world.spawn(), app.world.spawn()];
            for (const entity of targets) app.world.insert(entity, fixture.Doomed, { ttl: 8 });
            let calls = 0;
            const replacements: Entity[] = [];
            app.world.onDespawn(() => {
                if (app.world.getCppRegistry() !== old) return;
                calls = app.compiledSystems.calls;
                if (owned) app.quit({ keepRenderer: true });
                app.connectCpp(next, engine);
                replacements.push(app.world.spawn(), app.world.spawn());
            });
            await app.tick(DT);
            expect(calls).toBe(1);
            expect(replacements).toEqual(targets);
            expect(app.world.getAllEntities()).toEqual(replacements);
            expect(next.entityCount()).toBe(2);
            if (!owned) expect(old.entityCount()).toBe(1);
        } finally {
            app.quit({ keepRenderer: true });
            if (!owned) old.delete();
            next.delete();
        }
    });

    it.skipIf(!HAS_WASM)('consumes a retired invocation without running its twin or replaying its closure', async () => {
        const engine = await loadWasmModule(), app = App.new();
        const old = new engine.Registry(), next = new engine.Registry();
        app.connectCpp(old, engine);
        try {
            const fixture = await installFixture(app);
            const entity = app.world.spawn();
            app.world.insert(entity, fixture.Doomed, { ttl: 8 });
            let packed = false, replayed = false;
            const replacement = { bounces: 0, frames: 0, census: 42, label: 'tally' };
            app.insertResource(fixture.Tally, { bounces: 0, frames: 0, label: 'tally', get census() {
                if (!packed) {
                    packed = true;
                    app.connectCpp(next, engine);
                    app.world.spawn();
                    app.insertResource(fixture.Tally, replacement);
                }
                return 0;
            } });
            app.addSystem(defineSystem([], () => { replayed = true; }, { name: fixture.censusSystem._name }));
            await app.tick(DT);
            expect(packed).toBe(true);
            expect(replayed).toBe(false);
            expect(app.compiledSystems.calls).toBe(0);
            expect(app.world.getAllEntities()).toEqual([entity]);
            expect(app.getResource(fixture.Tally).census).toBe(42);
        } finally {
            app.quit({ keepRenderer: true });
            old.delete(); next.delete();
        }
    });

    it.skipIf(!HAS_WASM)('interprets the next run when the installed twin cannot address the replacement core', async () => {
        const engine = await loadWasmModule(), app = App.new(), old = new engine.Registry();
        const other = createMockModule();
        app.connectCpp(old, engine);
        try {
            const fixture = await installFixture(app);
            let interpreted = 0;
            app.addSystem(defineSystem([], () => { interpreted++; }, { name: fixture.censusSystem._name }));
            await app.tick(DT);
            expect(app.compiledSystems.calls).toBe(1);
            app.connectCpp(other.getRegistry(), other);
            await app.tick(DT);
            expect(interpreted).toBe(1);
            expect(app.compiledSystems.calls).toBe(1);
        } finally { app.quit({ keepRenderer: true }); old.delete(); }
    });
});

/**
 * The same lowering the wasm road takes, at the width a LOADING host uses.
 *
 * One source, two machines: the C is byte for byte the same file either way
 * and the width is a typedef the building compiler picks, so this is the same
 * artifact rather than a second one written for the harness.
 */
function nativeArtifact(): ReturnType<typeof emitC> {
    const lowered = lowerProgram([FIXTURE], builtinShapes());
    expect(brokenPromises(lowered), 'the fixture must compile').toEqual([]);
    // Not a system that may throw (ConfProbe, ConfHeap): the C++ harness runs ConfDrift alone, and builds this C with
    // MSVC too, which has no statement expressions, as the emitter writes a test that may throw. The web and
    // native-host roads hold them.
    const all = lowered.module.systems.map((s) => inlineSystem(s, lowered.module.fns));
    const throwing = new Set(moduleDeclarations(lowered.module, all).filter((d) => d.throws).map((d) => d.name));
    const inlined = all.filter((s) => !throwing.has(s.name));
    return emitC(lowered.module, packLayout(lowered.module.comps), inlined, 8);
}

/** A checked-in file derived from the fixture. Regenerate them all with
 *  `ESTELLA_AOT_WRITE=1 pnpm --filter @estella/sdk test aot-conformance`. */
function artifact(dir: string, name: string, want: string): void {
    const at = path.join(dir, name);
    if (WRITE) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(at, want);
        return;
    }
    expect(existsSync(at), `${name} is missing — regenerate with ESTELLA_AOT_WRITE=1`).toBe(true);
    // Normalised: git may have handed the working tree CRLF, and the difference
    // is not one anybody wants a diff about.
    const have = readFileSync(at, 'utf8').replace(/\r\n/g, '\n');
    expect(have, `${name} is stale — regenerate with ESTELLA_AOT_WRITE=1`).toBe(want);
}

/**
 * The fixture as a PROJECT imports it.
 *
 * A project's scripts import `esengine`; this file imports the SDK by relative
 * path so the suite and the compiler can both read it. The bodies must not
 * diverge, so the imports are rewritten and nothing else is touched.
 */
function projectSystems(): string {
    const RELATIVE = /^import \{([^}]*)\} from '\.\.\/\.\.\/src\/[^']*';$/;
    const names: string[] = [];
    const out: string[] = [];
    let at = -1;
    for (const line of readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
        const m = RELATIVE.exec(line);
        if (m === null) {
            out.push(line);
            continue;
        }
        for (const n of m[1]!.split(',')) if (n.trim() !== '') names.push(n.trim());
        if (at === -1) at = out.push('') - 1;
    }
    expect(names.length, 'the fixture imports the SDK by relative path').toBeGreaterThan(0);
    out[at] = `import { ${names.join(', ')} } from 'esengine';`;
    return [
        '// GENERATED from sdk/tests/fixtures/conformance-systems.ts — do not edit.',
        '// The same systems, with the imports a PROJECT writes. Regenerate with',
        '// ESTELLA_AOT_WRITE=1 pnpm --filter @estella/sdk test aot-conformance.',
        ...out,
    ].join('\n');
}

/** The seed world, where the project that plays it can read it. */
function projectSeed(): string {
    return [
        '// GENERATED from sdk/tests/aot-conformance.test.ts — do not edit.',
        '// The world the checked-in trace was recorded over.',
        '',
        'export const SEED: readonly (readonly [number, number])[] = [',
        ...SEEDS.map(([x, speed]) => `    [${x}, ${speed}],`),
        '];',
        '',
        '/** The population an event feeds and a command removes. */',
        `export const DOOMED: readonly number[] = [${DOOMED.join(', ')}];`,
        '',
        `export const FRAMES = ${FRAMES};`,
        '',
    ].join('\n');
}

/** A double as C source. Shortest round-trip: both languages read a decimal to
 *  the NEAREST binary64, so what JS prints is the number C gets back. `-0` is
 *  the one value JS prints without its sign, and `-speed` can produce it. */
function cDouble(v: number): string {
    if (Object.is(v, -0)) return '-0.0';
    const s = String(v);
    return /[.eE]/.test(s) ? s : `${s}.0`;
}

/** The handshake the harness compares the artifact's own baked numbers against.
 *  From the same function the artifact's come from, so the harness carries no
 *  second opinion about what this engine or this build is. */
function handshakeHeader(h: { engineAbi: string; moduleContract: string }): string {
    return [
        '/* GENERATED by sdk/tests/aot-conformance.test.ts — do not edit. */',
        '/* The contract half of the handshake. The width half is the harness. */',
        `#define ES_CONF_EXPECTED_CONTRACT_HASH 0x${h.engineAbi}ULL`,
        '/* And which BUILD the artifact beside this one is. */',
        `#define ES_CONF_EXPECTED_MODULE_CONTRACT 0x${h.moduleContract}ULL`,
        '',
    ].join('\n');
}

/**
 * The interpreter's answer, as a header the native harness includes.
 *
 * The point is WHOSE answer it is: the harness held a twin loop written in C++,
 * which only ever asked whether two C-family readings of one struct agree.
 * This asks what the author's closure does.
 */
function traceHeader(run: { trace: Trace; delta: number }): string {
    return [
        '/* GENERATED by sdk/tests/aot-conformance.test.ts — do not edit. */',
        '/* What the INTERPRETER makes of sdk/tests/fixtures/conformance-systems.ts,',
        '   frame by frame, so a divergence names the frame it began on. */',
        '#ifndef ESTELLA_CONFORMANCE_TRACE_H',
        '#define ESTELLA_CONFORMANCE_TRACE_H',
        '',
        `#define ES_CONF_ENTITIES ${SEEDS.length}u`,
        `#define ES_CONF_FRAMES ${FRAMES}u`,
        '/* x, speed, bounces — ConfMover in declaration order, which is the order',
        '   the ABI lays a script record out in. */',
        '#define ES_CONF_FIELDS 3u',
        '/* The delta the interpreter was handed, rather than the one it asked for. */',
        `#define ES_CONF_DELTA ${cDouble(run.delta)}`,
        '',
        'static const double ES_CONF_SEED[ES_CONF_ENTITIES][ES_CONF_FIELDS] = {',
        ...SEEDS.map(([x, speed]) => `    { ${cDouble(x)}, ${cDouble(speed)}, 0.0 },`),
        '};',
        '',
        '/* After each frame, both systems having run in the order the schedule has',
        '   them: ConfDrift, then ConfClamp. */',
        'static const double ES_CONF_EXPECT[ES_CONF_FRAMES][ES_CONF_ENTITIES][ES_CONF_FIELDS] = {',
        ...run.trace.flatMap((frame, f) => [
            `    { /* frame ${f} */`,
            ...frame.map((m) => `        { ${m.map(cDouble).join(', ')} },`),
            '    },',
        ]),
        '};',
        '',
        '#endif',
        '',
    ].join('\n');
}

/**
 * The third road's inputs, written where a C++ harness can build them.
 *
 * Not behind emsdk: this is the compiler and the interpreter, and a machine
 * without emscripten still has to notice that the checked-in artifacts have
 * gone stale — otherwise the only gate on them is a road it cannot walk.
 */
describe('the inputs a loading host builds against', () => {
    it('the C the compiler makes of the fixture, at the loading width', () => {
        const c = nativeArtifact();
        artifact(NATIVE_DIR, 'estella_offsets.h', c.offsets);
        artifact(NATIVE_DIR, 'systems.c', c.source);
        artifact(NATIVE_DIR, 'systems_decl.c', c.decls);
        artifact(NATIVE_DIR, 'handshake.h', handshakeHeader(c.handshake));
    });

    it('and the answer the interpreter gives, for the harness to hold it against', async () => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const run = await play(null);
        // A seed world that ends where it started proves nothing on any road.
        expect(run.trace[FRAMES - 1]).not.toEqual(run.trace[0]);
        artifact(NATIVE_DIR, 'trace.h', traceHeader(run));
        // The same answer for a reader that is not a C compiler: the native
        // host road is driven from JS, and re-parsing the header there would be
        // a second reading of one number rather than the number.
        artifact(NATIVE_DIR, 'trace.json', `${JSON.stringify({
            delta: run.delta,
            fields: ['x', 'speed', 'bounces'],
            seed: SEEDS.map(([x, speed]) => [x, speed, 0]),
            frames: run.trace,
            // The resource a twin WROTE, read back out of the world. A road that
            // never copied the mirror back leaves it at its default while every
            // row above still agrees, which is why it is traced separately.
            resourceFields: ['bounces', 'frames', 'census'],
            resource: run.resource,
            // What a `Changed(Mover)` filter matched after each frame. Nothing
            // in the values above shows a tick, and a road that stopped marking
            // them agrees with every other column.
            ticks: run.ticks,
            // The population an event fed and a command emptied. The despawn is
            // the one effect no field of any surviving row can show.
            popFields: ['alive', 'ttl'],
            pop: run.pop,
            // What the probe wrote back before its helper threw, and what each frame threw: a road that dropped
            // the throw, or the writes before it, disagrees here and nowhere else.
            probeFields: ['marks'],
            probe: run.probe,
            throws: run.throws,
            // What the system holding arrays, objects and text left in its resource.
            heapFields: ['heaviest', 'chars'],
            heap: run.heap,
        }, null, 2)}\n`);
    });

    // The third road runs the fixture as a shipped game, so it needs the source
    // as a project holds one. Generated rather than copied: a hand-kept twin is
    // the thing this whole differential exists to not have.
    it('and the fixture as a project imports it', () => {
        artifact(PROJECT_DIR, 'systems.generated.ts', projectSystems());
        artifact(PROJECT_DIR, 'seed.generated.ts', projectSeed());
    });
});
