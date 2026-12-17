// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ColliderShape3D.ts
 * @brief   3D collider components as shape descriptors, wireframes and triangles, for every visualizer.
 *
 * It marks which shape the solver actually builds: one per entity, in {@link readCollider3DShapes} order.
 * Collider fields are already world units, so nothing here scales by pixels-per-unit.
 */
import type { Entity, Vec3, Quat } from '../types';
import { isImplicitStatic } from './implicitStatic';
import { q } from '../math/quat';
import type { World } from '../ecs/world';
import {
    RigidBody3D, BoxCollider3D, SphereCollider3D, CapsuleCollider3D,
    MeshCollider3D, ConvexCollider3D, CharacterController3D,
} from './Physics3DComponents';
import type {
    RigidBody3DData, BoxCollider3DData, SphereCollider3DData, CapsuleCollider3DData,
    MeshCollider3DData, ConvexCollider3DData, CharacterController3DData,
} from './Physics3DComponents';
import { Transform } from '../ecs/component';
import { CompoundCollider3D, encodeCompoundParts } from './CompoundCollider3D';
import { getMeshCollision } from '../asset/meshCollision';

export const COLLIDER3D_RING_SEGMENTS = 24;

/** Entity-local, world units. */
export type Collider3DShape = { rotation?: Quat } & (
    | { kind: 'box'; halfExtents: Vec3; center: Vec3 }
    | { kind: 'sphere'; radius: number; center?: Vec3 }
    | { kind: 'capsule'; radius: number; halfHeight: number; center?: Vec3 });

/** The Inspector target behind a gizmo. */
export type Collider3DComponent =
    | 'CompoundCollider3D' | 'BoxCollider3D' | 'SphereCollider3D' | 'CapsuleCollider3D'
    | 'MeshCollider3D' | 'ConvexCollider3D' | 'CharacterController3D';

export interface Collider3DInstance {
    component: Collider3DComponent;
    shape: Collider3DShape;
    isSensor: boolean;
    /**
     * Whether the running world builds this shape: false when disabled, shadowed by a higher-priority shape,
     * or on an entity with neither an enabled RigidBody3D nor an implicit static body.
     */
    active: boolean;
}

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

export function rotateVec3ByQuat(rot: Quat, v: Vec3): Vec3 {
    return q.rotate(rot, v);
}

/** Null when the mesh's collision data is not loaded. */
function meshBounds(handle: number, scale: Vec3 = { x: 1, y: 1, z: 1 }): { center: Vec3; halfExtents: Vec3 } | null {
    const data = handle !== 0 ? getMeshCollision(handle) : null;
    if (!data || data.positions.length < 3) return null;
    const p = data.positions;
    let minX = p[0]!, minY = p[1]!, minZ = p[2]!;
    let maxX = minX, maxY = minY, maxZ = minZ;
    for (let i = 3; i + 2 < p.length; i += 3) {
        const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
        if (x < minX) minX = x; else if (x > maxX) maxX = x;
        if (y < minY) minY = y; else if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; else if (z > maxZ) maxZ = z;
    }
    return {
        center: { x: (minX + maxX) / 2 * scale.x, y: (minY + maxY) / 2 * scale.y, z: (minZ + maxZ) / 2 * scale.z },
        halfExtents: { x: (maxX - minX) / 2 * Math.abs(scale.x), y: (maxY - minY) / 2 * Math.abs(scale.y), z: (maxZ - minZ) / 2 * Math.abs(scale.z) },
    };
}

/**
 * The order must mirror `createBody` in Physics3DSystem (compound, box, sphere, mesh, hull, capsule),
 * or the gizmo draws a shape the world does not collide with.
 */
