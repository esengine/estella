// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    profile.ts
 * @brief   Douyin as a profile of the mini-game platform family.
 *
 * The one override is wasm: TTWebAssembly takes a package path and, from base library
 * 3.7.0.0, a brotli `.wasm.br` (developer.open-douyin.com, mini-game/develop/framework/
 * basic-function/web-assembly). `pay` is left unset: Douyin's purchase call is not
 * documented here, and a guessed one would charge through a call that does not exist.
 */
import type { MiniGameGlobal, MiniGameProfile } from '../minigame';
import type { WasmInstantiateResult } from '../types';

/** Read lazily: importing this module outside Douyin must not touch it. */
declare const tt: unknown;

interface TTWebAssemblyApi {
    instantiate(path: string, imports: WebAssembly.Imports): Promise<{ instance: WebAssembly.Instance; module: WebAssembly.Module }>;
}

/** Base library 3.7.0.0+. Read off the global so bundling and tests never touch it. */
function ttWebAssembly(): TTWebAssemblyApi | undefined {
    return (globalThis as { TTWebAssembly?: TTWebAssemblyApi }).TTWebAssembly;
}

export const douyinProfile: MiniGameProfile = {
    id: 'douyin',
    hostLabel: '抖音',

    get global(): MiniGameGlobal {
        return tt as MiniGameGlobal;
    },

    instantiateWasm(pathOrBuffer: string | ArrayBuffer, imports: WebAssembly.Imports): Promise<WasmInstantiateResult> | undefined {
        const loader = ttWebAssembly();
        if (typeof pathOrBuffer !== 'string') return undefined;
        if (!loader) {
            if (pathOrBuffer.endsWith('.br')) {
                return Promise.reject(new Error(`${pathOrBuffer} is brotli-compressed, and only TTWebAssembly loads that: it needs Douyin base library 3.7.0.0`));
            }
            return undefined;
        }
        const path = pathOrBuffer.startsWith('/') ? pathOrBuffer.slice(1) : pathOrBuffer;
        return loader.instantiate(path, imports).then(
            (res) => ({ instance: res.instance, module: res.module }),
            (err: unknown) => { throw new Error(`TTWebAssembly.instantiate failed for "${path}": ${err instanceof Error ? err.message : String(err)}`); },
        );
    },
};
