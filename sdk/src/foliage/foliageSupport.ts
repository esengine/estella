// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    foliageSupport.ts
 * @brief   What a build that ships foliage registers with the core, as a call rather than an import side effect.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { registerBuiltinShaderTemplate } from '../render/builtinShaders';
import { FOLIAGE_SHADER_TEMPLATE } from './foliageShader';
import { FoliagePlugin } from './foliagePlugin';
import { PlacedFoliagePlugin } from './placedFoliage';

export function registerFoliageSupport(): void {
    registerBuiltinShaderTemplate(FOLIAGE_SHADER_TEMPLATE);
    addEntryPlugin('foliage', () => new FoliagePlugin());
    addEntryPlugin('placedFoliage', () => new PlacedFoliagePlugin());
}
