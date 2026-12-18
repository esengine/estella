// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-context.test.ts
 * @brief   A compiled system, called by the SDK, over the SDK's own rows.
 *
 * @details Everything before this tested one link. This runs the chain: emcc
 *          builds the module, `ScriptPool` holds the components in the same
 *          linear memory, `AotContext` lays out the SysCtx there, and the
 *          exported symbol is called with it. What comes back is compared to the
 *          same loop written in TypeScript.
 *
 *          The module imports the engine's memory and nothing else, so the
 *          memory here stands in for the engine's exactly.
 *
 *          Loud skip without emsdk: a gate that never saw its subject is worse
 *          than a missing one.
 */
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ScriptPool, poolShape } from '../src/ecs/ScriptPool';
import { WasmPoolMemory, type WasmHeap } from '../src/ecs/WasmPoolMemory';
import { AotContext, CMD_DESPAWN } from '../src/ecs/aot/AotContext';
import { AotResources } from '../src/ecs/aot/AotResources';
import type { Entity } from '../src/types';
import { emccPath } from '../../build-tools/utils/emscripten.js';
import { FakeEngine } from './fakeEngine';
import { buildAotModule } from './helpers/aotFade';

const e = (n: number): Entity => n as unknown as Entity;
const N = 16;

/**
 * The rows as the dispatcher hands them over: one flat block in query order,
 * with where each query starts and how many it has. Packing them is
 * `AotDispatch`'s job in a running world; this is the same shape by hand, which
 * is what keeps this test about the ARENA and not about the packer.
 */
function packed(rows: readonly (readonly number[])[]): {
    words: Uint32Array; rowWords: number; offsets: Uint32Array; counts: Uint32Array;
} {
    const width = rows.length > 0 ? rows[0]!.length : 0;
    const words = new Uint32Array(rows.length * width);
    rows.forEach((r, i) => words.set(r, i * width));
    return {
        words, rowWords: rows.length * width,
        offsets: new Uint32Array([0]), counts: new Uint32Array([rows.length]),
    };
}
const FRAMES = 8;

const EMCC = emccPath();

/**
 * The engine, as far as this test needs one: a linear memory and a bump
 * allocator over it. A real module differs in size, not in kind.
 */
/**
 * A hand-written system in the shape the compiler emits. Written out rather than
 * taken from the corpus so the test says what it is testing; the corpus version
 * is held to the same bytes by compiler/tests.
 */
const SYSTEM_C = `#include <stdint.h>
#include <string.h>

typedef uint32_t es_addr_t;
#define ES_PTR(a) ((unsigned char *)(a))

typedef struct EsQueryRows { es_addr_t rows; es_addr_t count; } EsQueryRows;
typedef struct EsCmd { uint32_t kind, a, b, c; } EsCmd;
typedef struct EsSysCtx {
    es_addr_t queries, resources, cmdBuf, cmdCap, cmdCount, events;
} EsSysCtx;

static double ld(const unsigned char *p) { double v; memcpy(&v, p, 8); return v; }
static void st(unsigned char *p, double v) { memcpy(p, &v, 8); }

/* One Mut(Mover) query and one Res(Time): remaining -= delta, and despawn at 0. */
void es_sys_Decay(es_addr_t ctx) {
    const EsSysCtx *c = (const EsSysCtx *)ES_PTR(ctx);
    const EsQueryRows *q = (const EsQueryRows *)ES_PTR(c->queries);
    const es_addr_t *res = (const es_addr_t *)ES_PTR(c->resources);
    unsigned char *time = ES_PTR(res[0]);
    EsCmd *cmds = (EsCmd *)ES_PTR(c->cmdBuf);
    uint32_t *count = (uint32_t *)ES_PTR(c->cmdCount);
    uint32_t n = *count;
    const es_addr_t *rows = (const es_addr_t *)ES_PTR(q[0].rows);
    for (es_addr_t i = 0; i < q[0].count; ++i) {
        const es_addr_t *row = rows + i * 2u;
        unsigned char *m = ES_PTR(row[1]);
        st(m, ld(m) - ld(time));               /* remaining is field 0 */
        if (ld(m) <= 0.0 && n < (uint32_t)c->cmdCap) {
            cmds[n].kind = 1u; cmds[n].a = (uint32_t)row[0];
            cmds[n].b = 0u; cmds[n].c = 0u;
            n += 1u;
        }
    }
    *count = n;
}
`;

