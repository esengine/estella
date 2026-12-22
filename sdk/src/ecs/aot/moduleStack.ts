// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    moduleStack.ts
 * @brief   What a compiled module may own in memory it shares with the engine: nothing of its own placing.
 *
 * @details A standalone wasm module starts its stack pointer at a fixed address
 *          its linker chose (above 1024, the first 64 KiB of memory). In memory
 *          it shares with the engine that range is the engine's own static data,
 *          so a system that keeps anything on its stack (a struct whose address
 *          is taken, an array local, a helper's object) would write over it.
 *          Here the module is given a block of the engine's heap instead, before
 *          it runs anything, and the block is freed with it. Above the stack the
 *          same block holds the module's state (what its language runtime would
 *          otherwise keep in statics: the strings every module may name, and its
 *          literals), which the module writes itself once placed.
 *
 *          The module allocates from the engine's heap too, through the imports
 *          here: an allocator of its own would manage the engine's bytes.
 */
import type { WasmHeap } from '../WasmPoolMemory';

/** Bytes of stack a compiled module gets: systems and the helpers they call keep little on it. */
export const AOT_STACK_BYTES = 256 * 1024;

/** `sizeof(es_str)` on wasm32: a count, a length, the address of the units, which follow it. */
const STR_HEAD = 12;

/** `text` on the engine's heap, as a compiled module's string of count 1. */
function heapText(heap: WasmHeap & { readonly memory: WebAssembly.Memory }, text: string): number {
    const at = heap._malloc(STR_HEAD + 2 * text.length + 2);
    if (!at) throw new Error('No room on the engine heap for a compiled system\'s string');
    // The view after the allocation: the memory may have grown in it.
    const view = new DataView(heap.memory.buffer);
    view.setUint32(at, 1, true);
    view.setUint32(at + 4, text.length, true);
    view.setUint32(at + 8, at + STR_HEAD, true);
    for (let i = 0; i < text.length; i++) view.setUint16(at + STR_HEAD + 2 * i, text.charCodeAt(i), true);
    return at;
}

/**
 * What a compiled module imports from its loader beside the memory: the engine's allocator, Number's toString and,
 * for text past ASCII, toUpperCase and toLowerCase. Those are JS's own, for their tables are data the module may not
 * hold.
 */
export function moduleImports(heap: WasmHeap & { readonly memory: WebAssembly.Memory }): Record<string, WebAssembly.ImportValue> {
    return {
        memory: heap.memory,
        es_heap_alloc: (n: number) => heap._malloc(n),
        es_heap_free: (p: number) => heap._free(p),
        es_heap_num_str: (x: number) => heapText(heap, String(x)),
        es_heap_case: (units: number, n: number, upper: number) => {
            const view = new DataView(heap.memory.buffer);
            let text = '';
            for (let i = 0; i < n; i++) text += String.fromCharCode(view.getUint16((units >>> 0) + 2 * i, true));
            return heapText(heap, upper ? text.toUpperCase() : text.toLowerCase());
        },
    };
}

/**
 * The module's stack placed in a block of `heap`, its state above it and written; what lets the block go. Null
 * for a module that exports no way to move its stack.
 */
export function giveModuleStack(heap: WasmHeap, exports: Readonly<Record<string, unknown>>): { dispose(): void } | null {
    const restore = exports['_emscripten_stack_restore'];
    if (typeof restore !== 'function') return null;
    const sizeOf = exports['es_state_bytes'];
    const stateBytes = typeof sizeOf === 'function' ? ((sizeOf as () => number)() >>> 0) : 0;
    const block = heap._malloc(AOT_STACK_BYTES + 16 + stateBytes);
    if (!block) throw new Error('No room on the engine heap for the compiled systems\' stack');
    // The stack grows down from the top, 16-byte aligned as the wasm C ABI keeps it; the state starts there.
    const top = (block + 15 + AOT_STACK_BYTES) & ~15;
    const bottom = (block + 15) & ~15;
    (restore as (sp: number) => void)(top);
    // Its limits are this block's: where the module finds its state (the stack's base), and stack checks.
    const limits = exports['emscripten_stack_set_limits'];
    if (typeof limits === 'function') (limits as (base: number, end: number) => void)(top, bottom);
    const init = exports['es_state_init'];
    if (typeof init === 'function') {
        if (typeof limits !== 'function') throw new Error('A compiled module with state must export emscripten_stack_set_limits');
        (init as () => void)();
    }
    let freed = false;
    return {
        dispose() {
            if (freed) return;
            freed = true;
            heap._free(block);
        },
    };
}
