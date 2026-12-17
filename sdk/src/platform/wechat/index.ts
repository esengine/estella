// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   WeChat MiniGame platform: the family adapter plus the WXWebAssembly polyfill.
 */

/// <reference types="minigame-api-typings" />

import { MiniGamePlatformAdapter, installMiniGamePlatform } from '../minigame';
import { polyfillWebAssembly } from './wasm';
import { wechatProfile } from './profile';

// =============================================================================
// Adapter
// =============================================================================

export const wechatAdapter = new MiniGamePlatformAdapter(wechatProfile);

// =============================================================================
// Initialization
// =============================================================================

let initialized = false;

/** Call this at the entry point of your game (see index.wechat.ts). */
export function initWeChatPlatform(): void {
    if (initialized) return;
    initialized = true;

    // The exported adapter is the one installed: its fs manager and input bindings
    // must not be split across two instances.
    polyfillWebAssembly();
    installMiniGamePlatform(wechatProfile, wechatAdapter);
}

// =============================================================================
// Export
// =============================================================================

export { polyfillWebAssembly };
export { wechatProfile };
export {
    wxReadFile,
    wxReadTextFile,
    wxReadFileSync,
    wxReadTextFileSync,
    wxFileExists,
    wxFileExistsSync,
    wxWriteFile,
} from './fs';
export { wxLoadImage, wxGetImagePixels, wxLoadImagePixels, type ImageLoadResult } from './image';
