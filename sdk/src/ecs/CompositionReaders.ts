// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    CompositionReaders.ts
 * @brief   Which entities' world transform changed, told to everyone who asks.
 *
 * The core keeps one pending set and whoever takes it empties it. Each reader here holds its own copy, so an index of
 * who is near and a physics world can follow the same movement.
 */
import type { Entity } from '../types';
import type { World } from './world';

/** A list longer than this costs more to replay than the world costs to read. */
const LONGEST_REPLAY = 65536;

export interface CompositionChanges {
    /** May name an entity twice, and entities the reader has never heard of. */
    readonly changed: readonly Entity[];
    /** The list was dropped, or this is the first look: read everything instead. */
    readonly overflowed: boolean;
}

export interface CompositionReader {
    /** Composes, then answers what moved since {@link take}. Null from a core that cannot say. */
    changes(): CompositionChanges | null;
    /** Applied: the list starts again. */
    take(): void;
    dispose(): void;
}

interface Pending { changed: Entity[]; overflowed: boolean }

export class CompositionReaders {
    private readonly readers_ = new Set<Pending>();

    constructor(private readonly world_: World) {}

    open(): CompositionReader {
        const own: Pending = { changed: [], overflowed: true };
        if (this.readers_.size === 0) this.world_.setTransformChangeTracking(true);
        this.readers_.add(own);
        return {
            changes: () => (this.readers_.has(own) && this.pull_() ? own : null),
            take: () => { own.changed = []; own.overflowed = false; },
            dispose: () => {
                if (this.readers_.delete(own) && this.readers_.size === 0) this.world_.setTransformChangeTracking(false);
            },
        };
    }

    private pull_(): boolean {
        const world = this.world_;
        // Another world of the same core may have composed since, and then the set is not this one's to read.
        world.ensureTransformsComposed();
        const delta = world.compositionChanges();
        if (!delta) return false;
        // A new core starts with nobody asking.
        const missed = !delta.tracking;
        if (missed && !world.setTransformChangeTracking(true)) return false;
        for (const reader of this.readers_) {
            if (reader.overflowed) continue;
            if (missed || delta.overflowed || reader.changed.length + delta.changed.length > LONGEST_REPLAY) {
                reader.changed = [];
                reader.overflowed = true;
            } else for (let i = 0; i < delta.changed.length; i++) reader.changed.push(delta.changed[i] as Entity);
        }
        world.takeCompositionChanges();
        return true;
    }
}
