// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  entry.ts — the `esengine/rig2d` entry: the barrel, and the call that installs it.
 *
 * The call is not in `./index`: other modules import that barrel, so it lands in a shared chunk where a bundler
 * that treats chunks as side-effect free drops top-level calls. An entry module's own statements are kept.
 */
export * from './index';

import { registerRig2DSupport } from './rig2dSupport';

registerRig2DSupport();
