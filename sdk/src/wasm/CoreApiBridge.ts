// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    CoreApiBridge.ts
 * @brief   Bridge for the core engine module's API facets.
 *
 * Renderer, draw, material, geometry and other facets of the main module share
 * the abort guard through this; `label` keeps diagnostics specific. The dead
 * flag is keyed by module identity, so it is shared with BuiltinBridge.
 */

import type { ESEngineModule } from '../wasm';
import { WasmBridge } from './WasmBridge';

export class CoreApiBridge extends WasmBridge<ESEngineModule> {
    protected readonly label: string;

    constructor(label: string) {
        super();
        this.label = label;
    }
}
