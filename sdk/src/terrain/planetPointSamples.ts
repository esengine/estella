// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { log } from '../util/logger';
import type { PlanetPageSource } from './planetPages';
import type { PlanetSamples } from './planetProvider';

const POINTS_KEPT = 64;
const POINTS_IN_FLIGHT = 8;
const RETRY_AFTER_MS = 500;

interface AsyncPoints {
    pending: Set<string>;
    settled: Map<string, PlanetSamples | number>;
}

// A rebuild gets a new source. Results from its predecessor cannot be read by the new planet.
const asyncPointsOf = new WeakMap<PlanetPageSource, AsyncPoints>();
let lastSync: { source: PlanetPageSource; key: string; value: PlanetSamples } | undefined;

function remember(points: AsyncPoints, key: string, value: PlanetSamples | number): void {
    points.settled.delete(key);
    points.settled.set(key, value);
    if (points.settled.size > POINTS_KEPT) points.settled.delete(points.settled.keys().next().value!);
}

/** Shares a provider's point sample between height, paint and field queries. Returns null while a read is pending. */
export function samplePlanetPoint(source: PlanetPageSource, dx: number, dy: number, dz: number): PlanetSamples | null {
    const x = Math.fround(dx), y = Math.fround(dy), z = Math.fround(dz);
    const key = `${x},${y},${z}`;
    if (lastSync?.source === source && lastSync.key === key) return lastSync.value;
    const async = asyncPointsOf.get(source);
    if (async) {
        const had = async.settled.get(key);
        if (typeof had === 'number') {
            if (Date.now() < had) return null;
            async.settled.delete(key);
        } else if (had) {
            remember(async, key, had);
            return had;
        }
        if (async.pending.has(key) || async.pending.size >= POINTS_IN_FLIGHT) return null;
    }
    const { provider, world, seed, version, radius } = source;
    lastSync = undefined;
    const got = provider.sample({ world, seed, version, radius, directions: Float32Array.of(x, y, z), count: 1 });
    if (!(got instanceof Promise)) {
        lastSync = { source, key, value: got };
        return got;
    }
    const reads = async ?? { pending: new Set<string>(), settled: new Map<string, PlanetSamples | number>() };
    if (!async) asyncPointsOf.set(source, reads);
    reads.pending.add(key);
    const providerId = provider.id;
    void got.then(value => {
        reads.pending.delete(key);
        // A provider can reuse its sample buffers on another call.
        remember(reads, key, { heights: value.heights.slice(0, 1), paint: value.paint?.slice(0, 4), fields: value.fields?.slice() });
    }, error => {
        reads.pending.delete(key);
        remember(reads, key, Date.now() + RETRY_AFTER_MS);
        log.warn('planet', `Reading a ground point from ${providerId} failed`, error);
    });
    return null;
}
