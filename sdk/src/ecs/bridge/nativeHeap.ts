// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ecs/nativeHeap.ts
 * @brief   The host's shared ArrayBuffer arena (native/host/heap.hpp) exposed like an emscripten heap.
 * @details Lets `HEAPF32` + `_malloc` + pointer arguments work for physics, tilemaps and spine on native.
 */

/** The heap members a subsystem module interface asks for. */
export interface NativeHeap {
    readonly allocatorIdentity: object;
    HEAPU8: Uint8Array;
    HEAPU16: Uint16Array;
    HEAPU32: Uint32Array;
    HEAPI32: Int32Array;
    HEAPF32: Float32Array;
    HEAPF64: Float64Array;
    _malloc(bytes: number): number;
    _free(offset: number): void;
}

/** The host globals that carry it. */
export const HEAP_BINDINGS = {
    heap: 'es_heap',
    malloc: 'es_malloc',
    free: 'es_free',
} as const;

const allocationDomains = new WeakMap<object, {
    buffer: ArrayBuffer; malloc: unknown; free: unknown; identity: object;
}>();

/** Whether this host bound the heap at all. A core that marshals nothing may not. */
export function hasHeapBindings(scope: Record<string, unknown>): boolean {
    return typeof scope[HEAP_BINDINGS.heap] === 'function'
        && typeof scope[HEAP_BINDINGS.malloc] === 'function'
        && typeof scope[HEAP_BINDINGS.free] === 'function';
}

/**
 * Build the heap views over a host scope (the QuickJS global object; a plain
 * object in tests). Null when the host bound no heap, which every caller treats
 * the way it treats a core that left a subsystem out.
 */
export function createNativeHeap(
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): NativeHeap | null {
    if (!hasHeapBindings(scope)) return null;
    const buffer = (scope[HEAP_BINDINGS.heap] as () => ArrayBuffer | null)();
    if (!buffer) return null;
    const malloc = scope[HEAP_BINDINGS.malloc] as (bytes: number) => number;
    const free = scope[HEAP_BINDINGS.free] as (offset: number) => void;
    let domain = allocationDomains.get(scope);
    if (!domain || domain.buffer !== buffer || domain.malloc !== malloc || domain.free !== free) {
        domain = { buffer, malloc, free, identity: {} };
        allocationDomains.set(scope, domain);
    }
    return {
        allocatorIdentity: domain.identity,
        HEAPU8: new Uint8Array(buffer),
        HEAPU16: new Uint16Array(buffer),
        HEAPU32: new Uint32Array(buffer),
        HEAPI32: new Int32Array(buffer),
        HEAPF32: new Float32Array(buffer),
        HEAPF64: new Float64Array(buffer),
        _malloc: (bytes: number) => malloc(bytes),
        _free: (offset: number) => free(offset),
    };
}
