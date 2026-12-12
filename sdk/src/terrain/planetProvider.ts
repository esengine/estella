// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    planetProvider.ts
 * @brief   Ground on a sphere made by a generator a game names: one function of a direction, versioned, the same on every machine.
 *
 * @details The provider of flat ground (provider.ts) answers for a square of world positions; this one answers for directions from a planet's
 *          centre, because a sphere has no x and z. It is handed the unit directions to sample and the radius they are on, and gives back the height
 *          above that radius at each and, if it paints the ground, four layer weights. The same rules hold: every sample is the same function read
 *          at another direction, so two pages that share an edge share its samples; a version names an algorithm for good.
 */
import type { TerrainSamples } from './provider';

/** What a planet provider answers: the heights and paint of a terrain's, and the values of the fields it names, a sample after another. */
export interface PlanetSamples extends TerrainSamples {
    /** `fields.length` values a sample, in the order the provider's `fields` names them. */
    fields?: Float32Array;
}

/** What a provider is asked to sample: a list of unit directions from the planet's centre. */
export interface PlanetRegion {
    /** The world (a planet) the ground belongs to, as the game names it. */
    world: string;
    seed: number;
    /** The generator version the planet was made with. */
    version: number;
    /** The planet's radius in metres: a provider reasons in metres, a direction is only where. */
    radius: number;
    /** `count` unit directions, x, y, z one after the other. */
    directions: Float32Array;
    count: number;
}

/** A generator of ground on a sphere. */
export interface PlanetProvider {
    /** The name a Planet asks for it by. */
    readonly id: string;
    /** The generator versions it can still make. */
    readonly versions: readonly number[];
    /** The least and most height above the radius its ground can have for this seed, version and radius: what the GPU encodes heights over. */
    range(seed: number, version: number, radius: number): [number, number];
    /**
     * The names of fields the ground has beyond its height and paint, which a generated world reads as part of its environment (an ecology: how much of
     * a place is a wetland). A game's own generator decides them, so the ground that is drawn and what grows on it come from one function.
     */
    readonly fields?: readonly string[];
    /**
     * The text of a self-contained module (plain JavaScript, no imports) whose default export is this provider's `id`, `versions`, `fields` and `sample`, so that
     * a worker can load the generator and a generated world can be laid out off the main thread. Absent, the world is laid out on the main thread.
     */
    readonly workerSource?: string;
    /** The ground in the directions asked: heights in metres above the radius, the layer weights if it paints, and its fields if it has any. May answer later. */
    sample(region: PlanetRegion): PlanetSamples | Promise<PlanetSamples>;    /**
     * The lakes its ground holds for this seed, version and radius: water standing in hollows above the sea, which the planet draws as it draws its sea.
     * Absent, or none, the planet has only its sea.
     */
    lakes?(seed: number, version: number, radius: number): readonly PlanetLake[] | Promise<readonly PlanetLake[]>;
}

/**
 * Water standing in a hollow of a planet's ground: the direction of its middle from the centre, the height of its surface above the radius, and how
 * far it reaches from its middle along each of `shore.length` ways round it (the first along the middle's first tangent, then turning about the
 * middle), in world units over the ground. The ground stands above the surface at the end of each way, so the water is closed in by it.
 */
export interface PlanetLake {
    direction: readonly [number, number, number];
    level: number;
    shore: readonly number[];
}

/**
 * How deep a lake stands over ground `height` above the radius in unit direction `d`, for the lakes whose shores close round that place: the most of
 * their levels less the height, below zero on ground over the water (an island, the shore) by how far over it. -Infinity where no lake reaches.
 * `radius` is the planet's.
 */
export function lakeDepthAt(lakes: readonly PlanetLake[], radius: number, d: readonly [number, number, number], height: number): number {
    let deepest = -Infinity;
    for (const lake of lakes) {
        if (lake.level - height <= deepest) continue;
        const c = lake.direction;
        const cos = d[0] * c[0] + d[1] * c[1] + d[2] * c[2];
        const r = radius + lake.level;
        let reach = 0;
        for (const s of lake.shore) reach = Math.max(reach, s);
        if (cos < Math.cos(Math.min(reach / r, Math.PI))) continue;
        const [a, b] = lakeTangents(c);
        const u = d[0] * a[0] + d[1] * a[1] + d[2] * a[2], v = d[0] * b[0] + d[1] * b[1] + d[2] * b[2];
        const ways = lake.shore.length;
        const turn = ((Math.atan2(v, u) / (Math.PI * 2)) * ways + ways) % ways;
        const w = Math.floor(turn), f = turn - w;
        const shore = lake.shore[w % ways]! * (1 - f) + lake.shore[(w + 1) % ways]! * f;
        if (Math.acos(Math.min(cos, 1)) * r <= shore) deepest = lake.level - height;
    }
    return deepest;
}

/** The two tangents at a unit direction that a lake's `shore` turns from: the same for the lake's maker and its drawer. */
export function lakeTangents(d: readonly [number, number, number]): [[number, number, number], [number, number, number]] {
    let ax = Math.abs(d[0]) < 0.9 ? 1 : 0, ay = ax ? 0 : 1, az = 0;
    const dot = ax * d[0] + ay * d[1] + az * d[2];
    ax -= d[0] * dot; ay -= d[1] * dot; az -= d[2] * dot;
    const al = Math.hypot(ax, ay, az) || 1;
    ax /= al; ay /= al; az /= al;
    return [[ax, ay, az], [d[1] * az - d[2] * ay, d[2] * ax - d[0] * az, d[0] * ay - d[1] * ax]];
}

const providers_ = /* @__PURE__ */ new Map<string, PlanetProvider>();

/**
 * Makes `provider` available to every Planet that names it. A second provider under the same id replaces the first. A planet that named one not yet
 * registered (a script registers it after the scene loaded) is made once it is.
 * @experimental
 */
export function registerPlanetProvider(provider: PlanetProvider): void {
    providers_.set(provider.id, provider);
}

/** The provider registered under `id`, if any. */
export function planetProvider(id: string): PlanetProvider | undefined {
    return providers_.get(id);
}
