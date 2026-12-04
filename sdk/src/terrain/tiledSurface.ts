// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { TerrainSource } from './source';
import { TerrainSurface, TILE_CELLS, surfaceRayInterval, type SurfaceTile } from './surface';
import type { TerrainTileEntry, TiledSource } from './tiles';

type Bounds = NonNullable<TerrainSource['bounds']>;
type Ray = Parameters<TerrainSurface['raycast']>;

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

/** One authored rectangle cut out of the common collision lattice. */
class TiledRegionSurface extends TerrainSurface {
    private missingNode = false;

    constructor(source: TerrainSource, cell: number, readonly rect: Bounds,
                private readonly lattice: TerrainSurface) {
        super(source, cell);
    }

    protected override get bounds(): Bounds { return this.rect; }

    override node(i: number, k: number): number | null {
        const [x0, z0, x1, z1] = this.rect;
        // Nodes beyond the one-cell apron do not contribute to the clipped mesh.
        const x = clamp(i, Math.floor(x0 / this.cell), Math.ceil(x1 / this.cell));
        const z = clamp(k, Math.floor(z0 / this.cell), Math.ceil(z1 / this.cell));
        const height = this.lattice.node(x, z);
        if (height === null) this.missingNode = true;
        return height;
    }

    trace(ray: Ray): { hit: ReturnType<TerrainSurface['raycast']>; pending: boolean } {
        this.missingNode = false;
        const hit = this.raycast(...ray);
        return { hit, pending: this.missingNode };
    }
}

export class TiledTerrainSurface extends TerrainSurface {
    private readonly regions = new Map<TerrainTileEntry, TiledRegionSurface>();

    constructor(source: TerrainSource, cell: number, private readonly tiled: TiledSource) {
        super(source, cell);
    }

    private region(tile: TerrainTileEntry): TiledRegionSurface {
        let region = this.regions.get(tile);
        if (!region) {
            const [x0, z0, x1, z1] = this.tiled.bounds;
            const { tilesX, tilesZ } = this.tiled.doc;
            const xAt = (x: number): number => x === tilesX ? x1 : x0 + (x1 - x0) * (x / tilesX);
            const zAt = (z: number): number => z === tilesZ ? z1 : z0 + (z1 - z0) * (z / tilesZ);
            region = new TiledRegionSurface(this.source, this.cell,
                [xAt(tile.x), zAt(tile.z), xAt(tile.x + 1), zAt(tile.z + 1)], this);
            this.regions.set(tile, region);
        }
        return region;
    }

    private regionAt(x: number, z: number): TiledRegionSurface | undefined {
        const tile = this.tiled.heightTileAt(x, z);
        return tile && this.region(tile);
    }

    override node(i: number, k: number): number | null {
        const [x0, z0, x1, z1] = this.tiled.bounds;
        const x = clamp(i * this.cell, x0, x1), z = clamp(k * this.cell, z0, z1);
        if (this.tiled.heightTileAt(x, z)) return this.source.height(x, z);

        // Extend a lattice node inside a hole from the nearest authored edge. Pick the same
        // node for every region that shares it, so neighbouring triangles keep the same plane.
        const c = this.cell;
        let nearest = Infinity, sampleX = x, sampleZ = z;
        for (const tile of this.tiled.heightTilesOver(x - c, z - c, x + c, z + c)) {
            const b = this.region(tile).rect;
            const sx = clamp(x, b[0], b[2]), sz = clamp(z, b[1], b[3]);
            const distance = (x - sx) ** 2 + (z - sz) ** 2;
            if (distance < nearest || (distance === nearest && (sz < sampleZ || (sz === sampleZ && sx < sampleX)))) {
                nearest = distance;
                sampleX = sx;
                sampleZ = sz;
            }
        }
        return nearest < Infinity ? this.source.height(sampleX, sampleZ) : null;
    }

    override covers(x: number, z: number): boolean {
        return this.tiled.heightTileAt(x, z) !== undefined;
    }

    override height(x: number, z: number): number | null {
        return this.regionAt(x, z)?.height(x, z) ?? null;
    }

    override normal(x: number, z: number): [number, number, number] | null {
        return this.regionAt(x, z)?.normal(x, z) ?? null;
    }

    override sample(x: number, z: number): ReturnType<TerrainSurface['sample']> {
        return this.regionAt(x, z)?.sample(x, z) ?? null;
    }

    override tile(tx: number, tz: number): SurfaceTile | null {
        const span = TILE_CELLS * this.cell;
        const x0 = tx * span, z0 = tz * span, x1 = x0 + span, z1 = z0 + span;
        const parts: SurfaceTile[] = [];
        let positionsLength = 0, indicesLength = 0;
        for (const entry of this.tiled.heightTilesOver(x0, z0, x1, z1)) {
            const region = this.region(entry);
            const [left, back, right, front] = region.rect;
            if (right <= x0 || front <= z0 || left >= x1 || back >= z1) continue;
            const part = region.tile(tx, tz);
            if (!part) return null;
            parts.push(part);
            positionsLength += part.positions.length;
            indicesLength += part.indices.length;
        }
        if (parts.length <= 1) return parts[0] ?? null;
        const positions = new Float32Array(positionsLength), indices = new Uint32Array(indicesLength);
        let pi = 0, ii = 0;
        for (const part of parts) {
            positions.set(part.positions, pi);
            for (const index of part.indices) indices[ii++] = index + pi / 3;
            pi += part.positions.length;
        }
        return { x0: parts[0]!.x0, z0: parts[0]!.z0, positions, indices };
    }

    override raycast(...ray: Ray): ReturnType<TerrainSurface['raycast']> {
        const [ox, , oz, dx, dy, dz] = ray;
        const len = Math.hypot(dx, dy, dz);
        if (!(len > 0)) return null;
        const ux = dx / len, uz = dz / len;
        const unit: Ray = [ox, ray[1], oz, ux, dy / len, uz, ray[6]];
        const { minHeight, maxHeight } = this.source;
        const range = surfaceRayInterval(...unit, minHeight, maxHeight, this.tiled.bounds);
        if (!range) return null;
        const [start, end] = range;
        const x0 = ox + ux * start, x1 = ux === 0 ? ox : ox + ux * end;
        const z0 = oz + uz * start, z1 = uz === 0 ? oz : oz + uz * end;
        const candidates: { entry: number; region: TiledRegionSurface }[] = [];
        for (const tile of this.tiled.heightTilesOver(Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1))) {
            const region = this.region(tile);
            const overlap = surfaceRayInterval(...unit, minHeight, maxHeight, region.rect);
            if (overlap) candidates.push({ entry: overlap[0], region });
        }
        candidates.sort((a, b) => a.entry - b.entry);
        let closest: ReturnType<TerrainSurface['raycast']> = null;
        for (const { entry, region } of candidates) {
            if (closest && entry > closest.distance) break;
            const { hit, pending } = region.trace(ray);
            if (pending) return null;
            if (hit && (!closest || hit.distance < closest.distance)) closest = hit;
        }
        return closest;
    }
}
