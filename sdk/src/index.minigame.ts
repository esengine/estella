// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.minigame.ts
 * @brief   ESEngine SDK — mini-game family entry point, for a vendor the engine
 *          does not ship: `index.minigame.base` with every optional subsystem.
 *          The boot shape is in `index.minigame.base.ts`.
 *
 * @beta    Pre-1.0: the profile contract may still gain fields as vendors beyond
 *          WeChat are brought up against real devices.
 */
import { installOptionalPlugins } from './runtime/optionalPlugins';
import { installMiniGameEntry } from './runtime/minigameEntry';

installMiniGameEntry();
installOptionalPlugins();

export * from './index.minigame.base';
