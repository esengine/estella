// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    wechatEntry.ts
 * @brief   Setup every WeChat entry runs before handing the SDK over.
 *
 * A call rather than module side effects, which bundlers drop from the shared base (see webEntry.ts).
 */
import { setPlatform } from '../platform';
import { wechatAdapter, initWeChatPlatform } from '../platform/wechat';
import { ensureBuiltinComponentsRegistered, markEngineComponentBaseline } from '../ecs/component';
import { ensureBuiltinAiRegistrations } from '../ai/builtins';

export function installWeChatEntry(): void {
    initWeChatPlatform();
    setPlatform(wechatAdapter);
    ensureBuiltinComponentsRegistered();
    ensureBuiltinAiRegistrations();
    markEngineComponentBaseline();
}
