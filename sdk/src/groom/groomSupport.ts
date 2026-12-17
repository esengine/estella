// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    groomSupport.ts
 * @brief   Registers the Strands shader and groom plugin for builds that ship grooms.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { registerBuiltinShaderTemplate } from '../render/builtinShaders';
import { STRANDS_SHADER_TEMPLATE } from './groomShader';
import { GroomPlugin } from './groomPlugin';

export function registerGroomSupport(): void {
    registerBuiltinShaderTemplate(STRANDS_SHADER_TEMPLATE);
    addEntryPlugin('groom', () => new GroomPlugin());
}
