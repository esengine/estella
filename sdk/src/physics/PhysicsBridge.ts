// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PhysicsBridge.ts
 * @brief   The 2D physics module's WASM bridge; calls through `bridge.module` stop after a terminal abort.
 *
 * The module has its own emscripten runtime and `onAbort`, so it is its own health module.
 */

import { WasmBridge } from '../wasm/WasmBridge';
import type { PhysicsWasmModule } from './PhysicsModuleLoader';

export class PhysicsBridge extends WasmBridge<PhysicsWasmModule> {
    protected readonly label = 'physics';
}
