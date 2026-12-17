// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    minigameEntry.ts
 * @brief   Setup every mini-game family entry runs before handing the SDK over.
 *
 * A call, not module side effects, which a lean entry would drop. The game names its
 * host platform at boot with installMiniGamePlatform(profile).
 */
import { ensureBuiltinComponentsRegistered, markEngineComponentBaseline } from '../ecs/component';
import { ensureBuiltinAiRegistrations } from '../ai/builtins';

/** Register every engine component / AI name up front so a scene can never silently drop one,
 *  and snapshot the baseline against a later hot-reload. */
export function installMiniGameEntry(): void {
    ensureBuiltinComponentsRegistered();
    ensureBuiltinAiRegistrations();
    markEngineComponentBaseline();
}
