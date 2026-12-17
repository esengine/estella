// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    playableCta.ts
 * @brief   The playable-ad call to action, dispatched through a bridge the export injects.
 *
 * Each ad network spells "clicked through" differently (`FbPlayableAd.onCTAClick()`,
 * `mraid.open(url)`), so the export installs a bridge for the chosen one (desktop
 * `PlayableAdProfile`). Its own module so a CTA call does not pull the playable runtime into a web build.
 */

/** Installed on `globalThis` by the exported page. */
export interface PlayableAdBridge {
    cta?(url?: string): void;
    ready?(): void;
    gameEnd?(): void;
    retry?(): void;
    onActive?(listener: (active: boolean) => void): () => void;
}

const GLOBAL_KEY = '__ESTELLA_PLAYABLE__';

let warned = false;

export function playableAdBridge(): PlayableAdBridge | undefined {
    return (globalThis as Record<string, unknown>)[GLOBAL_KEY] as PlayableAdBridge | undefined;
}

/**
 * Dispatches a user-gesture store click. MRAID takes `url`; other hosts pick their own
 * destination. Without a bridge it only warns once, and the game stays playable.
 */
export function playableCta(url?: string): void {
    const cta = playableAdBridge()?.cta;
    if (cta) {
        cta(url);
        return;
    }
    if (!warned) {
        warned = true;
        console.warn('[playable] no ad-network bridge — the CTA went nowhere. '
            + 'Select an ad network in Project Settings → Packaging → Playable to install one.');
    }
}

/** Lets a game hide its store button when there is nowhere to send the player. */
export function hasPlayableCta(): boolean {
    return typeof playableAdBridge()?.cta === 'function';
}

/** Notify the ad container when the game reaches a win or loss. */
export function playableGameEnd(): void { playableAdBridge()?.gameEnd?.(); }

/** Notify the ad container when the player explicitly restarts the game. */
export function playableRetry(): void { playableAdBridge()?.retry?.(); }
