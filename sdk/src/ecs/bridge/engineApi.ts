// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ecs/engineApi.ts
 * @brief   The engine core's entry points under one set of names, wasm module or native bindings.
 * @details Both come from the same C++ declarations. Members are optional, so call `api.uiLayout_update?.(…)`.
 */

import type { App } from '../../app/app';
import type { NativeEngineApi } from './nativeEngineApi.generated';
import type { NativeHeap } from './nativeHeap';

/**
 * The engine surface a plugin may call, from either core: the entry points plus
 * the heap they marshal bulk data through. A wasm module answers both by
 * construction; a native host answers the heap from its arena (see nativeHeap.ts),
 * so a plugin that writes a tile array and passes an offset works on both.
 */
export type EngineApi = NativeEngineApi & Partial<NativeHeap>;

let native_: EngineApi | null = null;

/** Install the native host's engine API (by the native runtime); null clears it. */
export function setNativeEngineApi(api: EngineApi | null): void {
    native_ = api;
}

/**
 * The engine entry points for this app: the wasm module when there is one, else
 * the native host's bindings. Null only when neither exists (a pure logic host),
 * which every call site already handles by optional-chaining its call.
 */
export function engineApi(app: App): EngineApi | null {
    return (app.wasmModule as EngineApi | null) ?? native_;
}

/**
 * The native host's engine API, for the few callers that sit BELOW an App — the
 * World, which on a device has a registry but no wasm module to reach the engine
 * through. Null on the web (where the module is the answer) and on a logic host.
 */
export function nativeEngineApi(): EngineApi | null {
    return native_;
}

/**
 * The same answer for a world rather than an app, so a caller holding one does
 * not open-code the module-else-native choice this file exists to make. Typed
 * structurally: the World imports this module, not the other way round.
 */
export function worldEngineApi(world: { getWasmModule(): unknown }): EngineApi | null {
    return (world.getWasmModule() as EngineApi | null) ?? native_;
}
