// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cells.ts
 * @brief   The cooked world format, and the pure decision of which cells should exist.
 *
 * Kept apart from the streamer so the union rule and the hysteresis band can be tested without building a world.
 */

/** One cooked cell: an additive scene and the ground it covers. @experimental */
export interface WorldCell {
    /** Registered scene name. */
    name: string;
    /** Package-relative document path. */
    path: string;
    /** Grid coordinate on the manifest's plane. */
    x: number;
    z: number;
    /**
     * World-unit box: the grid square unioned with where its content reaches. Distance is measured to this box, so
     * a prop overhanging the edge belongs to the cell.
     */
    minX: number;
    minZ: number;
    maxX: number;
    maxZ: number;
    /** Authored entities inside, for checking a report against the world. */
    entityCount: number;
    /** Top-level authored entities, each one a residency atom. */
    rootCount: number;
    /** Package-relative far proxy document, when the cook baked one. */
    proxy?: string;
}

/** @experimental */
export interface WorldManifest {
    version: number;
    /** Registered name of the persistent scene. */
    scene: string;
    /** World units. */
    cellSize: number;
    /**
     * `'xz'` (default, and for manifests without the field) or `'xy'` for a 2D world. A cell's `z`, `minZ` and
     * `maxZ` are the plane's second axis, so world y on `'xy'`.
     */
    plane?: 'xz' | 'xy';
    /**
     * Persistent authored ids that cells hold hard references to. Only these are kept resolvable; a table of every
     * row would cost the whole world for a handful of references.
     */
    persistentRefs: number[];
    cells: WorldCell[];
    /** Distance within which a non-resident cell shows its far proxy. Absent when the world has none. */
    farDistance?: number;
}

/** @experimental */
export interface ResidencySource {
    x: number;
    z: number;
    loadRadius: number;
    unloadRadius: number;
    /** Never below `loadRadius`. */
    prefetchRadius: number;
}

/** Defaults to the ground for manifests without the field. @experimental */
export function manifestPlane(manifest: { plane?: 'xz' | 'xy' } | null): 'xz' | 'xy' {
    return manifest?.plane === 'xy' ? 'xy' : 'xz';
}

/** z on the ground, y on the screen plane. @experimental */
export function planeSecond(position: { y: number; z?: number }, plane: 'xz' | 'xy'): number {
    return plane === 'xy' ? position.y : position.z ?? 0;
}

/** @experimental */
export interface ResidencyDecision {
    /** Every cell that should exist after this tick, in manifest order. */
    target: string[];
    /**
     * Cells worth preparing. Usually a superset of the demanded ones, but not by rule: a cell held by hysteresis
     * can sit past every prefetch radius.
     */
    prefetch: string[];
    /** Demanded and not resident, nearest first. */
    toLoad: string[];
    toUnload: string[];
}

/**
 * The one cell rule, shared by the cook (assigning roots) and the editor grid, which must not drift. `z` is the
 * plane's second coordinate: world z on the ground, world y on the screen plane.
 */
export function cellAt(x: number, z: number, cellSize: number): { x: number; z: number } {
    return { x: Math.floor(x / cellSize), z: Math.floor(z / cellSize) };
}

/** The bare grid square; a {@link WorldCell}'s box adds its content's overhang and is usually larger. */
export function cellSquare(cellX: number, cellZ: number, cellSize: number): {
    minX: number; minZ: number; maxX: number; maxZ: number;
} {
    const minX = cellX * cellSize;
    const minZ = cellZ * cellSize;
    return { minX, minZ, maxX: minX + cellSize, maxZ: minZ + cellSize };
}

/**
 * Distance to the box, zero inside. Not to the centre: a centre treats a diagonal corner like a cell away, which
 * opens holes in a grid world.
 */
export function distanceToCell(cell: WorldCell, x: number, z: number): number {
    return distanceOrLowerBound(cell, x, z);
}

/** Outside the limit, the larger axis gap is enough to rule out membership. */
function distanceOrLowerBound(cell: WorldCell, x: number, z: number, limit?: number): number {
    const dx = Math.max(cell.minX - x, 0, x - cell.maxX);
    const dz = Math.max(cell.minZ - z, 0, z - cell.maxZ);
    if (dx === 0) return dz;
    if (dz === 0) return dx;
    if (limit !== undefined && (dx > limit || dz > limit)) return Math.max(dx, dz);
    return Math.hypot(dx, dz);
}

interface SourceReach { x: number; z: number; reach: number }

export interface SourceBounds {
    minX: number; minZ: number; maxX: number; maxZ: number;
    /** Radius at which an idle cell can start work. Active cells are always reconciled. */
    reach: number;
    /** Multiple sources may leave gaps inside their enclosing box. */
    individual?: SourceReach[];
}

