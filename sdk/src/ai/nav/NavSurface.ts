// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavSurface.ts
 * @brief   What "somewhere an agent can walk" means to everything that uses one.
 *
 * A grid (a tilemap, editable a cell at a time while running) and a baked polygon mesh (sloped, multi-level
 * ground) both implement `NavSurface`, so the agent driver, the `Nav` resource and the overlays never branch on
 * which one they have.
 */

import type { Vec3 } from '../../types';

/** A flat scene names points in two axes. */
export interface NavPoint {
    x: number;
    y: number;
    z?: number;
}

export interface NavQueryOptions {
    /** Width of the body being routed; 0 (the default) plans for a point. */
    radius?: number;
}

/** Completeness refers to the surface's resolved (possibly snapped) destination. */
export interface NavPathResult {
    path: Vec3[] | null;
    status: 'complete' | 'partial' | 'unavailable' | 'unknown';
    reason: 'none' | 'no-surface' | 'building' | 'start-unavailable' | 'target-unavailable'
        | 'disconnected' | 'insufficient-clearance' | 'radius-mismatch' | 'diagnostics-unavailable';
}

/**
 * A visitor rather than a returned array because the caller is a per-frame overlay over thousands of faces: the
 * corner array a `face` call gets belongs to the surface and is valid only until the call returns.
 */
export interface NavSurfaceSink {
    /** A closed convex polygon in world space. */
    face(corners: readonly Vec3[]): void;
    /** An edge the walkable world stops at: a wall, a ledge, a drop. */
    border(a: Vec3, b: Vec3): void;
    /** See `NavLink`. */
    link(a: Vec3, b: Vec3): void;
}

export interface NavSurface {
    /**
     * The direction anything drawn on the surface is lifted along so it does not z-fight the floor: +Z for a flat
     * grid laid out in x/y, +Y for a spatial mesh.
     */
    readonly up: Vec3;

    /** Null when there is no way. On a flat surface the waypoints' third axis is the plane the scene is drawn on. */
    findWorldPath(from: NavPoint, to: NavPoint, opts?: NavQueryOptions): Vec3[] | null;

    /** Optional for custom surfaces; built-ins distinguish partial routes from arrival. */
    queryWorldPath?(from: NavPoint, to: NavPoint, opts?: NavQueryOptions): NavPathResult;

    /**
     * Whether a body may occupy a world point, including sideways avoidance.
     * Grids test disk radii against tile faces and bounds; meshes reject bodies
     * larger than their bake. Custom surfaces may retain point-only checks.
     */
    isNavigable(p: NavPoint, opts?: NavQueryOptions): boolean;

    describe(sink: NavSurfaceSink): void;
}
