// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    androidAot.ts
 * @brief   Compiled systems for an Android package: the NDK's clang, once per ABI the package carries.
 *
 * The same C and 64-bit handshake as the desktop. Each build goes to `lib/<abi>/` as a `lib*.so` the system linker
 * finds by bare name, so the package config names it bare. 32-bit ABIs are left out: the handshake carries the
 * address width, so their systems stay interpreted.
 */
import { existsSync } from 'node:fs';
import { androidSdk, requireNdk, ndkTool } from '../../../build-tools/utils/android.js';

/** The compiled-systems library in every `lib/<abi>/`. */
export const ANDROID_AOT_LIBRARY = 'libestella_systems.so';

/** The lowest Android the package installs on (the manifest's minSdk); the code is built for it. */
const ANDROID_API = 29;

/** ABI -> clang target. 64-bit only. */
const ANDROID_AOT_TRIPLES: Readonly<Record<string, string>> = {
    'arm64-v8a': 'aarch64-linux-android',
    'x86_64': 'x86_64-linux-android',
};

export interface AndroidAotCompiler {
    abi: string;
    cc: string;
    flags: string[];
}

/**
 * The compilers for the @p abis a package carries, or a reason there are none.
 * ABIs with no 64-bit triple are reported in `skipped`, not refused.
 */
export function androidAotCompilers(abis: readonly string[]): {
    compilers: AndroidAotCompiler[]; skipped: string[]; missing: string | null;
} {
    const skipped = abis.filter((abi) => !ANDROID_AOT_TRIPLES[abi]);
    const wanted = abis.filter((abi) => ANDROID_AOT_TRIPLES[abi]);
    if (wanted.length === 0) return { compilers: [], skipped, missing: null };
    let ndk: string;
    try {
        const sdk = androidSdk();
        ndk = requireNdk(sdk ?? '');
    } catch (err) {
        return { compilers: [], skipped, missing: err instanceof Error ? err.message : String(err) };
    }
    const clang = ndkTool(ndk, 'clang');
    if (!existsSync(clang)) return { compilers: [], skipped, missing: `the NDK at ${ndk} has no clang (${clang})` };
    return {
        compilers: wanted.map((abi) => ({
            abi, cc: clang,
            // The exports are the module's own ES_EXPORT names.
            flags: [`--target=${ANDROID_AOT_TRIPLES[abi]}${ANDROID_API}`, '-shared', '-fPIC'],
        })),
        skipped, missing: null,
    };
}

/** Whether this machine can build an Android module at all (the editor's prerequisite probe). */
export function hasAndroidAotCompiler(): boolean {
    return androidAotCompilers(['arm64-v8a']).compilers.length > 0;
}
