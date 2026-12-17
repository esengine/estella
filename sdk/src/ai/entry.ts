// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    entry.ts
 * @brief   The `esengine/ai` entry: the barrel, and the call that installs it.
 *
 * The call is not at the end of `./index`: other modules import that barrel, so it lands in a shared chunk, where a
 * bundler that treats chunks as side-effect free drops a top-level call. An entry module's own statements are kept.
 */
export * from './index';

import { registerAiSupport } from './aiSupport';

registerAiSupport();
