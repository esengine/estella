// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    censusRegistry.ts
 * @brief   Where probes are kept, apart from both the probes and the judge.
 *
 * Split out so census.ts can install the engine's probes while those probes depend only on this: no cycle.
 */
import type { Census, CensusEntry, CensusProbe, CensusContext, CensusTier } from './censusTypes';

const probes = new Map<string, CensusProbe>();

/** Keyed by `probe.id`, so a plugin installed twice replaces its probe rather than double-counting. */
export function registerCensusProbe(probe: CensusProbe): () => void {
    probes.set(probe.id, probe);
    return () => {
        if (probes.get(probe.id) === probe) probes.delete(probe.id);
    };
}

/** Registered probe ids, for diagnosing a census that came back thinner than expected. */
export function registeredProbeIds(): string[] {
    return [...probes.keys()].sort();
}

/**
 * A probe that throws is recorded as failed instead of aborting the census: silently missing counters is how a
 * leak hides.
 */
export function readProbes(ctx: CensusContext): Census {
    const entries = new Map<string, CensusEntry>();
    const failed: string[] = [];

    for (const probe of probes.values()) {
        let read: readonly CensusEntry[] | undefined;
        try {
            read = probe.read(ctx);
        } catch (e) {
            failed.push(`${probe.id}: ${e instanceof Error ? e.message : String(e)}`);
            continue;
        }
        if (!read) continue;
        for (const entry of read) entries.set(entry.key, entry);
    }

    return {
        atMs: typeof performance !== 'undefined' ? performance.now() : 0,
        entries,
        failedProbes: failed,
    };
}

export function counter(key: string, value: number, tier: CensusTier, unit: CensusEntry['unit'] = 'count'): CensusEntry {
    return { key, value, tier, unit };
}
