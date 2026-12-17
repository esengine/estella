// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    achievements.ts
 * @brief   Achievements and stats as an engine service — one API, whichever
 *          store the game is in.
 *
 * Unlocks always record locally; a store only adds a notification. Stores
 * silently ignore unknown ids, so ids are declared (Project Settings → Packaging
 * → Achievements) and an unlock outside that set is an immediate error.
 */
import { defineResource } from '../ecs/resource';
import { Storage } from '../util/storage';
import { log } from '../util/logger';

/** The platform's half; same shape as {@link AdProvider} and {@link LeaderboardProvider}. */
export interface AchievementProvider {
    /** Whether a real store is behind this, rather than a local stand-in. Decides
     *  {@link AchievementsAPI.available}. */
    readonly platformBacked: boolean;
    unlock(id: string): Promise<void>;
    unlocked(id: string): boolean;
    setStat(name: string, value: number): void;
    getStat(name: string): number;
    /** Push everything set since the last call. Stores batch; a local provider
     *  has already persisted and answers immediately. */
    store(): Promise<void>;
    /** Development only; stores treat it as a test operation. */
    reset(): Promise<void>;
}

const STORAGE_KEY = 'achievements';

interface LocalState {
    unlocked: string[];
    stats: Record<string, number>;
}

/**
 * The stand-in for platforms without a store, and what Play rehearses on. It
 * persists through {@link Storage}, so a restart does not forget unlocks.
 */
export function createLocalAchievements(): AchievementProvider {
    const read = (): LocalState => {
        const raw = Storage.getJSON<LocalState>(STORAGE_KEY);
        return { unlocked: raw?.unlocked ?? [], stats: raw?.stats ?? {} };
    };
    // Creating an unused service must not require persistence permission.
    // A failed read remains retryable, and actual storage operations still fail explicitly.
    let state: LocalState | undefined;
    const current = () => state ??= read();
    const flush = () => Storage.setJSON(STORAGE_KEY, current());

    return {
        platformBacked: false,
        unlock: (id) => {
            const state = current();
            if (!state.unlocked.includes(id)) {
                state.unlocked.push(id);
                flush();
            }
            return Promise.resolve();
        },
        unlocked: (id) => current().unlocked.includes(id),
        setStat: (name, value) => { current().stats[name] = value; flush(); },
        getStat: (name) => current().stats[name] ?? 0,
        store: () => Promise.resolve(),
        reset: () => {
            state = { unlocked: [], stats: {} };
            flush();
            return Promise.resolve();
        },
    };
}

export class AchievementsAPI {
    private provider_: AchievementProvider = createLocalAchievements();
    private known_: readonly string[] | null = null;

    /** Whether a store is behind this. False still records unlocks, but the
     *  platform draws no notification, so the game should. */
    get available(): boolean {
        return this.provider_.platformBacked;
    }

    /** The ids this game declares, from the packaging settings. Absent: nothing is checked. */
    setKnown(ids: readonly string[] | null): void {
        this.known_ = ids && ids.length > 0 ? [...ids] : null;
    }

    /** Null restores the local default. */
    setProvider(provider: AchievementProvider | null): void {
        this.provider_ = provider ?? createLocalAchievements();
    }

    /**
     * Unlock @p id. Idempotent, so a game may re-unlock whenever it re-checks a
     * condition. An undeclared id is refused, not forwarded.
     */
    async unlock(id: string): Promise<void> {
        if (!this.check_(id)) return;
        await this.provider_.unlock(id);
    }

    /** Whether @p id is unlocked, as the platform currently reports it. */
    unlocked(id: string): boolean {
        return this.provider_.unlocked(id);
    }

    /** Set a stat a store may track (and may unlock an achievement from). */
    setStat(name: string, value: number): void {
        this.provider_.setStat(name, value);
    }

    getStat(name: string): number {
        return this.provider_.getStat(name);
    }

    /** Push what has been set. Cheap to call often; stores batch behind it. */
    store(): Promise<void> {
        return this.provider_.store();
    }

    /** Development only. */
    reset(): Promise<void> {
        return this.provider_.reset();
    }

    private check_(id: string): boolean {
        if (!this.known_ || this.known_.includes(id)) return true;
        log.error('achievements', `"${id}" is not one of this project's achievements `
            + `(${this.known_.join(', ')}) — a store would accept it and do nothing.`);
        return false;
    }
}

export const Achievements = defineResource<AchievementsAPI>(null!, 'Achievements');
