// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    entry.ts
 * @brief   The `esengine/tilemap` entry: the barrel plus the call that installs it.
 *
 * The call is not in `./index`: other modules import that barrel, so it lands in a shared
 * chunk, where a bundler that treats chunks as side-effect free drops top-level calls.
 */
export * from './index';

import { registerTilemapSupport } from './tilemapSupport';

registerTilemapSupport();
