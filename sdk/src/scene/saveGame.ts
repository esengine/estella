// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    saveGame.ts
 * @brief   Versioned save slots over the Storage API, migrating older saves forward on load.
 */

import { Storage } from '../util/storage';

export interface SaveEnvelope<T> {
    version: number;
    data: T;
    /** Epoch ms. */
    savedAt: number;
}

/** Migrates save data from version N to N+1. Keyed by the source version N. */
export type SaveMigration = (data: unknown) => unknown;

/** Pure. Throws if the save is newer than current (no downgrade) or a step is missing. */
export function migrateSaveData(
    version: number,
    data: unknown,
    currentVersion: number,
    migrations: Record<number, SaveMigration>,
): unknown {
    if (version > currentVersion) {
        throw new Error(`save version ${version} is newer than the current version ${currentVersion}`);
    }
    let d = data;
    for (let v = version; v < currentVersion; v++) {
        const step = migrations[v];
        if (!step) throw new Error(`missing save migration for version ${v} -> ${v + 1}`);
        d = step(d);
    }
    return d;
}

export interface SaveStorage {
    getJSON<T>(key: string, defaultValue?: T): T | undefined;
    setJSON<T>(key: string, value: T): void;
    remove(key: string): void;
    has(key: string): boolean;
    /** Optional acknowledgment of pending writes for asynchronous hosts. */
    flush?(): Promise<void>;
}

export interface SaveManagerOptions {
    version: number;
    /** Migration chain; `migrations[n]` upgrades version n → n+1. */
    migrations?: Record<number, SaveMigration>;
    storage?: SaveStorage;
    now?: () => number;
    /** Defaults to `save:`. */
    keyPrefix?: string;
}

export class SaveManager {
    private readonly version: number;
    private readonly migrations: Record<number, SaveMigration>;
    private readonly storage: SaveStorage;
    private readonly now: () => number;
    private readonly prefix: string;

    constructor(opts: SaveManagerOptions) {
        this.version = opts.version;
        this.migrations = opts.migrations ?? {};
        this.storage = opts.storage ?? Storage;
        this.now = opts.now ?? (() => Date.now());
        this.prefix = opts.keyPrefix ?? 'save:';
    }

    save<T>(slot: string, data: T): void {
        const env: SaveEnvelope<T> = { version: this.version, data, savedAt: this.now() };
        this.storage.setJSON(this.key_(slot), env);
    }

    /** Save and await the host's writes when it supports asynchronous storage. */
    async saveAsync<T>(slot: string, data: T): Promise<void> {
        this.save(slot, data);
        await this.storage.flush?.();
    }

    /** Null when the slot is empty or unreadable. */
    load<T>(slot: string): T | null {
        const env = this.storage.getJSON<SaveEnvelope<unknown>>(this.key_(slot));
        if (!env || typeof env.version !== 'number') return null;
        return migrateSaveData(env.version, env.data, this.version, this.migrations) as T;
    }

    has(slot: string): boolean {
        return this.storage.has(this.key_(slot));
    }

    remove(slot: string): void {
        this.storage.remove(this.key_(slot));
    }

    savedAt(slot: string): number | null {
        const env = this.storage.getJSON<SaveEnvelope<unknown>>(this.key_(slot));
        return env && typeof env.savedAt === 'number' ? env.savedAt : null;
    }

    private key_(slot: string): string {
        return this.prefix + slot;
    }
}
