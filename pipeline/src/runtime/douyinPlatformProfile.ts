// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    douyinPlatformProfile.ts
 * @brief   The export profile's `runtimeProfileModule` for a Douyin package.
 *
 * Built-in vendors use the same door as project-authored ones: `esengine/minigame` installs nothing until the generated
 * entry names a host, so no vendor needs an SDK entry of its own.
 */
import { douyinProfile } from 'esengine/douyin';

export default douyinProfile;
