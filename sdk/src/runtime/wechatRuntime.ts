// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    wechatRuntime.ts
 * @brief   WeChat's binding of the vendor-neutral mini-game runtime: only the default wasm path.
 */

import { initMiniGameRuntime, type MiniGameRuntimeConfig } from './miniGameRuntime';

/** The wasm emitted by `build -t wechat`. */
const WECHAT_ENGINE_WASM = 'wasm/esengine.wxgame.wasm';

export interface WeChatRuntimeConfig extends Omit<MiniGameRuntimeConfig, 'engineWasmPath'> {
    /** Package-relative; the exporter always passes it, since only it knows which glue it shipped. */
    engineWasmPath?: string;
}

export function initWeChatRuntime(config: WeChatRuntimeConfig): Promise<void> {
    return initMiniGameRuntime({ ...config, engineWasmPath: config.engineWasmPath ?? WECHAT_ENGINE_WASM });
}
