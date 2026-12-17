// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    build.ts
 * @brief   Triangles in, {@link NavMesh} out — the whole bake, in one place.
 *
 * The one place world units become the voxel counts the stages work in. The stages follow Recast's published
 * pipeline (Mikko Mononen, zlib); this is an independent implementation, not a port of its source.
 */

import type { Vec3 } from '../../../types';
import { NavMesh, type NavLinkSegment } from '../NavMesh';
import {
    NavHeightfield, heightfieldColumns, rasterizeTriangles,
    filterLowHangingWalkableObstacles, filterLedgeSpans, filterWalkableLowHeightSpans, NAV_AREA_NULL,
} from './heightfield';
import { log } from '../../../util/logger';
import {
    NavCompactField, erodeWalkableArea, markObstacles, markAreas,
    type NavObstacleBox, type NavAreaBox,
} from './compact';
import { buildRegionsMonotone } from './regions';
import { buildContours } from './contours';
import { buildPolyMesh } from './polymesh';

export interface BuildNavMeshOptions {
    /** World units, like every length here. */
    min: Vec3;
    max: Vec3;
    /** Voxel size in the ground plane; finer hugs the geometry closer and bakes slower. */
    cellSize: number;
    /** Wants to be several times smaller than `cellSize`: it decides whether two floors are one. */
    cellHeight: number;
    maxSlopeDegrees?: number;
    agentHeight?: number;
    /** The mesh is pulled back from every wall by this, so routes clear walls by construction. */
    agentRadius?: number;
    stepHeight?: number;
    /** How far a simplified outline may stray from the raw one. */
    maxSimplificationError?: number;
    /** Wall edges longer than this are split; 0 leaves them alone. */
    maxEdgeLength?: number;
    /** Squared world units; an unreachable patch smaller than this gets no polygon. */
    minRegionArea?: number;
    /** Six is the default this is tuned around. */
    maxVertsPerPoly?: number;
    obstacles?: readonly NavObstacleBox[];
    links?: readonly NavLinkSegment[];
    /**
     * Cells along each side baked only to be thrown away, for a tile: walls beyond the edge still erode, the open
     * edge is not a wall, and polygons stop exactly on the inner box.
     */
    border?: number;
    areas?: readonly NavAreaBox[];
}

export function buildNavMesh(
    verts: Float32Array, indices: ArrayLike<number>, opts: BuildNavMeshOptions,
): NavMesh {
    const cs = opts.cellSize;
    const ch = opts.cellHeight;
    const agentRadius = opts.agentRadius ?? 0;

    const slopeCos = Math.cos(((opts.maxSlopeDegrees ?? 45) * Math.PI) / 180);
    // A span is at least one voxel tall, so an agent with no stated height still needs one voxel of headroom.
    const walkableHeight = Math.max(1, Math.ceil((opts.agentHeight ?? 0) / ch));
    const walkableClimb = Math.floor((opts.stepHeight ?? 0) / ch);
    const walkableRadius = Math.ceil(agentRadius / cs);
    const maxError = (opts.maxSimplificationError ?? cs * 1.3) / cs;
    const maxEdgeLen = Math.floor((opts.maxEdgeLength ?? cs * 12) / cs);
    const minRegionArea = Math.max(1, Math.round((opts.minRegionArea ?? (cs * 8) ** 2) / (cs * cs)));

    const size = heightfieldColumns(opts.min, opts.max, cs);
    if (size.width * size.depth > MAX_COLUMNS) {
        log.warn('nav', `a navigation volume ${size.width}x${size.depth} cells across is too`
            + ` big to voxelise — raise cellSize (now ${cs}) or shrink the volume`);
        return emptyMesh(agentRadius, cs);
    }

    const hf = new NavHeightfield(opts.min, opts.max, cs, ch);
    rasterizeTriangles(hf, verts, indices, slopeCos, walkableClimb);
    filterLowHangingWalkableObstacles(hf, walkableClimb);
    filterLedgeSpans(hf, walkableHeight, walkableClimb);
    filterWalkableLowHeightSpans(hf, walkableHeight);

    const chf = new NavCompactField(hf, walkableHeight, walkableClimb);
    if (opts.obstacles?.length) markObstacles(chf, opts.obstacles);
    // An area only prices ground: it erodes nothing and writes only over walkable spans.
    if (opts.areas?.length) markAreas(chf, opts.areas);
    erodeWalkableArea(chf, walkableRadius);
    if (opts.border) dropBorder(chf, opts.border);
    buildRegionsMonotone(chf, minRegionArea, opts.border ?? 0);

    const contours = buildContours(chf, maxError, maxEdgeLen);
    const mesh = buildPolyMesh(contours, opts.maxVertsPerPoly ?? 6);

    const world = new Float32Array(mesh.vertCount * 3);
    for (let i = 0; i < mesh.vertCount; i++) {
        world[i * 3] = opts.min.x + mesh.verts[i * 3]! * cs;
        world[i * 3 + 1] = opts.min.y + mesh.verts[i * 3 + 1]! * ch;
        world[i * 3 + 2] = opts.min.z + mesh.verts[i * 3 + 2]! * cs;
    }

    const built = new NavMesh({
        verts: world,
        polys: mesh.polys,
        neis: mesh.neis,
        polyCount: mesh.polyCount,
        maxVertsPerPoly: mesh.maxVertsPerPoly,
        areas: mesh.areas,
        agentRadius,
        // A point is only ever off the mesh by the erosion plus one voxel of rounding.
        snapDistance: agentRadius + cs,
        // Within an agent's height plus a step it could be standing on the floor; further is another storey.
        verticalReach: Math.max((opts.agentHeight ?? 0) + (opts.stepHeight ?? 0), ch * 4),
    });
    if (opts.links?.length) built.connect(opts.links);
    return built;
}

/** Past this a bake is minutes of work and a level-sized heap; a warning beats a frozen editor. */
const MAX_COLUMNS = 1_000_000;

/** Run after erosion has read the border cells. */
function dropBorder(chf: NavCompactField, border: number): void {
    const { width: w, depth: d } = chf;
    for (let z = 0; z < d; z++) {
        for (let x = 0; x < w; x++) {
            if (x >= border && x < w - border && z >= border && z < d - border) continue;
            const c = x + z * w;
            const start = chf.cellIndex[c]!;
            for (let i = start; i < start + chf.cellCount[c]!; i++) chf.areas[i] = NAV_AREA_NULL;
        }
    }
}

function emptyMesh(agentRadius: number, cellSize: number): NavMesh {
    return new NavMesh({
        verts: new Float32Array(0),
        polys: new Int32Array(0),
        neis: new Int32Array(0),
        polyCount: 0,
        maxVertsPerPoly: 6,
        areas: new Uint8Array(0),
        agentRadius,
        snapDistance: agentRadius + cellSize,
        verticalReach: 0,
    });
}
