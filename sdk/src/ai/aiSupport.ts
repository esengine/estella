// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    aiSupport.ts
 * @brief   Registers the AI runtimes and loaders with the core, for builds that ship gameplay AI.
 *
 * The action vocabulary (`aiRegistry`) stays in the core: event bindings and UI controllers write verbs into it
 * without any of these runtimes.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { addAssetLoader } from '../asset/optionalLoaders';
// From each plugin's own module, not from './index': the barrel calls this at
// the end of its own evaluation, and a support module that reads the barrel back
// is a cycle whose bindings are not ready when the call lands.
import { NavPlugin } from './nav/NavPlugin';
import { FsmPlugin } from './fsm/FsmPlugin';
import { BtPlugin } from './bt/BtPlugin';
import { PerceptionPlugin } from './perception/PerceptionPlugin';
import { FsmAssetLoader } from '../asset/loaders/FsmAssetLoader';
import { BtAssetLoader } from '../asset/loaders/BtAssetLoader';

export function registerAiSupport(): void {
  addEntryPlugin('ai:nav', () => new NavPlugin());
  addEntryPlugin('ai:fsm', () => new FsmPlugin());
  addEntryPlugin('ai:bt', () => new BtPlugin());
  addEntryPlugin('ai:perception', () => new PerceptionPlugin());
  addAssetLoader('fsm', () => new FsmAssetLoader() as never);
  addAssetLoader('bt', () => new BtAssetLoader() as never);
}
