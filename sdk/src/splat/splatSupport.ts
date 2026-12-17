// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    splatSupport.ts
 * @brief   Registers the Splat shader and the Gaussian splat plugin for builds that ship splats.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { registerBuiltinShaderTemplate } from '../render/builtinShaders';
import { SPLAT_SHADER_TEMPLATE } from './splatShader';
import { GaussianSplatPlugin } from './splatPlugin';

export function registerSplatSupport(): void {
    registerBuiltinShaderTemplate(SPLAT_SHADER_TEMPLATE);
    addEntryPlugin('splat', () => new GaussianSplatPlugin());
}
