// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aot-module-stack.test.ts
 * @brief   A compiled module's C stack is a block of the engine's heap.
 *
 * @details Its linker starts the stack at a fixed address in the first 64 KiB,
 *          which in memory shared with the engine is the engine's static data.
 *          The loader moves it to a block it allocates, before anything runs.
 */
import { describe, it, expect } from 'vitest';
import { AOT_STACK_BYTES, giveModuleStack, moduleImports } from '../src/ecs/aot/moduleStack';
import type { WasmHeap } from '../src/ecs/WasmPoolMemory';

function heap(): WasmHeap & { allocated: number[]; freed: number[] } {
    const allocated: number[] = [];
    const freed: number[] = [];
    return {
        allocated, freed,
        HEAPU8: new Uint8Array(0),
        _malloc(size: number) { allocated.push(size); return 1_000_003; },
        _free(ptr: number) { freed.push(ptr); },
    };
}

describe('a compiled module\'s stack', () => {
    it('is moved to a block of the engine heap, its top 16-byte aligned, its limits that block', () => {
        const h = heap();
        const calls: string[] = [];
        const stack = giveModuleStack(h, {
            _emscripten_stack_restore: (sp: number) => calls.push(`restore ${sp}`),
            emscripten_stack_set_limits: (base: number, end: number) => calls.push(`limits ${base} ${end}`),
        });
        expect(h.allocated).toEqual([AOT_STACK_BYTES + 16]);
        const top = (1_000_003 + 15 + AOT_STACK_BYTES) & ~15;
        expect(top % 16).toBe(0);
        expect(top).toBeLessThanOrEqual(1_000_003 + 16 + AOT_STACK_BYTES);
        expect(calls).toEqual([`restore ${top}`, `limits ${top} ${(1_000_003 + 15) & ~15}`]);
        stack!.dispose();
        stack!.dispose();
        expect(h.freed).toEqual([1_000_003]);
    });

    it('is left alone by a module that exports no way to move it', () => {
        const h = heap();
        expect(giveModuleStack(h, {})).toBeNull();
        expect(h.allocated).toEqual([]);
    });

    it('holds the module\'s state above the stack, sized by the module and written by it once placed', () => {
        const h = heap();
        const calls: string[] = [];
        giveModuleStack(h, {
            _emscripten_stack_restore: (sp: number) => calls.push(`restore ${sp}`),
            emscripten_stack_set_limits: (base: number) => calls.push(`limits ${base}`),
            es_state_bytes: () => 200,
            es_state_init: () => calls.push('init'),
        });
        expect(h.allocated).toEqual([AOT_STACK_BYTES + 16 + 200]);
        const top = (1_000_003 + 15 + AOT_STACK_BYTES) & ~15;
        expect(top + 200).toBeLessThanOrEqual(1_000_003 + AOT_STACK_BYTES + 16 + 200);
        expect(calls).toEqual([`restore ${top}`, `limits ${top}`, 'init']);
    });

    it('imports the engine\'s allocator, and writes a number\'s text as a string of count 1 on its heap', () => {
        const memory = new WebAssembly.Memory({ initial: 1 });
        let next = 1024;
        const freed: number[] = [];
        const env = moduleImports({
            memory, HEAPU8: new Uint8Array(memory.buffer),
            _malloc: (n: number) => { const at = next; next += (n + 15) & ~15; return at; },
            _free: (p: number) => { freed.push(p); },
        });
        const at = (env['es_heap_num_str'] as (x: number) => number)(-1.5e-7);
        const view = new DataView(memory.buffer);
        expect(view.getUint32(at, true)).toBe(1);
        const len = view.getUint32(at + 4, true);
        const units = view.getUint32(at + 8, true);
        expect(units).toBe(at + 12);
        expect(String.fromCharCode(...Array.from({ length: len }, (_, i) => view.getUint16(units + 2 * i, true)))).toBe(String(-1.5e-7));
        (env['es_heap_free'] as (p: number) => void)(at);
        expect(freed).toEqual([at]);
        // The units of a text in the other case, a lone half kept as it is.
        const text = 'stra\u00dfe \ud800';
        for (let i = 0; i < text.length; i++) view.setUint16(512 + 2 * i, text.charCodeAt(i), true);
        for (const upper of [1, 0]) {
            const cased = (env['es_heap_case'] as (u: number, n: number, up: number) => number)(512, text.length, upper);
            const n = view.getUint32(cased + 4, true);
            expect(String.fromCharCode(...Array.from({ length: n }, (_, i) => view.getUint16(view.getUint32(cased + 8, true) + 2 * i, true)))).toBe(upper ? text.toUpperCase() : text.toLowerCase());
        }
    });
});
