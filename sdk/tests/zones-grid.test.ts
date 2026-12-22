// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  zones-grid.test.ts
 * @brief A place asks only the zones near it, and is told what asking every one of them tells it.
 */
import { describe, expect, it } from 'vitest';
import { Zones, zoneDistance, zoneWeight, type ZoneDef } from '../src/worldgen/zones';

describe('zones in a grid', () => {
    it('answers as measuring every zone does, through a long run of edits', () => {
        let seed = 7;
        const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const zones = new Zones(), kept = new Map<string, ZoneDef>();
        const span = () => 10 ** (random() * 4);
        for (let step = 0; step < 1500; step++) {
            const id = `z${Math.floor(random() * 250)}`;
            if (random() < 0.3) { zones.delete(id); kept.delete(id); } else {
                const x = (random() - 0.5) * 20000, z = (random() - 0.5) * 20000;
                const zone: ZoneDef = {
                    id, kind: 'any', falloff: random() < 0.3 ? 0 : span() / 4, priority: Math.floor(random() * 3), excludes: ['*'],
                    shape: random() < 0.5 ? { type: 'circle', x, z, radius: random() < 0.01 ? Infinity : span() }
                        : { type: 'rect', x, z, halfX: span(), halfZ: span(), yaw: random() * 7 },
                };
                zones.set(zone); kept.set(id, zone);
            }
            if (kept.size <= 16) continue;
            const x = (random() - 0.5) * 24000, z = (random() - 0.5) * 24000, reach = random() < 0.5 ? 0 : span() / 10;
            const all = [...kept.values()].map((zone) => ({ id: zone.id, weight: zoneWeight(zone, zoneDistance(zone.shape, x, z) - reach) })).filter((a) => a.weight > 0);
            const by = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
            expect(zones.at(x, z, reach).map(({ zone, weight }) => ({ id: zone.id, weight })).sort(by)).toEqual(all.sort(by));
        }
        expect(kept.size).toBeGreaterThan(100);
    });
});
