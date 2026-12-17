// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.wechat.base.ts
 * @brief   ESEngine SDK - WeChat MiniGame entry, minus the optional subsystems
 */

export * from './core';
export * from './runtime/webAppFactory';

export {
    wxReadFile,
    wxReadTextFile,
    wxFileExists,
    wxFileExistsSync,
    wxWriteFile,
    wxLoadImage,
    wxGetImagePixels,
    wxLoadImagePixels,
    type ImageLoadResult,
} from './platform/wechat';

export {
    initWeChatRuntime,
    type WeChatRuntimeConfig,
} from './runtime/wechatRuntime';

// The host as data: spread it to keep everything but the one thing you replace.
export { wechatProfile } from './platform/wechat';

// A package installs the platform by calling this: a module side effect can be
// dropped by a bundler. Idempotent.
export { initWeChatPlatform } from './platform/wechat';

// The generated entry calls it after the platform is installed.
export { installMiniGameWorkers } from './platform/minigame/workers';
