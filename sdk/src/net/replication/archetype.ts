// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    archetype.ts
 * @brief   What a ghost is built from: the construction half of a spawn.
 *
 * The server sends a key and the client runs the builder registered under it,
 * so what the authority happens to hold (an AI blackboard, a secret objective)
 * never shapes the ghost.
 */
import type { World } from '../../ecs/world';
import type { Entity } from '../../types';
import { log } from '../../util/logger';

/**
 * Builds the client-side shape of one replicated entity. Runs BEFORE the
 * replication baseline is applied, so anything the authority declares wins over
 * what this sets: a re-spawn after leaving and re-entering interest arrives at
 * the current state, not at a fresh default.
 *
 * @experimental
 */
export type ReplicationArchetype = (world: World, entity: Entity) => void;

const archetypes = new Map<string, ReplicationArchetype>();

/**
 * Declare how a ghost of `key` is built. The server names one per replicated
 * entity through `Replicated.archetype`, and a client that cannot resolve the
 * key refuses the spawn rather than building half of it. Builders are synchronous.
 *
 * @experimental
 */
export function registerReplicationArchetype(key: string, build: ReplicationArchetype): void {
    if (key === '') throw new Error('[repl] a replication archetype needs a non-empty key');
    if (archetypes.has(key) && archetypes.get(key) !== build) {
        log.warn('repl', `replication archetype "${key}" re-registered; the later one wins`);
    }
    archetypes.set(key, build);
}

/** @internal What the client runs for a spawn naming `key`. */
export function getReplicationArchetype(key: string): ReplicationArchetype | undefined {
    return archetypes.get(key);
}

/** @internal Drop every registration (a project reload, or between tests). */
export function clearReplicationArchetypes(): void {
    archetypes.clear();
}
