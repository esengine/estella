// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    SpineBridge.ts
 * @brief   The guarded bridge to a version-specific Spine side module.
 */

import { WasmBridge } from '../wasm/WasmBridge';
import type { SpineWrappedAPI } from './SpineModuleLoader';

/**
 * Guards a version-specific spine side module's wrapped API. The call surface
 * (`SpineWrappedAPI`, all functions) is guarded; its abort-authoritative module
 * is the raw side module, which owns the heap, allocator, and `onAbort`.
 */
export class SpineModuleBridge extends WasmBridge<SpineWrappedAPI> {
    protected readonly label = 'spine';
}
