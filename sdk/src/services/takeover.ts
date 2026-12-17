// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    takeover.ts
 * @brief   Something covered the game: pause it, silence it, and put back
 *          exactly what was found.
 *
 * Ref-counted: a store overlay can open during an ad, and its closing must not
 * resume a game the ad still covers.
 */

/** Injected so a test can drive it without an App. */
export interface TakeoverHost {
    setPaused(paused: boolean): void;
    isPaused(): boolean;
    suspendAudio(): void;
    resumeAudio(): void;
}

export interface Takeover {
    begin(): void;
    /** Unbalanced calls are ignored: a store may report a close it never opened. */
    end(): void;
    readonly active: boolean;
    /** The common case: cover the game for the length of one promise. */
    around<T>(show: () => Promise<T>): Promise<T>;
}

export function createTakeover(host: TakeoverHost): Takeover {
    let depth = 0;
    /** A game the developer already paused stays paused afterwards. */
    let wasPaused = false;

    const takeover: Takeover = {
        begin(): void {
            if (depth++ > 0) return;
            wasPaused = host.isPaused();
            if (!wasPaused) host.setPaused(true);
            host.suspendAudio();
        },
        end(): void {
            if (depth === 0 || --depth > 0) return;
            host.resumeAudio();
            if (!wasPaused) host.setPaused(false);
        },
        get active(): boolean {
            return depth > 0;
        },
        async around<T>(show: () => Promise<T>): Promise<T> {
            takeover.begin();
            try {
                return await show();
            } finally {
                takeover.end();
            }
        },
    };
    return takeover;
}