export function readCollider3DShapes(world: World, entity: number): Collider3DInstance[] {
    const out: Collider3DInstance[] = [];
    const on = (c: { enabled?: boolean }): boolean => c.enabled !== false;
    const body = world.has(entity, RigidBody3D)
        ? world.get(entity, RigidBody3D) as RigidBody3DData : null;
    const bodyLive = body !== null ? on(body) : isImplicitStatic(world, entity as Entity);
    let taken = false;
    if (world.has(entity, CompoundCollider3D)) {
        const c = world.get(entity, CompoundCollider3D), scale = world.has(entity, Transform)
            ? world.get(entity, Transform).worldScale : { x: 1, y: 1, z: 1 };
        const packet = encodeCompoundParts(c.parts, scale, 1);
        taken = on(c) && c.parts.length > 0;
        for (let i = 0; i < c.parts.length; i++) {
            const p = packet.subarray(i * 11, (i + 1) * 11);
            const common = { center: { x: p[4]!, y: p[5]!, z: p[6]! }, rotation: { x: p[7]!, y: p[8]!, z: p[9]!, w: p[10]! } };
            const shape: Collider3DShape = p[0] === 0 ? { ...common, kind: 'box', halfExtents: { x: p[1]!, y: p[2]!, z: p[3]! } }
                : p[0] === 1 ? { ...common, kind: 'sphere', radius: p[1]! } : { ...common, kind: 'capsule', radius: p[1]!, halfHeight: p[2]! };
            out.push({ component: 'CompoundCollider3D', shape, isSensor: c.isSensor, active: taken && bodyLive });
        }
    }

    const box = world.has(entity, BoxCollider3D)
        ? world.get(entity, BoxCollider3D) as BoxCollider3DData : null;
    if (box) {
        const chosen = !taken && on(box);
        if (chosen) taken = true;
        out.push({
            component: 'BoxCollider3D',
            shape: { kind: 'box', halfExtents: box.halfExtents, center: box.center ?? ZERO },
            isSensor: box.isSensor === true,
            active: chosen && bodyLive,
        });
    }

    const sphere = world.has(entity, SphereCollider3D)
        ? world.get(entity, SphereCollider3D) as SphereCollider3DData : null;
    if (sphere) {
        const chosen = !taken && on(sphere);
        if (chosen) taken = true;
        out.push({
            component: 'SphereCollider3D',
            shape: { kind: 'sphere', radius: sphere.radius, ...(sphere.center ? { center: sphere.center } : {}) },
            isSensor: sphere.isSensor === true,
            active: chosen && bodyLive,
        });
    }

    const mesh = world.has(entity, MeshCollider3D)
        ? world.get(entity, MeshCollider3D) as MeshCollider3DData : null;
    if (mesh) {
        // Naming a mesh claims the body slot even before the mesh loads.
        const chosen = !taken && on(mesh) && mesh.mesh !== 0;
        if (chosen) taken = true;
        const bounds = meshBounds(mesh.mesh, world.has(entity, Transform) ? world.get(entity, Transform).worldScale : undefined);
        if (bounds) {
            out.push({
                component: 'MeshCollider3D',
                shape: { kind: 'box', halfExtents: bounds.halfExtents, center: bounds.center },
                isSensor: false,
                active: chosen && bodyLive,
            });
        }
    }

    const hull = world.has(entity, ConvexCollider3D)
        ? world.get(entity, ConvexCollider3D) as ConvexCollider3DData : null;
    if (hull) {
        const chosen = !taken && on(hull) && hull.mesh !== 0;
        if (chosen) taken = true;
        const bounds = meshBounds(hull.mesh, world.has(entity, Transform) ? world.get(entity, Transform).worldScale : undefined);
        if (bounds) {
            out.push({
                component: 'ConvexCollider3D',
                shape: { kind: 'box', halfExtents: bounds.halfExtents, center: bounds.center },
                isSensor: hull.isSensor === true,
                active: chosen && bodyLive,
            });
        }
    }

    const capsule = world.has(entity, CapsuleCollider3D)
        ? world.get(entity, CapsuleCollider3D) as CapsuleCollider3DData : null;
    if (capsule) {
        const chosen = !taken && on(capsule);
        if (chosen) taken = true;
        out.push({
            component: 'CapsuleCollider3D',
            shape: { kind: 'capsule', radius: capsule.radius, halfHeight: capsule.halfHeight, ...(capsule.center ? { center: capsule.center } : {}) },
            isSensor: capsule.isSensor === true,
            active: chosen && bodyLive,
        });
    }

    // A character is swept on its own path and does not compete for the body slot.
    const character = world.has(entity, CharacterController3D)
        ? world.get(entity, CharacterController3D) as CharacterController3DData : null;
    if (character) {
        out.push({
            component: 'CharacterController3D',
            shape: { kind: 'capsule', radius: character.radius, halfHeight: character.halfHeight },
            isSensor: false,
            active: on(character),
        });
    }

    return out;
}

