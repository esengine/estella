// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.wechat.lean.ts
 * @brief   ESEngine SDK - WeChat MiniGame entry with no optional subsystems
 *
 * Same engine as index.wechat, minus Spine, DragonBones, physics, 3D physics and
 * video. A package built on this imports the subpaths its content needs, which
 * installs them; a scene needing one nobody imported loads without it and says so.
 */
import { installWeChatEntry } from './runtime/wechatEntry';

installWeChatEntry();

export * from './index.wechat.base';
