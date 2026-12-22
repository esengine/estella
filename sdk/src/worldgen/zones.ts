// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    zones.ts
 * @brief   Areas a world is planned by: a home, a road, a landing site, a building's footprint, a view kept open.
 *
 * A zone can keep out what is placed, hold a biome and set fields, each fading over its `falloff` so exclusion thins rather
 * than ending on a line. The higher priority holds the biome where zones overlap.
 */
import { hash01, hashString } from './fields';

/** A zone's outline: a circle, or a rectangle turned by `yaw` radians about the vertical. */
export type ZoneShape =
    | { type: 'circle'; x: number; z: number; radius: number; y?: number }
    | { type: 'rect'; x: number; z: number; halfX: number; halfZ: number; yaw?: number; y?: number; facing?: readonly [number, number, number] };

export interface ZoneDef {
    /** Stable: what a placement records as the zone it stands in or was kept out by. */
    id: string;
    /** What the zone is for (home, road, landing, building, resource, view): a game's own words. */
    kind: string;
    shape: ZoneShape;
    /** Over how many world units past its outline it fades out. */
    falloff: number;
    priority: number;
    /** The tags of what it keeps out; `*` keeps out everything. */
    excludes: readonly string[];
    /** A biome it holds over its area, if any. */
    biome?: string;
    /** Fields it sets over its area. */
    fields?: Readonly<Record<string, number>>;
    /**
     * Levels the ground under it, blending back over its falloff: to this height, to the ground's height at its centre as the ground was made
     * ('ground'), or to the height of the zone's own point, its shape's `y` ('at'), which is how a building levels the plot it stands on. On a plane
     * a height is a world y; on a planet it is the height above the planet's radius, and 'at' the height of the point (x, y, z) above it. Live
     * plane generators hold the modifier and a planet lays it over its ground (terrain/planetLevels.ts); it goes when the zone does.
     */
    flatten?: number | 'ground' | 'at';
}

/** How far (x, z) is outside a zone's outline: negative inside. */
export function zoneDistance(shape: ZoneShape, x: number, z: number): number {
    if (shape.type === 'circle') return Math.hypot(x - shape.x, z - shape.z) - shape.radius;
    const c = Math.cos(-(shape.yaw ?? 0)), s = Math.sin(-(shape.yaw ?? 0));
    const dx = x - shape.x, dz = z - shape.z;
    const lx = Math.abs(dx * c - dz * s) - shape.halfX, lz = Math.abs(dx * s + dz * c) - shape.halfZ;
    return Math.hypot(Math.max(lx, 0), Math.max(lz, 0)) + Math.min(Math.max(lx, lz), 0);
}

/** How much of a zone holds at a point `d` outside its outline: 1 inside, fading smoothly to 0 at `falloff`. */
export function zoneWeight(zone: ZoneDef, d: number): number {
    if (d <= 0) return 1;
    if (zone.falloff <= 0 || d >= zone.falloff) return 0;
    const t = 1 - d / zone.falloff;
    return t * t * (3 - 2 * t);
}

/** The square a zone reaches, its edge included: [minX, minZ, maxX, maxZ]. */
export function zoneBounds(zone: ZoneDef): [number, number, number, number] {
    const s = zone.shape;
    const r = (s.type === 'circle' ? s.radius : Math.hypot(s.halfX, s.halfZ)) + Math.max(zone.falloff, 0);
    return [s.x - r, s.z - r, s.x + r, s.z + r];
}

/** Two squares may share a number: a zone found through it is measured before it counts. */
function squareOf(i: number, j: number): number {
    return (Math.imul(i, 73856093) ^ Math.imul(j, 83492791)) | 0;
}

/** Up to this many zones are measured one by one, which is quicker than looking up squares. */
const FEW_ZONES = 16;

/**
 * Zones by the squares they reach. Each stands in squares at least as wide as itself, of a width that is a power of
 * two, so it is in four at most, and a point asks one square of each width in use.
 */
class ZoneGrid {
    /** By the width's exponent. */
    private readonly levels_ = new Map<number, Map<number, Set<ZoneDef>>>();
    private readonly endless_ = new Set<ZoneDef>();

    add(zone: ZoneDef): void {
        this.cells_(zone, (level, key) => {
            let cells = this.levels_.get(level);
            if (!cells) this.levels_.set(level, cells = new Map());
            const held = cells.get(key);
            if (held) held.add(zone); else cells.set(key, new Set([zone]));
        });
    }

    remove(zone: ZoneDef): void {
        this.cells_(zone, (level, key) => {
            const cells = this.levels_.get(level), held = cells?.get(key);
            if (!cells || !held) return;
            held.delete(zone);
            if (held.size === 0) cells.delete(key);
            if (cells.size === 0) this.levels_.delete(level);
        });
        this.endless_.delete(zone);
    }