/** Conservative bounds for one reconciliation. Exact membership and ordering still use distanceToCell. */
export function sourceBounds(sources: readonly ResidencySource[]): SourceBounds {
    if (sources.length === 1) {
        const { x, z, loadRadius, prefetchRadius } = sources[0]!;
        return { minX: x, minZ: z, maxX: x, maxZ: z, reach: Math.max(loadRadius, prefetchRadius) };
    }
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, reach = -Infinity;
    const individual: SourceReach[] = [];
    for (const { x, z, loadRadius, prefetchRadius } of sources) {
        const sourceReach = Math.max(loadRadius, prefetchRadius);
        minX = Math.min(minX, x);
        minZ = Math.min(minZ, z);
        maxX = Math.max(maxX, x);
        maxZ = Math.max(maxZ, z);
        reach = Math.max(reach, sourceReach);
        individual.push({ x, z, reach: sourceReach });
    }
    return { minX, minZ, maxX, maxZ, reach, individual };
}

/** Only reject a box when even the separation on one axis exceeds every source's reach. */
export function outsideSourceReach(cell: WorldCell, bounds: SourceBounds, radius: number): boolean {
    return cell.minX - bounds.maxX > radius || bounds.minX - cell.maxX > radius ||
        cell.minZ - bounds.maxZ > radius || bounds.minZ - cell.maxZ > radius;
}

function outsidePointReach(cell: WorldCell, x: number, z: number, radius: number): boolean {
    return cell.minX - x > radius || x - cell.maxX > radius ||
        cell.minZ - z > radius || z - cell.maxZ > radius;
}

/** Refine a multi-source box. Far proxies supply the same radius for every source. */
export function withinIndividualReach(cell: WorldCell, sources: readonly SourceReach[], radius?: number): boolean {
    for (let i = 0; i < sources.length; i++) {
        const source = sources[i]!;
        const sourceReach = radius ?? source.reach;
        if (outsidePointReach(cell, source.x, source.z, sourceReach)) continue;
        return true;
    }
    return false;
}

/**
 * A union over sources, never a fold, so a second camera cannot unload the world the first stands in. In at
 * `loadRadius`, out past `unloadRadius`. `restoring` gets the same band for cells rebuilt in a replacement world.
 */
export function desiredResidency(
    cells: readonly WorldCell[],
    sources: readonly ResidencySource[],
    resident: ReadonlySet<string>,
    restoring?: ReadonlySet<string>,
): ResidencyDecision {
    const target: string[] = [];
    const toUnload: string[] = [];
    const queued: Array<{ name: string; distance: number; load: boolean; prefetch: boolean }> = [];
    const ranges = sources.map(source => {
        const { x, z, loadRadius } = source;
        const keep = Math.max(loadRadius, source.unloadRadius);
        const prefetch = Math.max(loadRadius, source.prefetchRadius);
        const reach = sources.length > 1 ? Math.max(keep, prefetch) : undefined;
        return { x, z, load: loadRadius, keep, prefetch, reach };
    });
    for (const cell of cells) {
        let wanted = false;
        let kept = false;
        let speculated = false;
        let nearest = Infinity;
        let outsideReach = Infinity;
        for (const source of ranges) {
            const distance = distanceOrLowerBound(cell, source.x, source.z, source.reach);
            if (source.reach !== undefined && distance > source.reach) {
                if (distance < outsideReach) outsideReach = distance;
                continue;
            }
            if (distance < nearest) nearest = distance;
            if (distance <= source.load) wanted = true;
            // keep = max(load, unload), so an inverted band cannot drop a cell at the distance that asked for it.
            else if (distance <= source.keep) kept = true;
            if (distance <= source.prefetch) speculated = true;
        }
        const isResident = resident.has(cell.name);
        const demanded = wanted || (kept && (isResident || (restoring?.has(cell.name) ?? false)));
        const load = demanded && !isResident;
        // A source outside its own radius may still be closer than the one that asked. Skip exact distance when an
        // axis already rules out a closer source.
        if (outsideReach < nearest && (speculated || load)) {
            for (const source of sources) {
                if (outsidePointReach(cell, source.x, source.z, nearest)) continue;
                const distance = distanceToCell(cell, source.x, source.z);
                if (distance < nearest) nearest = distance;
            }
        }
        if (speculated || load) queued.push({ name: cell.name, distance: nearest, load, prefetch: speculated });
        if (demanded) target.push(cell.name);
        else if (isResident) toUnload.push(cell.name);
    }
    // Both queues are nearest first; the stable sort keeps ties in manifest order.
    queued.sort((a, b) => a.distance - b.distance);
    const prefetch: string[] = [], toLoad: string[] = [];
    for (const entry of queued) {
        if (entry.prefetch) prefetch.push(entry.name);
        if (entry.load) toLoad.push(entry.name);
    }
    return { target, prefetch, toLoad, toUnload };
}
