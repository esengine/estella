// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hostEnvironment.ts
 * @brief   The browser globals a bare native JS engine must be given, checked at boot.
 *
 * Otherwise each omission surfaces later, often silently (no console either).
 */

import { assertNativeBindings } from '../../ecs/bridge/nativeBindings';

interface RequiredGlobal {
    name: string;
    /** Nested member that must be callable (e.g. `performance.now`). */
    member?: string;
    used_for: string;
}

const REQUIRED: RequiredGlobal[] = [
    { name: 'console', member: 'error', used_for: 'reporting failures — without it every error is silent' },
    { name: 'setTimeout', used_for: 'the asset cache and any deferred work' },
    { name: 'clearTimeout', used_for: 'cancelling deferred work' },
    { name: 'performance', member: 'now', used_for: 'frame and profiling timings' },
    { name: 'TextDecoder', used_for: 'reading packaged JSON (manifests, scenes, config)' },
];

/** @throws naming the first missing global and what it is needed for. */
export function assertHostEnvironment(
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): void {
    for (const { name, member, used_for } of REQUIRED) {
        const value = scope[name];
        const present = member
            ? typeof (value as Record<string, unknown> | undefined)?.[member] === 'function'
            : typeof value === 'function';
        if (present) continue;
        const what = member ? `${name}.${member}()` : `${name}()`;
        throw new Error(
            `[native] the host has not installed ${what} — the SDK needs it for ${used_for}. `
            + 'A native host must supply the browser globals its JS engine lacks.',
        );
    }
}

/** The JS globals plus the es_* bindings. Call it first after evaluating the SDK,
 *  so a missing piece is named here rather than failing downstream. */
export function assertNativeHost(
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): void {
    assertHostEnvironment(scope);
    assertNativeBindings(scope);
}