function ring(radius: number, axis: 'xy' | 'xz' | 'yz', offset: Vec3, segments: number): Vec3[] {
    const pts: Vec3[] = [];
    for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const c = Math.cos(a) * radius;
        const s = Math.sin(a) * radius;
        pts.push(axis === 'xy' ? { x: offset.x + c, y: offset.y + s, z: offset.z }
            : axis === 'xz' ? { x: offset.x + c, y: offset.y, z: offset.z + s }
                : { x: offset.x, y: offset.y + c, z: offset.z + s });
    }
    return pts;
}

/** Half circle from 0 to π in the named plane. */
function arc(radius: number, axis: 'xy' | 'zy', offset: Vec3, sign: 1 | -1, segments: number): Vec3[] {
    const pts: Vec3[] = [];
    for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * Math.PI;
        const c = Math.cos(a) * radius;
        const s = Math.sin(a) * radius * sign;
        pts.push(axis === 'xy'
            ? { x: offset.x + c, y: offset.y + s, z: offset.z }
            : { x: offset.x, y: offset.y + s, z: offset.z + c });
    }
    return pts;
}

/** Entity-local polylines in world units, not yet placed by the entity's transform. */
export function collider3DWireframe(shape: Collider3DShape, segments = COLLIDER3D_RING_SEGMENTS): Vec3[][] {
    if (shape.rotation) {
        const lines = collider3DWireframe({ ...shape, rotation: undefined, center: ZERO }, segments);
        return placeCollider3DWireframe(lines, shape.center ?? ZERO, shape.rotation);
    }
    const lines = centredWireframe(shape, segments);
    const c = shape.kind === 'box' ? undefined : shape.center;
    return c ? lines.map((line) => line.map((p) => ({ x: p.x + c.x, y: p.y + c.y, z: p.z + c.z }))) : lines;
}

function centredWireframe(shape: Collider3DShape, segments: number): Vec3[][] {
    if (shape.kind === 'box') {
        const { center: c, halfExtents: h } = shape;
        const corner = (sx: number, sy: number, sz: number): Vec3 =>
            ({ x: c.x + sx * h.x, y: c.y + sy * h.y, z: c.z + sz * h.z });
        const face = (sy: number): Vec3[] => [
            corner(-1, sy, -1), corner(1, sy, -1), corner(1, sy, 1), corner(-1, sy, 1), corner(-1, sy, -1),
        ];
        const posts: Vec3[][] = [];
        for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
            posts.push([corner(sx, -1, sz), corner(sx, 1, sz)]);
        }
        return [face(-1), face(1), ...posts];
    }

    if (shape.kind === 'sphere') {
        const r = shape.radius;
        return [
            ring(r, 'xy', ZERO, segments),
            ring(r, 'xz', ZERO, segments),
            ring(r, 'yz', ZERO, segments),
        ];
    }

    // Y-up, matching the solver's capsule axis.
    const { radius: r, halfHeight: hh } = shape;
    const top: Vec3 = { x: 0, y: hh, z: 0 };
    const bottom: Vec3 = { x: 0, y: -hh, z: 0 };
    const half = Math.max(2, Math.round(segments / 2));
    const posts: Vec3[][] = [];
    for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        posts.push([
            { x: sx * r, y: -hh, z: sz * r },
            { x: sx * r, y: hh, z: sz * r },
        ]);
    }
    return [
        ring(r, 'xz', top, segments),
        ring(r, 'xz', bottom, segments),
        arc(r, 'xy', top, 1, half),
        arc(r, 'zy', top, 1, half),
        arc(r, 'xy', bottom, -1, half),
        arc(r, 'zy', bottom, -1, half),
        ...posts,
    ];
}

