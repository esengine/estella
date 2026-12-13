// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    planetLevels.ts
 * @brief   Level plots on a planet's ground: where a base stands, the ground is brought to one height and blends back to its own at the edge.
 *
 * @details A level is a circle or a turned box on the sphere, given by the direction of its middle from the centre, a target height above the
 *          radius and an edge that fades over `falloff` world units. It is laid over what the planet's provider answers, sample by sample, by
 *          `levelPlanetHeights`, which is the only place a level touches a height: the pages, the colliders, the queries and the worlds placed on
 *          the ground all read the provider, so a levelled provider (`levelledPlanetProvider`) gives every one of them the same ground. A worker that
 *          loads the provider's own module is handed the levels with it and wraps it the same way.
 */
import type { PlanetProvider, PlanetRegion, PlanetSamples } from './planetProvider';
import { direction, nodeRect, type SphereNode } from './sphere';

/** A plot levelled on a planet: plain data, so a worker is handed it as it is. */
export interface PlanetLevel {
    /** Stable: the same plot keeps its id while it moves or changes. */
    id: string;
    /** The unit direction of its middle from the planet's centre. */
    centre: readonly [number, number, number];
    /** For a box, the unit direction its `halfU` runs along, at right angles to `centre`; the other side runs along centre x axisU. */
    axisU?: readonly [number, number, number];
    /** A box's half sides, in world units along the ground. */
    halfU?: number;
    halfV?: number;
    /** A circle's radius, in world units along the ground; used when there is no box. */
    radius?: number;
    /** Over how many world units past its outline it blends back to the ground's own height. */
    falloff: number;
    /** The height above the planet's radius it brings the ground to, in world units, or ('ground') the ground's own height at its middle. */
    height: number | 'ground';
}

type Vec3 = readonly [number, number, number];

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** How far a level reaches from its middle, outline and edge together, in world units along the ground. */
export function reachOf(level: PlanetLevel): number {
    const r = level.halfU !== undefined && level.halfV !== undefined ? Math.hypot(level.halfU, level.halfV) : level.radius ?? 0;
    return r + Math.max(level.falloff, 0);
}

/** How far the point (u, v) of the level's tangent plane is outside its outline: negative inside. */
function outside(level: PlanetLevel, u: number, v: number): number {
    if (level.halfU !== undefined && level.halfV !== undefined) {
        const lx = Math.abs(u) - level.halfU, lz = Math.abs(v) - level.halfV;
        return Math.hypot(Math.max(lx, 0), Math.max(lz, 0)) + Math.min(Math.max(lx, lz), 0);
    }
    return Math.hypot(u, v) - (level.radius ?? 0);
}

/** How much of a level holds `d` outside its outline: 1 inside, easing to 0 at its falloff. */
function weightAt(level: PlanetLevel, d: number): number {
    if (d <= 0) return 1;
    if (level.falloff <= 0 || d >= level.falloff) return 0;
    const t = 1 - d / level.falloff;
    return t * t * (3 - 2 * t);
}

/**
 * Brings `heights` (above `radius`, one for each of `count` unit `directions`) to the levels over them, in place. A level whose height is
 * 'ground' must be given as a number here (`resolveLevels`). Levels later in the list are laid over those before them.
 */
export function levelPlanetHeights(heights: Float32Array, directions: Float32Array, count: number, radius: number,
                                   levels: readonly PlanetLevel[]): void {
    for (const level of levels) {
        if (typeof level.height !== 'number') continue;
        const c = level.centre;
        // A cheap test first: a sample further round the sphere than the level reaches is left alone.
        const cosReach = Math.cos(Math.min(reachOf(level) / Math.max(radius, 1e-6), Math.PI / 2));
        const au: Vec3 = level.axisU ?? [0, 0, 0];
        const av: Vec3 = [c[1] * au[2] - c[2] * au[1], c[2] * au[0] - c[0] * au[2], c[0] * au[1] - c[1] * au[0]];
        const target = level.height;
        for (let i = 0; i < count; i++) {
            const dx = directions[i * 3]!, dy = directions[i * 3 + 1]!, dz = directions[i * 3 + 2]!;
            const k = dx * c[0] + dy * c[1] + dz * c[2];
            if (k < cosReach || k <= 0) continue;
            // Where the direction meets the plane touching the sphere at the level's middle, in world units from it.
            const s = radius / k;
            const px = dx * s - c[0] * radius, py = dy * s - c[1] * radius, pz = dz * s - c[2] * radius;
            const u = px * au[0] + py * au[1] + pz * au[2];
            const v = px * av[0] + py * av[1] + pz * av[2];
            const w = weightAt(level, outside(level, level.axisU ? u : Math.hypot(px, py, pz), level.axisU ? v : 0));
            if (w <= 0) continue;
            heights[i] = heights[i]! + (target - heights[i]!) * w;
        }
    }
}

/** The levels with each 'ground' height read from `base` at its middle; null while a provider that answers later has not. */
export function resolveLevels(levels: readonly PlanetLevel[], base: PlanetProvider, region: Omit<PlanetRegion, 'directions' | 'count'>,
                              known: Map<string, number>): PlanetLevel[] {
    return levels.map((level) => {
        if (typeof level.height === 'number') return level;
        const key = `${level.id}:${level.centre.join(',')}:${region.seed}:${region.version}:${region.radius}`;
        let h = known.get(key);
        if (h === undefined) {
            const got = base.sample({ ...region, directions: Float32Array.from(level.centre), count: 1 });
            if (got instanceof Promise) return { ...level, height: 'ground' as const };
            h = got.heights[0] ?? 0;
            known.set(key, h);
        }
        return { ...level, height: h };
    });
}

