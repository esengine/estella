// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  index.ts
 * @brief `esengine/debug-channel`: importing it gives a development build its line to the editor.
 *
 * The export adds the import only to a package that names an editor.
 */
import { registerDebugChannelSupport } from './debugChannelSupport';

registerDebugChannelSupport();