/** Scale is left out on purpose: the solver builds primitives at their authored size regardless of entity scale. */
export function placeCollider3DWireframe(lines: Vec3[][], position: Vec3, rotation: Quat): Vec3[][] {
    return lines.map((line) => line.map((p) => {
        const r = rotateVec3ByQuat(rotation, p);
        return { x: position.x + r.x, y: position.y + r.y, z: position.z + r.z };
    }));
}

/** Coarser than the wireframe: it feeds a voxeliser that snaps to its own grid anyway. */
const SOLID_SEGMENTS = 8;

/** Closed, entity-local triangle soup wound outward; a navigation bake reads up-facing triangles as ground. */
export function collider3DTriangles(
    shape: Collider3DShape,
): { positions: Float32Array; indices: Uint32Array } {
    if (shape.rotation) {
        const data = collider3DTriangles({ ...shape, rotation: undefined, center: ZERO });
        const c = shape.center ?? ZERO;
        for (let i = 0; i < data.positions.length; i += 3) {
            const p = q.rotate(shape.rotation, { x: data.positions[i]!, y: data.positions[i + 1]!, z: data.positions[i + 2]! });
            data.positions.set([p.x + c.x, p.y + c.y, p.z + c.z], i);
        }
        return data;
    }
    if (shape.kind === 'box') {
        const { center: c, halfExtents: h } = shape;
        const positions = new Float32Array(8 * 3);
        let n = 0;
        for (const sy of [-1, 1] as const) {
            for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
                positions[n++] = c.x + sx * h.x;
                positions[n++] = c.y + sy * h.y;
                positions[n++] = c.z + sz * h.z;
            }
        }
        return { positions, indices: Uint32Array.from(BOX_INDICES) };
    }

    // A capsule is a sphere split at the equator; the duplicated equator ring forms the straight wall.
    const radius = shape.radius;
    const halfHeight = shape.kind === 'capsule' ? shape.halfHeight : 0;
    const off = shape.center ?? ZERO;
    const rings = SOLID_SEGMENTS;
    const segs = SOLID_SEGMENTS;
    const rows = rings + 2;
    const positions = new Float32Array(rows * (segs + 1) * 3);
    let n = 0;
    for (let r = 0; r < rows; r++) {
        const upper = r <= rings / 2;
        const phi = ((upper ? r : r - 1) / rings) * Math.PI;
        const y = Math.cos(phi) * radius + (upper ? halfHeight : -halfHeight);
        const ringRadius = Math.sin(phi) * radius;
        for (let s = 0; s <= segs; s++) {
            const theta = (s / segs) * Math.PI * 2;
            positions[n++] = Math.cos(theta) * ringRadius + off.x;
            positions[n++] = y + off.y;
            positions[n++] = Math.sin(theta) * ringRadius + off.z;
        }
    }
    const indices: number[] = [];
    for (let r = 0; r + 1 < rows; r++) {
        for (let s = 0; s < segs; s++) {
            const a = r * (segs + 1) + s;
            const b = a + segs + 1;
            indices.push(a, a + 1, b, a + 1, b + 1, b);
        }
    }
    return { positions, indices: Uint32Array.from(indices) };
}

/** Counter-clockwise seen from outside. */
const BOX_INDICES: readonly number[] = [
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2,
    2, 6, 7, 2, 7, 3,
    3, 7, 4, 3, 4, 0,
];
