// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    servicesPlugin.ts
 * @brief   Installs the platform-services resources (Ads, Achievements, Identity).
 *
 * Only services every platform owes a game live here; host-specific ones (share,
 * purchase, friends) are the `estella-plugin-minigame-services` package.
 */
import type { App, Plugin } from '../app/app';
import { Audio } from '../audio';
import { Ads, AdsAPI } from './ads';
import { Achievements, AchievementsAPI } from './achievements';
import { Identity, IdentityAPI } from './identity';
import { createTakeover } from './takeover';
import { getPlatform } from '../platform';

export class ServicesPlugin implements Plugin {
    name = 'Services';
    readonly profileDomain = 'services';

    build(app: App): void {
        // One takeover for everything that covers the game: an overlay closing
        // must not resume a game an ad is still covering.
        const takeover = createTakeover({
            setPaused: (p) => app.setPaused(p),
            isPaused: () => app.isPaused(),
            // Resolved per call: the audio plugin builds in the same pass and
            // insertion order must not matter.
            suspendAudio: () => app.getResource(Audio)?.suspend(),
            resumeAudio: () => app.getResource(Audio)?.resume(),
        });
        app.insertResource(Ads, new AdsAPI(takeover));
        // A store overlay (e.g. Shift+Tab); the seam exists only in a store's shell.
        getPlatform().onStoreOverlay?.((covered) => {
            if (covered) takeover.begin(); else takeover.end();
        });
        app.insertResource(Achievements, new AchievementsAPI());
        app.insertResource(Identity, new IdentityAPI());
    }
}

export const servicesPlugin = new ServicesPlugin();
