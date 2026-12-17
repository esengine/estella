// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    webEntry.ts
 * @brief   Setup every web entry runs before handing the SDK over.
 *
 * A call, not a module side effect: `sideEffects` in package.json lists files, and a
 * bundler may move a shared statement into a chunk it then tree-shakes away.
 */
import { setPlatform, webAdapter, isPlatformInitialized } from '../platform';
import { ensureBuiltinComponentsRegistered, markEngineComponentBaseline } from '../ecs/component';
import { ensureBuiltinAiRegistrations } from '../ai/builtins';

/**
 * Idempotent. Keeps a platform a host-specific entry (`esengine/node`) already
 * set, since one process can load both in either order.
 */
export function installWebEntry(): void {
    if (!isPlatformInitialized()) setPlatform(webAdapter);
    // Registers engine components that lack a typed const, so a scene never silently drops one.
    ensureBuiltinComponentsRegistered();
    // Editor palettes see built-in AI names even when no FSM/BT plugin is built.
    ensureBuiltinAiRegistrations();
    // A project hot reload cannot wipe components registered before this baseline.
    markEngineComponentBaseline();
}
