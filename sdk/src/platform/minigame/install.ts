// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    install.ts
 * @brief   Bring up a mini-game platform from a profile: boot polyfills, then the adapter.
 */
import { setPlatform } from '../base';
import { MiniGamePlatformAdapter } from './adapter';
import { polyfillFetch } from './fetch';
import { polyfillPerformance, polyfillTextEncoder } from './polyfills';
import type { MiniGameProfile } from './api';
import { log } from '../../util/logger';

let installed: string | null = null;

/**
 * Pass `adapter` to install an instance a vendor already exports: it holds per-host
 * state that a second instance would split. Polyfills apply once per vendor; a second
 * boot (devtools reload) only re-installs the platform.
 */
export function installMiniGamePlatform(
    profile: MiniGameProfile,
    adapter: MiniGamePlatformAdapter = new MiniGamePlatformAdapter(profile),
): MiniGamePlatformAdapter {
    if (installed === profile.id) {
        setPlatform(adapter);
        return adapter;
    }
    installed = profile.id;

    // Hosts lack `performance`, `fetch` and sometimes TextEncoder; the emscripten glue needs all three.
    polyfillPerformance();
    polyfillFetch(profile.global);
    polyfillTextEncoder();

    setPlatform(adapter);
    log.info(profile.id, `${profile.hostLabel} platform initialized`);
    return adapter;
}
