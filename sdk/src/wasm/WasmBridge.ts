// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    WasmBridge.ts
 * @brief   Single base class for every SDK→WASM subsystem bridge.
 *
 * `bridge.module` is a guarded view with the raw module's type: every function
 * call throws {@link WasmModuleAborted} after an abort. Non-function properties
 * (read live across heap growth) and `_malloc`/`_free` (which `withScratch` calls
 * in its `finally` after an abort) pass through unguarded.
 */

import {
    installAbortGuard,
    isModuleAborted,
    throwIfModuleAborted,
    WasmModuleAborted,
} from './moduleHealth';

/** Properties that must reach the raw module untouched (allocator infra). */
function isAllocatorProp(prop: PropertyKey): boolean {
    return prop === '_malloc' || prop === '_free';
}

/**
 * Base class for a subsystem's bridge to its WASM module. Subclasses only
 * declare a {@link label} for diagnostics.
 *
 * @typeParam M - the module's call-surface type (e.g. `PhysicsWasmModule`).
 */
export abstract class WasmBridge<M extends object> {
    /** Short subsystem name used in {@link WasmModuleAborted} diagnostics. */
    protected abstract readonly label: string;

    private raw_: M | null = null;
    private guarded_: M | null = null;

    /**
     * Bind to a freshly loaded module; calling again rebinds.
     *
     * @param healthModule   the abort-authoritative module; defaults to `module`.
     */
    connect(module: M, healthModule: object = module): void {
        this.raw_ = module;
        installAbortGuard(healthModule);
        this.guarded_ = this.makeGuarded_(module, healthModule);
    }

    /** Subsequent `module` access throws until reconnected. */
    disconnect(): void {
        this.raw_ = null;
        this.guarded_ = null;
    }

    get connected(): boolean {
        return this.raw_ !== null;
    }

    /** @throws if the bridge is not connected. */
    get module(): M {
        if (!this.guarded_) {
            throw new Error(`${this.label} bridge is not connected to a WASM module`);
        }
        return this.guarded_;
    }

    /** The unguarded module, or null. Prefer {@link module}: allocator and HEAP views already pass through it. */
    get raw(): M | null {
        return this.raw_;
    }

    private makeGuarded_(module: M, health: object): M {
        const label = this.label;
        // Wrappers are cached so a call costs a proxy get and a Map lookup, not a closure.
        const wrappers = new Map<PropertyKey, (...args: unknown[]) => unknown>();

        return new Proxy(module, {
            get(target, prop): unknown {
                // Read with `target` as receiver so any getter (e.g. a side
                // module's HEAPF32 proxy getter) resolves against the module.
                const value = Reflect.get(target, prop, target);
                if (typeof value !== 'function' || isAllocatorProp(prop)) {
                    return value;
                }
                let wrapped = wrappers.get(prop);
                if (!wrapped) {
                    const fn = value as (...args: unknown[]) => unknown;
                    const op = `${label}.${typeof prop === 'string' ? prop : String(prop)}`;
                    wrapped = (...args: unknown[]): unknown => {
                        throwIfModuleAborted(health, op);
                        try {
                            return fn.apply(target, args);
                        } catch (err) {
                            // This call aborted the module: throw rather than return undefined memory.
                            if (isModuleAborted(health)) {
                                throw new WasmModuleAborted(op, undefined, err);
                            }
                            throw err;
                        }
                    };
                    wrappers.set(prop, wrapped);
                }
                return wrapped;
            },
        }) as M;
    }
}
