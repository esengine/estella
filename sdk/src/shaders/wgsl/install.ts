// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    install.ts
 * @brief   Installs the WGSL transpiler on shader compilation.
 */
import { installWgslTwinSource } from '../../render/material';
import { withWgslTwin } from './twin';

/**
 * Called by an entry that draws through WebGPU: a module imported only for its side effect would be dropped (see
 * rolldown.config.js).
 */
export function installWgslTranspiler(): void {
    installWgslTwinSource(withWgslTwin);
}