/** A provider whose ground is `base`'s with `levels` laid over it. With no levels it is `base` itself. */
export function levelledPlanetProvider(base: PlanetProvider, levels: readonly PlanetLevel[]): PlanetProvider & { readonly levels?: readonly PlanetLevel[]; readonly base?: PlanetProvider } {
    if (!levels.length) return base;
    const known = new Map<string, number>();
    const lay = (region: PlanetRegion, got: PlanetSamples): PlanetSamples => {
        const heights = got.heights.slice(0, region.count);
        levelPlanetHeights(heights, region.directions, region.count, region.radius, resolveLevels(levels, base, region, known));
        return { ...got, heights };
    };
    return {
        id: base.id,
        versions: base.versions,
        ...(base.fields ? { fields: base.fields } : {}),
        ...(base.workerSource ? { workerSource: base.workerSource } : {}),
        ...(base.lakes ? { lakes: base.lakes.bind(base) } : {}),
        range: (seed, version, radius) => {
            const [lo, hi] = base.range(seed, version, radius);
            let min = lo, max = hi;
            for (const level of levels) if (typeof level.height === 'number') { min = Math.min(min, level.height); max = Math.max(max, level.height); }
            return [min, max];
        },
        sample: (region) => {
            const got = base.sample(region);
            return got instanceof Promise ? got.then((g) => lay(region, g)) : lay(region, got);
        },
        levels,
        base,
    };
}

/** The levels a provider lays over its base, for a worker to wrap the base with; none for a provider that is not levelled. */
export function levelsOfProvider(provider: PlanetProvider): readonly PlanetLevel[] | undefined {
    const levels = (provider as { levels?: readonly PlanetLevel[] }).levels;
    return levels && levels.length ? levels : undefined;
}

/**
 * A zone of a generated world (worldgen/zones.ts) that levels its ground, as a planet whose centre is at `centre` with `radius` levels it; null
 * for one that does not level, or has no world position to stand at. Zones are taken as data, so a planet needs no world generation to read them.
 */
export function planetLevelOfZone(zone: {
    id: string; falloff: number; flatten?: number | 'ground' | 'at';
    shape: { type: 'circle'; x: number; z: number; radius: number; y?: number } | { type: 'rect'; x: number; z: number; halfX: number; halfZ: number; yaw?: number; y?: number; facing?: readonly [number, number, number] };
}, centre: Vec3, radius: number): PlanetLevel | null {
    const s = zone.shape;
    if (zone.flatten === undefined || s.y === undefined) return null;
    const px = s.x - centre[0], py = s.y - centre[1], pz = s.z - centre[2];
    const len = Math.hypot(px, py, pz);
    if (len < 1e-9) return null;
    const c: [number, number, number] = [px / len, py / len, pz / len];
    const height = zone.flatten === 'at' ? len - radius : zone.flatten;
    const falloff = Math.max(zone.falloff, 0);
    if (s.type === 'circle') return { id: zone.id, centre: c, radius: s.radius, falloff, height };
    // A box's own turn: the way it faces, laid onto the ground at its middle; without one, the world's x turned by its yaw.
    const want: Vec3 = s.facing ?? [Math.cos(s.yaw ?? 0), 0, Math.sin(s.yaw ?? 0)];
    let k = dot(want, c);
    let ux = want[0] - c[0] * k, uy = want[1] - c[1] * k, uz = want[2] - c[2] * k;
    let ul = Math.hypot(ux, uy, uz);
    if (ul < 1e-6) {
        // Facing straight up or down: any way along the ground will do, the world's z laid onto it.
        k = c[2];
        ux = -c[0] * k; uy = -c[1] * k; uz = 1 - c[2] * k;
        ul = Math.hypot(ux, uy, uz) || 1;
    }
    return { id: zone.id, centre: c, axisU: [ux / ul, uy / ul, uz / ul], halfU: s.halfX, halfV: s.halfZ, falloff, height };
}

/** The provider a levelled one lays its plots over, or the provider itself. */
export function baseOfProvider(provider: PlanetProvider): PlanetProvider {
    return (provider as { base?: PlanetProvider }).base ?? provider;
}

/** The levels that differ between two lists: those that came, went or changed, so the ground under each old and new place is made again. */
export function changedPlanetLevels(before: readonly PlanetLevel[], after: readonly PlanetLevel[]): PlanetLevel[] {
    const was = new Map(before.map((l) => [l.id, JSON.stringify(l)]));
    const now = new Map(after.map((l) => [l.id, JSON.stringify(l)]));
    const out: PlanetLevel[] = [];
    for (const l of after) if (was.get(l.id) !== now.get(l.id)) out.push(l);
    for (const l of before) if (was.get(l.id) !== now.get(l.id)) out.push(l);
    return out;
}

/** Whether a level reaches a node of the planet's tree: the cone round its middle meets the cone round the node's. */
export function levelReachesNode(level: PlanetLevel, levels: number, node: SphereNode, radius: number): boolean {
    const { u0, v0, span } = nodeRect(levels, node);
    const mid = direction(node.face, u0 + span / 2, v0 + span / 2);
    const ml = Math.hypot(mid[0], mid[1], mid[2]) || 1;
    const m: Vec3 = [mid[0] / ml, mid[1] / ml, mid[2] / ml];
    let nodeAngle = 0;
    for (const [s, t] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        const c = direction(node.face, u0 + span * s, v0 + span * t);
        const cl = Math.hypot(c[0], c[1], c[2]) || 1;
        nodeAngle = Math.max(nodeAngle, Math.acos(Math.min(1, Math.max(-1, dot(m, [c[0] / cl, c[1] / cl, c[2] / cl])))));
    }
    const between = Math.acos(Math.min(1, Math.max(-1, dot(m, level.centre))));
    return between <= nodeAngle + reachOf(level) / Math.max(radius, 1e-6) + 1e-6;
}
