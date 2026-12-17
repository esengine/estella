// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    worldgenSupport.ts
 * @brief   What a build that ships generated worlds registers with the core, as a call rather than an import side effect.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { addAssetLoader } from '../asset/optionalLoaders';
import { WorldGenPlugin } from './worldgenPlugin';
import { WorldRulesAssetLoader } from './rulesAsset';

export function registerWorldGenSupport(): void {
    addEntryPlugin('worldgen', () => new WorldGenPlugin());
    addAssetLoader('worldgen', () => new WorldRulesAssetLoader());
}