const buildModule = (): Uint8Array => buildAotModule(EMCC!, SYSTEM_C, 'es_sys_Decay');

const DEFAULTS = { remaining: 0, rate: 1 };

describe('a compiled system, called by the SDK', () => {
    it('reports whether this gate could run at all', () => {
        if (EMCC) console.log('[aot-context] built and ran a real module');
        else console.warn('[aot-context] NO EMSDK — the chain did NOT run (pnpm emsdk:setup).');
        expect(true).toBe(true);
    });

    it.skipIf(!EMCC)('moves the SDK\'s own rows, exactly as TypeScript does', async () => {
        const engine = new FakeEngine();
        const memory = new WasmPoolMemory(engine);
        const instance = await WebAssembly.instantiate(
            new WebAssembly.Module(buildModule() as unknown as BufferSource),
            { env: { memory: engine.memory } });
        const api = instance.exports as unknown as Record<string, unknown>;
        (api['_initialize'] as (() => void) | undefined)?.();
        const decay = api['es_sys_Decay'] as (ctx: number) => void;

        // The world: rows in the engine's memory, and the same values in a plain
        // object per entity for TypeScript to walk.
        const pool = new ScriptPool(poolShape(DEFAULTS)!, 8, memory);
        const byHand = new Map<number, { remaining: number }>();
        const live: number[] = [];
        for (let i = 1; i <= N; i++) {
            pool.put(e(i), DEFAULTS, { remaining: i * 0.05 });
            byHand.set(i, { remaining: i * 0.05 });
            live.push(i);
        }

        // Time is a host record too, so it needs an address like anything else —
        // and the mirror is what gives it one, in the layout both sides derive
        // from the SDK's own declaration.
        const delta = 1 / 30;
        const time = { delta, elapsed: 0, frameCount: 0, fixedDelta: 1 / 60,
            fixedAlpha: 0, fixedTick: 0, scale: 1, unscaledDelta: 0 };
        const resources = new AotResources(memory, (name) => (name === 'Time' ? time : undefined));

        const ctx = new AotContext(memory);
        for (let f = 0; f < FRAMES; f++) {
            const rows = packed(live.map((id) => [id, pool.address(e(id))!]));
            const at = ctx.build(rows.words, rows.rowWords, rows.offsets, rows.counts,
                [resources.addressOf('Time')!]);
            decay(at);

            // The same loop, in TypeScript, over the plain objects.
            const dead: number[] = [];
            for (const id of live) {
                const row = byHand.get(id)!;
                row.remaining -= delta;
                if (row.remaining <= 0) dead.push(id);
            }

            const commands = ctx.commands();
            expect(commands.map((c) => c.a).sort((a, b) => a - b), `frame ${f} despawns`)
                .toEqual(dead.sort((a, b) => a - b));
            for (const c of commands) expect(c.kind).toBe(CMD_DESPAWN);

            for (const id of live) {
                expect(pool.get(e(id))!['remaining'], `frame ${f} entity ${id}`)
                    .toBe(byHand.get(id)!.remaining);
            }
            // The host applies the commands; the compiled code only records them.
            for (const id of dead) {
                pool.delete(e(id));
                byHand.delete(id);
                live.splice(live.indexOf(id), 1);
            }
        }

        expect(live.length, 'nothing despawned, so the commands proved nothing')
            .toBeLessThan(N);
        expect(live.length, 'everything despawned, so the reads proved nothing')
            .toBeGreaterThan(0);
        ctx.dispose();
    });

    it.skipIf(!EMCC)('a call with no rows is a call, not a crash', async () => {
        const engine = new FakeEngine();
        const memory = new WasmPoolMemory(engine);
        const instance = await WebAssembly.instantiate(
            new WebAssembly.Module(buildModule() as unknown as BufferSource),
            { env: { memory: engine.memory } });
        const api = instance.exports as unknown as Record<string, unknown>;
        (api['_initialize'] as (() => void) | undefined)?.();

        const resources = new AotResources(memory, () => ({ delta: 1 / 30 }));
        const ctx = new AotContext(memory);
        // An empty query still needs a well-formed table: `count` is zero and
        // `rows` must point somewhere the code will not read.
        const none = packed([]);
        (api['es_sys_Decay'] as (c: number) => void)(ctx.build(
            none.words, none.rowWords, none.offsets, none.counts,
            [resources.addressOf('Time')!]));
        expect(ctx.commands()).toEqual([]);
    });
});

