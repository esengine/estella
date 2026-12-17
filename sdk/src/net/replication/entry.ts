// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    entry.ts
 * @brief   The `esengine/replication` entry: the barrel, and the call that installs it.
 *
 * The call is not in `./index`: a barrel other modules import lands in a shared
 * chunk, where a bundler may drop a top-level call. See timeline/entry.ts.
 */
export * from './index';

import { registerReplicationSupport } from './replicationSupport';

registerReplicationSupport();