    /** Every zone that may come within `reach` of (x, z); some are further. */
    near(x: number, z: number, reach: number): Iterable<ZoneDef> {
        const out = new Set(this.endless_);
        for (const [level, cells] of this.levels_) {
            const width = 2 ** level;
            const x0 = Math.floor((x - reach) / width), x1 = Math.floor((x + reach) / width);
            const z0 = Math.floor((z - reach) / width), z1 = Math.floor((z + reach) / width);
            if ((x1 - x0 + 1) * (z1 - z0 + 1) > cells.size) {
                for (const held of cells.values()) for (const zone of held) out.add(zone);
                continue;
            }
            for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
                const held = cells.get(squareOf(i, j));
                if (held) for (const zone of held) out.add(zone);
            }
        }
        return out;
    }

    private cells_(zone: ZoneDef, each: (level: number, key: number) => void): void {
        const [minX, minZ, maxX, maxZ] = zoneBounds(zone);
        const wide = maxX - minX;
        if (!Number.isFinite(wide) || !Number.isFinite(minX + minZ)) { this.endless_.add(zone); return; }
        const level = Math.ceil(Math.log2(Math.max(wide, 1e-3))), width = 2 ** level;
        const x1 = Math.floor(maxX / width), z1 = Math.floor(maxZ / width);
        for (let i = Math.floor(minX / width); i <= x1; i++) for (let j = Math.floor(minZ / width); j <= z1; j++) each(level, squareOf(i, j));
    }
}

/** The zones of one world. */
export class Zones {
    private readonly zones_ = new Map<string, ZoneDef>();
    private readonly grid_ = new ZoneGrid();
    private readonly listeners_ = new Set<NonNullable<Zones['onChange']>>();
    /** Bumped on every change. */
    revision = 0;
    /** Told the area every change touched (the zone's old and new bounds) and the zone there, so only what stands there is placed again. */
    onChange: ((bounds: [number, number, number, number], zone: ZoneDef) => void) | null = null;

    /** Listens alongside other consumers; the returned function stops listening. */
    subscribe(listener: NonNullable<Zones['onChange']>): () => void {
        this.listeners_.add(listener);
        return () => { this.listeners_.delete(listener); };
    }

    private changed(zone: ZoneDef): void {
        const bounds = zoneBounds(zone);
        this.onChange?.(bounds, zone);
        for (const listener of this.listeners_) listener(bounds, zone);
    }

    set(zone: ZoneDef): void {
        const had = this.zones_.get(zone.id);
        if (had && JSON.stringify(had) === JSON.stringify(zone)) return;
        if (had) this.grid_.remove(had);
        this.zones_.set(zone.id, zone);
        this.grid_.add(zone);
        this.revision++;
        if (had) this.changed(had);
        this.changed(zone);
    }

    delete(id: string): void {
        const had = this.zones_.get(id);
        if (!had) return;
        this.zones_.delete(id);
        this.grid_.remove(had);
        this.revision++;
        this.changed(had);
    }

    get(id: string): ZoneDef | undefined {
        return this.zones_.get(id);
    }

    all(): IterableIterator<ZoneDef> {
        return this.zones_.values();
    }

    /** The zones that hold at (x, z), with how much, highest priority first. */
    at(x: number, z: number, reach = 0): { zone: ZoneDef; weight: number }[] {
        const out: { zone: ZoneDef; weight: number }[] = [];
        for (const zone of this.zones_.size <= FEW_ZONES ? this.zones_.values() : this.grid_.near(x, z, Math.max(reach, 0))) {
            const w = zoneWeight(zone, zoneDistance(zone.shape, x, z) - reach);
            if (w > 0) out.push({ zone, weight: w });
        }
        return out.sort((a, b) => b.zone.priority - a.zone.priority || (a.zone.id < b.zone.id ? -1 : 1));
    }

    /**
     * The zone that keeps out something of radius `radius` carrying `tags` at (x, z), or null. Inside a zone it is kept out; in its
     * edge it is kept out with the zone's weight there, by a draw fixed for that place, so the edge thins instead of ending on a line.
     */
    excluding(x: number, z: number, radius: number, tags: readonly string[], seed: number): ZoneDef | null {
        for (const { zone, weight } of this.at(x, z, radius)) {
            if (!zone.excludes.some((t) => t === '*' || tags.includes(t))) continue;
            if (weight >= 1 || hash01(seed, hashString(zone.id), Math.floor(x * 16), Math.floor(z * 16)) < weight) return zone;
        }
        return null;
    }
}
