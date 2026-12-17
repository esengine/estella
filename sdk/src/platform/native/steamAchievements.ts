// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    steamAchievements.ts
 * @brief   Steam as an achievements provider, not a second API.
 */
import type { AchievementProvider } from '../../services/achievements';
import type { NativeSteamBridge } from './bridge';

/** Unlock and setStat stay local to the client until `store()`, which the service calls. */
export function createSteamAchievements(steam: NativeSteamBridge): AchievementProvider {
    return {
        platformBacked: true,
        unlock: (id) => { steam.unlock(id); return Promise.resolve(); },
        unlocked: (id) => steam.unlocked(id),
        setStat: (name, value) => { steam.setStat(name, value); },
        getStat: (name) => steam.getStat(name),
        store: () => { steam.store(); return Promise.resolve(); },
        reset: () => { steam.reset(); return Promise.resolve(); },
    };
}
