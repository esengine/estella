// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    moduleHealth.ts
 * @brief   Terminal-abort tracking for the C++/WASM boundary.
 *
 * With `-fno-exceptions` a C++ failure calls `abort()` and kills the module for
 * good, with no JS exception; this flag lets boundary calls throw
 * {@link WasmModuleAborted} instead of touching undefined memory.
 */

/** Thrown when a boundary call is attempted on a WASM module that has aborted. */
export class WasmModuleAborted extends Error {
    readonly context: string;
    readonly reason: string | undefined;

    constructor(context: string, reason?: string, cause?: unknown) {
        super(
            `WASM module aborted; refusing to call into it (${context})` +
            (reason ? `: ${reason}` : ''),
        );
        this.name = 'WasmModuleAborted';
        this.context = context;
        this.reason = reason;
        if (cause !== undefined) {
            (this as { cause?: unknown }).cause = cause;
        }
    }
}

interface ModuleHealth {
    aborted: boolean;
    reason?: string;
    guardInstalled?: boolean;
}

// Health is keyed by module identity so multiple modules (main, side-modules,
// test mocks) are tracked independently and state is GC'd with the module.
const healthByModule = new WeakMap<object, ModuleHealth>();

function stateOf(module: object): ModuleHealth {
    let s = healthByModule.get(module);
    if (!s) {
        s = { aborted: false };
        healthByModule.set(module, s);
    }
    return s;
}

/** Mark a module as aborted (terminal). Idempotent; keeps the first reason. */
export function markModuleAborted(module: object, reason?: string): void {
    const s = stateOf(module);
    if (!s.aborted) {
        s.aborted = true;
        s.reason = reason;
    }
}

/** True if the module has aborted. False for null/undefined (nothing to call). */
export function isModuleAborted(module: object | null | undefined): boolean {
    return module ? stateOf(module).aborted : false;
}

export function throwIfModuleAborted(module: object | null | undefined, context: string): void {
    if (!module) return;
    const s = stateOf(module);
    if (s.aborted) {
        throw new WasmModuleAborted(context, s.reason);
    }
}

/** Hooks `Module.onAbort`, still calling any existing handler. Idempotent per module. */
export function installAbortGuard(module: object): void {
    const s = stateOf(module);
    if (s.guardInstalled) return;
    s.guardInstalled = true;

    const m = module as { onAbort?: (what: unknown) => void };
    const prev = typeof m.onAbort === 'function' ? m.onAbort.bind(m) : null;
    m.onAbort = (what: unknown): void => {
        markModuleAborted(module, what === null || what === undefined ? undefined : String(what));
        if (prev) prev(what);
    };
}
