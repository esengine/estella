// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    WasmPoolMemory.ts
 * @brief   Component rows on the engine's wasm heap, where compiled code reads them.
 * @details Heap growth detaches views, so a block is named by offset and its view fetched fresh.
 */

import type { PoolBlock, PoolMemory } from './ScriptPool';

/** What this needs of the engine module: an allocator and its heap. */
export interface WasmHeap {
    readonly allocatorIdentity?: object;
    _malloc(size: number): number;
    _free(ptr: number): void;
    /** The live view. Emscripten replaces this object when the heap grows. */
    readonly HEAPU8: Uint8Array;
}

/**
 * Rows on the engine's heap. `byteOffset` is a wasm address, which is what makes
 * a pool's `span()` directly usable by compiled code.
 */
export class WasmPoolMemory implements PoolMemory {
    readonly allocatorIdentity: object;
    constructor(private readonly heap: WasmHeap) {
        this.allocatorIdentity = heap.allocatorIdentity ?? heap;
    }

    alloc(bytes: number): PoolBlock {
        // Eight-aligned because a row's fields are f64 and an unaligned typed
        // array view is a range error rather than a slow read.
        const size = (bytes + 7) & ~7;
        const at = this.heap._malloc(size);
        if (at === 0) throw new Error(`ScriptPool: the wasm heap refused ${size} bytes`);
        return { buffer: this.heap.HEAPU8.buffer, byteOffset: at, byteLength: size };
    }

    release(block: PoolBlock): void {
        this.heap._free(block.byteOffset);
    }

    /**
     * The block's buffer as it is NOW. After a growth the one handed out at
     * `alloc` is detached and this is a different object holding the same bytes
     * at the same offset.
     */
    current(block: PoolBlock): ArrayBufferLike {
        void block;
        return this.heap.HEAPU8.buffer;
    }
}