/**
 * The event queue's capacity is in doubles (EsEventOut.cap), and the code writes up to it: a capacity larger than
 * the buffer the arena reserved lets a system that sends many events write past it, into the engine's heap.
 */
describe('the event queue an arena lays out', () => {
    it('declares no more room than it reserved', () => {
        const bytes = new Uint8Array(1 << 18);
        const blocks: { at: number; size: number }[] = [];
        let next = 64;
        const heap: WasmHeap = {
            _malloc: (size: number) => { const at = next; next += (size + 15) & ~15; blocks.push({ at, size }); return at; },
            _free: () => {},
            HEAPU8: bytes,
        };
        const ctx = new AotContext(new WasmPoolMemory(heap));
        // Rows growing call by call: a block is kept while it fits, so some call lays out in one nearly full.
        for (let rowWords = 0; rowWords <= 4096; rowWords += 32) {
            const address = ctx.build(new Uint32Array(rowWords), rowWords, new Uint32Array([0]), new Uint32Array([0]), []);
            const words = new Uint32Array(bytes.buffer);
            const header = words[(address >> 2) + 5]!;
            const buf = words[header >> 2]!;
            const cap = words[(header >> 2) + 1]!;
            const block = blocks.find((b) => buf >= b.at && buf < b.at + b.size);
            expect(block, 'the event buffer is in a block the arena allocated').toBeDefined();
            expect(cap).toBeGreaterThan(0);
            expect(buf + cap * 8, `rows of ${rowWords} words`).toBeLessThanOrEqual(block!.at + block!.size);
        }
    });
});

/**
 * A system whose records outgrew the arena's buffers writes the buffer it moved them to back to the header
 * (records.h): the arena reads every record from there and lets that buffer go, once.
 */
describe('records a system moved to a buffer of its own', () => {
    it('are read from where they grew to, and that buffer let go', () => {
        const bytes = new Uint8Array(1 << 18);
        let next = 64;
        const heap: WasmHeap = {
            _malloc: (size: number) => { const at = next; next += (size + 15) & ~15; return at; },
            _free: () => {},
            HEAPU8: bytes,
        };
        const released: number[] = [];
        const ctx = new AotContext(new WasmPoolMemory(heap), (at) => released.push(at));
        ctx.setRecordLengths([1]);
        const address = ctx.build(new Uint32Array(0), 0, new Uint32Array(0), new Uint32Array(0), []);
        const words = new Uint32Array(bytes.buffer);
        const f64 = new Float64Array(bytes.buffer);
        // What the module would do past the room: 300 commands and 400 doubles of events, somewhere of its own.
        const cmds = 1 << 16;
        for (let i = 0; i < 300; i++) words.set([CMD_DESPAWN, 1000 + i, 0, 0], (cmds >> 2) + i * 4);
        words[(address >> 2) + 2] = cmds;
        words[(address >> 2) + 3] = 512;
        words[words[(address >> 2) + 4]! >> 2] = 300;
        const header = words[(address >> 2) + 5]! >> 2;
        const evs = 1 << 17;
        for (let i = 0; i < 200; i++) f64.set([0, i], (evs >> 3) + i * 2);
        words[header] = evs;
        words[header + 1] = 1024;
        words[words[header + 2]! >> 2] = 400;
        const commands = ctx.commands();
        const events = ctx.events();
        expect(commands).toHaveLength(300);
        expect(commands[299]).toEqual({ kind: CMD_DESPAWN, a: 1299 });
        expect(events).toHaveLength(200);
        expect(events[199]).toEqual({ slot: 0, fields: [199] });
        expect(released).toEqual([cmds, evs]);
        // Let go once: read again, the arena's own buffers are back in the header.
        ctx.commands();
        ctx.events();
        expect(released).toHaveLength(2);
    });
});
