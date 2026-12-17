// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    nearest.ts
 * @brief   The entities of a kind nearest a point, as an "interact" button needs them.
 *
 * One linear pass over the entities carrying the component: fine for hundreds per press or per frame; many
 * thousands want a spatial index of their own.
 */
import type { ComponentDef } from '../ecs/component';
import { Disabled, Marker, Transform, type MarkerData } from '../ecs/component';
import { borrowedComponentReader } from '../ecs/borrowedComponentReader';
import type { World } from '../ecs/world';
import type { Entity } from '../types';

/** `x`/`y` are in the plane the distance was measured on. */
export interface NearEntity {
    entity: Entity;
    distance: number;
    x: number;
    y: number;
}

/** @experimental */
export interface NearestOptions<D> {
    /** World units; default any distance. */
    radius?: number;
    /** Ties keep world query order. Defaults to all. */
    limit?: number;
    /** Asked after the radius test. */
    filter?(entity: Entity, data: D): boolean;
    /** The screen plane (default) or the ground. */
    plane?: 'xy' | 'xz';
    /** Optional origin on the remaining axis (Y for XZ, Z for XY). Includes that axis in radius and ordering. */
    elevation?: number;
}

/** Nearest first. Entities with `Disabled` are skipped. */
export function nearestEntities<D>(
    world: World, component: ComponentDef<D>, from: { x: number; y: number }, options: NearestOptions<D> = {},
): NearEntity[] {
    const found: NearEntity[] = [];
    const limit = options.limit === undefined ? Infinity : Math.max(0, Math.trunc(options.limit) || 0);
    const byDistance = (a: NearEntity, b: NearEntity) => a.distance - b.distance;
    let cutoff = Infinity;
    visitNearbyEntities(world, component, from, (entity, distance, x, y) => {
        if (!limit || (found.length >= limit && distance >= cutoff)) return;
        if (limit === 1) {
            cutoff = distance;
            found[0] = { entity, distance, x, y };
            return;
        }
        found.push({ entity, distance, x, y });
        // Compact in batches. Stable sorting keeps earlier ties ahead of new
        // ones, so no later match at the cutoff can displace a retained hit.
        if (found.length === 2 * limit) {
            found.sort(byDistance);
            found.length = limit;
            cutoff = found[limit - 1].distance;
        }
    }, options);
    if (found.length > 1) found.sort(byDistance);
    if (found.length > limit) found.length = limit;
    return found;
}

/**
 * Visit the same matches as nearestEntities in world query order, without
 * building or sorting a result array. Coordinates use the requested plane.
 * @experimental
 */
export function visitNearbyEntities<D>(
    world: World, component: ComponentDef<D>, from: { x: number; y: number },
    visit: (entity: Entity, distance: number, x: number, y: number) => void,
    options: Omit<NearestOptions<D>, 'limit'> = {},
): void {
    world.ensureTransformsComposed();
    const radius = options.radius ?? Infinity;
    const ground = options.plane === 'xz';
    const entities = world.getEntitiesWithComponents([component, Transform]);
    if (!entities.length) return;
    const read = borrowedComponentReader(world, Transform);
    for (const entity of entities) {
        if (world.has(entity, Disabled)) continue;
        // The filter may itself read a transform, overwriting the borrowed row.
        const at = read(entity).worldPosition;
        const x = at.x;
        const y = ground ? at.z : at.y;
        const dx = x - from.x, dy = y - from.y;
        const distance = options.elevation === undefined ? Math.hypot(dx, dy)
            : Math.hypot(dx, dy, (ground ? at.y : at.z) - options.elevation);
        if (distance > radius) continue;
        if (options.filter && !options.filter(entity, world.get(entity, component) as D)) continue;
        visit(entity, distance, x, y);
    }
}

/**
 * Markers near a point, nearest first. `type` keeps markers of that type (or any of several); `has` keeps those
 * whose `properties` carry every given key and value.
 */
export function nearestMarkers(
    world: World, from: { x: number; y: number },
    options: Omit<NearestOptions<MarkerData>, 'filter'> & { type?: string | readonly string[]; has?: Readonly<Record<string, string>> } = {},
): NearEntity[] {
    const types = options.type === undefined ? null : typeof options.type === 'string' ? [options.type] : options.type;
    const { type: _type, has, ...rest } = options;
    return nearestEntities(world, Marker, from, {
        ...rest,
        filter: (_entity, marker) => (types === null || types.includes(marker.type))
            && (has === undefined || Object.entries(has).every(([key, value]) => marker.properties[key] === value)),
    });
}
