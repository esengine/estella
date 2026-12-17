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
import { AOT_STACK_BYTES, giveModuleStack } from '../src/ecs/aot/moduleStack';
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
        const top = (1_000_003 + AOT_STACK_BYTES) & ~15;
        expect(top % 16).toBe(0);
        expect(top).toBeLessThanOrEqual(1_000_003 + AOT_STACK_BYTES);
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
});
