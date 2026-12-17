// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    navGeometry.ts
 * @brief   The world's static collision surface, as triangles a navmesh can be
 *          baked from.
 *
 * Colliders are read through the projection the editor gizmo and the physics overlay use, so the bake never uses
 * a shape nobody can see. Static bodies only: a moving obstacle is a job for avoidance.
 */

import type { Entity, Quat, Vec3 } from '../../types';
import type { World } from '../../ecs/world';
import { Transform } from '../../ecs/component';
import {
    RigidBody3D, MeshCollider3D, ConvexCollider3D, BoxCollider3D, SphereCollider3D, CapsuleCollider3D,
    type RigidBody3DData, type MeshCollider3DData, type ConvexCollider3DData,
} from '../../physics3d/Physics3DComponents';
import {
    readCollider3DShapes, collider3DTriangles, rotateVec3ByQuat,
    type Collider3DInstance,
} from '../../physics3d/ColliderShape3D';
import { getMeshCollision } from '../../asset/meshCollision';
import { isImplicitStatic } from '../../physics3d/implicitStatic';

/** World-space triangle soup: `verts` is `vertexCount * 3` floats. */
export interface NavGeometry {
    verts: Float32Array;
    indices: Uint32Array;
    /** Zero tells "no static geometry here" apart from an empty bake. */
    bodyCount: number;
}

export interface CollectNavGeometryOptions {
    /** Only geometry touching this box is collected. */
    min: Vec3;
    max: Vec3;
    /** 0 (the default) takes every layer. */
    layers?: number;
}

/**
 * A mesh collider has no shape until its asset loads, and an earlier bake would leave a hole. Read from the
 * components, not the shape projection, where an unloaded mesh is simply absent.
 */
export function navGeometryReady(world: World, layers = 0): boolean {
    for (const entity of bakeableEntities(world, layers)) {
        const handle = namedMesh(world, entity);
        if (handle !== 0 && getMeshCollision(handle) === null) return false;
    }
    return true;
}

/** Loaded or not; 0 for none. */
function namedMesh(world: World, entity: Entity): number {
    for (const def of [MeshCollider3D, ConvexCollider3D] as const) {
        if (!world.has(entity, def)) continue;
        const data = world.get(entity, def) as MeshCollider3DData | ConvexCollider3DData;
        if (data.enabled !== false && data.mesh !== 0) return data.mesh;
    }
    return 0;
}

export function collectNavGeometry(world: World, opts: CollectNavGeometryOptions): NavGeometry {
    const layers = opts.layers ?? 0;
    const verts: number[] = [];
    const indices: number[] = [];
    let bodyCount = 0;

    for (const entity of bakeableEntities(world, layers)) {
        const local = localTriangles(world, entity);
        if (!local) continue;

        // The composed world pose the 3D solver builds bodies from; the local pose misplaces colliders under a parent.
        const tf = world.get(entity, Transform);
        const at = (tf.worldPosition ?? tf.position) as Vec3;
        const rot = (tf.worldRotation ?? tf.rotation) as Quat;
        const sc = local.scaled ? ((tf.worldScale ?? tf.scale) as Vec3 | undefined) : undefined;

        const base = verts.length / 3;
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let i = 0; i + 2 < local.positions.length; i += 3) {
            const p = rotateVec3ByQuat(rot, {
                x: local.positions[i]! * (sc?.x ?? 1), y: local.positions[i + 1]! * (sc?.y ?? 1), z: local.positions[i + 2]! * (sc?.z ?? 1),
            });
            const x = at.x + p.x;
            const y = at.y + p.y;
            const z = at.z + p.z;
            verts.push(x, y, z);
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }

        // Whole bodies are culled, not triangles: the rasteriser clips what crosses the box edge.
        if (maxX < opts.min.x || minX > opts.max.x || maxY < opts.min.y || minY > opts.max.y
            || maxZ < opts.min.z || minZ > opts.max.z) {
            verts.length = base * 3;
            continue;
        }

        for (let i = 0; i < local.indices.length; i++) indices.push(base + local.indices[i]!);
        bodyCount++;
    }

    return { verts: Float32Array.from(verts), indices: Uint32Array.from(indices), bodyCount };
}

function isBakeable(world: World, entity: Entity, layers: number): boolean {
    const body = world.get(entity, RigidBody3D) as RigidBody3DData;
    if (body.enabled === false || body.bodyType !== STATIC) return false;
    return layers === 0 || (layers & (1 << body.layer)) !== 0;
}

/**
 * Static bodies, including colliders with no RigidBody3D: an imported level is only a MeshCollider3D on each mesh.
 */
function* bakeableEntities(world: World, layers: number): Iterable<Entity> {
    world.ensureTransformsComposed?.();
    for (const entity of world.getEntitiesWithComponents([RigidBody3D, Transform])) {
        if (isBakeable(world, entity, layers)) yield entity;
    }
    const seen = new Set<Entity>();
    for (const def of IMPLICIT_GROUND) {
        for (const entity of world.getEntitiesWithComponents([def, Transform])) {
            if (seen.has(entity) || !isImplicitStatic(world, entity)) continue;
            seen.add(entity);
            const layer = (world.get(entity, def) as { layer?: number }).layer ?? 0;
            if (layers === 0 || (layers & (1 << layer)) !== 0) yield entity;
        }
    }
}

/** Characters walk the mesh rather than form it, and sensors are not bumped into. */
function activeCollider(world: World, entity: Entity): Collider3DInstance | null {
    for (const instance of readCollider3DShapes(world, entity)) {
        if (!instance.active || instance.isSensor) continue;
        if (instance.component === 'CharacterController3D') continue;
        return instance;
    }
    return null;
}

function localTriangles(
    world: World, entity: Entity,
): { positions: Float32Array; indices: ArrayLike<number>; scaled?: boolean } | null {
    const active = activeCollider(world, entity);
    if (!active) return null;
    if (active.component === 'MeshCollider3D' || active.component === 'ConvexCollider3D') {
        const data = getMeshCollision(namedMesh(world, entity));
        // A convex hull differs from the mesh only by dents the voxeliser rounds away.
        return data ? { positions: data.positions, indices: data.indices, scaled: true } : null;
    }
    return collider3DTriangles(active.shape);
}

const STATIC = 0;
const IMPLICIT_GROUND = [MeshCollider3D, ConvexCollider3D, BoxCollider3D, SphereCollider3D, CapsuleCollider3D] as const;
