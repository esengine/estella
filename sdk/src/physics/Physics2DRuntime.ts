// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Physics2DRuntime.ts
 * @brief   Resource holding the 2D physics wasm module and its load promise.
 */

import { defineResource } from '../ecs/resource';
import type { PhysicsWasmModule } from './PhysicsModuleLoader';

export interface Physics2DRuntimeData {
    /** Null until the init promise resolves. */
    module: PhysicsWasmModule | null;
    /** Null before the plugin is installed. */
    initPromise: Promise<void> | null;
}

export const Physics2DRuntime = defineResource<Physics2DRuntimeData>(
    { module: null, initPromise: null },
    'Physics2DRuntime',
);
