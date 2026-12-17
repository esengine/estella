// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    wasmScratch.ts
 * @brief   Exception-safe transient allocation on the WASM heap.
 */

/** Minimal slice of an emscripten module: just the heap allocator. */
export interface WasmAllocator {
    _malloc(size: number): number;
    _free(ptr: number): void;
}

/**
 * The callback's return type, or `never` if it is async. An `async` callback
 * returns at its first `await`, so the frees run while it is suspended and every
 * pointer it holds dangles when it resumes — corrupted data, not a crash.
 */
type Sync<R> = R extends PromiseLike<unknown> ? never : R;

/**
 * Run `fn` with a scratch allocator and free everything it allocated when it returns or throws, e.g.
 * `withScratch(module, alloc => { const ptr = alloc(n); module.HEAPU8.set(bytes, ptr); return upload(ptr, n); })`.
 * `fn` must be synchronous.
 */
export function withScratch<R>(
    mod: WasmAllocator,
    fn: (alloc: (size: number) => number) => Sync<R>,
): R {
    const ptrs: number[] = [];
    const alloc = (size: number): number => {
        const p = mod._malloc(size);
        if (p) ptrs.push(p);
        return p;
    };
    try {
        return fn(alloc) as R;
    } finally {
        for (let i = ptrs.length - 1; i >= 0; i--) {
            mod._free(ptrs[i]!);
        }
    }
}

/**
 * Convenience for the single-buffer case: allocate `size` bytes, run `fn` with
 * the pointer, and free it on exit (normal or throw).
 */
export function withMalloc<R>(
    mod: WasmAllocator,
    size: number,
    fn: (ptr: number) => Sync<R>,
): R {
    return withScratch<R>(mod, alloc => fn(alloc(size)));
}
