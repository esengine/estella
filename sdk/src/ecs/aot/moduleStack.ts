// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    moduleStack.ts
 * @brief   A compiled module's C stack, on the engine's heap.
 *
 * @details A standalone wasm module starts its stack pointer at a fixed address
 *          its linker chose (above 1024, the first 64 KiB of memory). In memory
 *          it shares with the engine that range is the engine's own static data,
 *          so a system that keeps anything on its stack (a struct whose address
 *          is taken, an array local, a helper's object) would write over it.
 *          Here the module is given a block of the engine's heap instead, before
 *          it runs anything, and the block is freed with it.
 */
import type { WasmHeap } from '../WasmPoolMemory';

/** Bytes of stack a compiled module gets: systems and the helpers they call keep little on it. */
export const AOT_STACK_BYTES = 256 * 1024;

/** The module's stack placed in a block of `heap`; what lets it go. Null for a module that exports no way to move it. */
export function giveModuleStack(heap: WasmHeap, exports: Readonly<Record<string, unknown>>): { dispose(): void } | null {
    const restore = exports['_emscripten_stack_restore'];
    if (typeof restore !== 'function') return null;
    const block = heap._malloc(AOT_STACK_BYTES + 16);
    if (!block) throw new Error('No room on the engine heap for the compiled systems\' stack');
    // The stack grows down from the top, 16-byte aligned as the wasm C ABI keeps it.
    const top = (block + AOT_STACK_BYTES) & ~15;
    const bottom = (block + 15) & ~15;
    (restore as (sp: number) => void)(top);
    // Where the module tracks its limits (stack checks, and the state a module keeps above its stack), they are this block's.
    const limits = exports['emscripten_stack_set_limits'];
    if (typeof limits === 'function') (limits as (base: number, end: number) => void)(top, bottom);
    let freed = false;
    return {
        dispose() {
            if (freed) return;
            freed = true;
            heap._free(block);
        },
    };
}
