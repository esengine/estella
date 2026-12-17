// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    censusTypes.ts
 * @brief   The census vocabulary, apart from the registry that collects it.
 *
 * Probes live in the subsystems they measure; keeping the types here spares each a value import of the registry.
 */
import type { App } from '../app/app';
import type { World } from '../ecs/world';
import type { ESEngineModule } from '../wasm';

/**
 * How a counter may behave over a long run; only conserved counters are asserted to return to baseline. `conserved`:
 * identical across spawn/destroy cycles (entities, bodies, GL objects). `bounded`: may plateau, must not grow per
 * cycle (pools, caches). `trend`: noisy (heaps), judged on slope against a budget. `info`: recorded, never asserted.
 */
export type CensusTier = 'conserved' | 'bounded' | 'trend' | 'info';

export interface CensusEntry {
    /** Dotted namespace: `ecs.entities`, `render.gl.textures`, `physics.bodies`. */
    readonly key: string;
    readonly value: number;
    readonly tier: CensusTier;
    readonly unit: 'count' | 'bytes';
}

/**
 * A probe must cope with any field missing: a census is taken from a bare World in a unit test, a full App in
 * the editor, and a running game whose App is behind a realm boundary.
 */
export interface CensusContext {
    readonly app?: App;
    readonly world?: World;
    readonly module?: ESEngineModule | null;
}

export interface CensusProbe {
    /** Stable identity; registering the same id twice replaces rather than duplicates. */
    readonly id: string;
    /** `undefined` when this probe cannot measure anything in the given context. */
    read(ctx: CensusContext): readonly CensusEntry[] | undefined;
}

export interface Census {
    readonly atMs: number;
    readonly entries: ReadonlyMap<string, CensusEntry>;
    /** Probes that threw. Their counters are ABSENT from `entries`, not zero. */
    readonly failedProbes: readonly string[];
}
