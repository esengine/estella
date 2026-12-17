// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    profile.ts
 * @brief   WeChat as a profile of the mini-game platform family.
 *
 * The one override is WASM: WXWebAssembly takes a package path, not bytes.
 */

/// <reference types="minigame-api-typings" />

import type { MiniGameGlobal, MiniGameProfile } from '../minigame';
import type { WasmInstantiateResult } from '../types';
import { wxInstantiateWasm } from './wasm';

export const wechatProfile: MiniGameProfile = {
    id: 'wechat',
    hostLabel: 'WeChat',

    // Lazy, so importing this outside WeChat (bundling, tests) never touches `wx`.
    get global(): MiniGameGlobal {
        return wx as unknown as MiniGameGlobal;
    },

    instantiateWasm(pathOrBuffer: string | ArrayBuffer, imports: WebAssembly.Imports): Promise<WasmInstantiateResult> {
        if (typeof pathOrBuffer !== 'string') {
            throw new Error('WeChat WXWebAssembly requires a file path string, not ArrayBuffer');
        }
        return wxInstantiateWasm(pathOrBuffer, imports);
    },
};
