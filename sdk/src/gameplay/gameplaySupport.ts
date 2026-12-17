// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    gameplaySupport.ts
 * @brief   Registers the gameplay runtime with the core, as a call rather than a side effect.
 *
 * Imports the plugin's own module, not './index': reading the barrel back from here is a cycle whose bindings are
 * not ready when the call lands.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { GameplayPlugin } from './GameplayPlugin';

export function registerGameplaySupport(): void {
  addEntryPlugin('gameplay', () => new GameplayPlugin());
}
