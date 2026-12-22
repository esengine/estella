// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    BodySync3D.ts
 * @brief   Keeps the solver's bodies in line with the world, at the cost of what changed since the last look.
 *
 * The step runs it, and so may a query that has to see what was spawned a moment ago
 * ({@link Physics3DQueries.syncBodies}), so both mean the same thing by "a body".
 */
import type { App } from '../app/app';
import { Children, Disabled, Parent, Transform, type AnyComponentDef } from '../ecs/component';
import type { TransformData } from '../ecs/component.generated';
import { ComponentMutationReader } from '../ecs/ComponentMutationReader';
import type { CompositionReader } from '../ecs/CompositionReaders';
import { computeQueryCacheKey, queryDepIds, type World } from '../ecs/world';
import type { Entity, Vec3 } from '../types';
import {
    RigidBody3D, BoxCollider3D, SphereCollider3D, CapsuleCollider3D, CharacterController3D,
    MeshCollider3D, ConvexCollider3D,
    type RigidBody3DData, type BoxCollider3DData, type SphereCollider3DData,
    type CapsuleCollider3DData, type MeshCollider3DData, type ConvexCollider3DData,
} from './Physics3DComponents';
import { getMeshCollision } from '../asset/meshCollision';
import { isImplicitStatic } from './implicitStatic';
import { CompoundCollider3D, encodeCompoundParts } from './CompoundCollider3D';
import { syncJoints3D, type Joint3DMap } from './Physics3DJoints';
import type { Physics3DWasmModule } from './Physics3DModule';

export type BodyMap = Map<Entity, number>;

export const MOTION = { Static: 0, Kinematic: 1, Dynamic: 2 } as const;

function motionOf(body: RigidBody3DData): number {
    // BodyType is the 2D enum, reused: static/kinematic/dynamic mean the same here.
    return body.bodyType === 0 ? MOTION.Static
        : body.bodyType === 1 ? MOTION.Kinematic : MOTION.Dynamic;
}

function centreOf(center: { x: number; y: number; z: number } | undefined, ppu: number): [number, number, number] {
    return center ? [center.x / ppu, center.y / ppu, center.z / ppu] : [0, 0, 0];
}

/** @returns the module's body id, or 0 when the entity carries no 3D collider. */
function createBody(world: World, module: Physics3DWasmModule, entity: Entity,
                    body: RigidBody3DData, ppu: number): number {
    const t = world.get(entity, Transform) as TransformData | undefined;
    const p = t?.worldPosition ?? { x: 0, y: 0, z: 0 };
    const r = t?.worldRotation ?? { x: 0, y: 0, z: 0, w: 1 };
    const px = p.x / ppu, py = p.y / ppu, pz = p.z / ppu;
    const how = [motionOf(body), body.gravityScale, body.linearDamping,
                 body.angularDamping, body.fixedRotation ? 1 : 0, body.layer,
                 body.continuousCollision ? 1 : 0] as const;

    // `has` before `get`: reading a builtin the entity lacks returns a default one, `enabled` included,
    // which would build every collider as the default box.
    const has = (c: Parameters<typeof world.has>[1]) => world.has(entity, c);
    if (has(CompoundCollider3D)) {
        const collider = world.get(entity, CompoundCollider3D);
        if (collider.enabled && collider.parts.length) {
            if (!module._physics3d_addCompound) throw Error('CompoundCollider3D requires a rebuilt 3D physics module');
            const data = encodeCompoundParts(collider.parts, t?.worldScale ?? { x: 1, y: 1, z: 1 }, ppu);
            const ptr = module._malloc(data.byteLength);
            try {
                module.HEAPF32.set(data, ptr >> 2);
                return module._physics3d_addCompound(entity, ptr, collider.parts.length,
                    px, py, pz, r.x, r.y, r.z, r.w, ...how,
                    collider.friction, collider.restitution, collider.isSensor ? 1 : 0, collider.mass);
            } finally { module._free(ptr); }
        }
    }
    const box = has(BoxCollider3D)
        ? world.get(entity, BoxCollider3D) as BoxCollider3DData : undefined;
    if (box?.enabled) {
        return module._physics3d_addBox(
            entity as number, box.halfExtents.x / ppu, box.halfExtents.y / ppu,
            box.halfExtents.z / ppu, px, py, pz, r.x, r.y, r.z, r.w,
            ...how, box.friction, box.restitution, box.isSensor ? 1 : 0, ...centreOf(box.center, ppu));
    }
    const sphere = has(SphereCollider3D)
        ? world.get(entity, SphereCollider3D) as SphereCollider3DData : undefined;
    if (sphere?.enabled) {
        return module._physics3d_addSphere(
            entity as number, sphere.radius / ppu, px, py, pz, r.x, r.y, r.z, r.w,
            ...how, sphere.friction, sphere.restitution, sphere.isSensor ? 1 : 0, ...centreOf(sphere.center, ppu));
    }
    const meshCollider = has(MeshCollider3D)
        ? world.get(entity, MeshCollider3D) as MeshCollider3DData : undefined;
    if (meshCollider?.enabled && meshCollider.mesh !== 0) {
        return addMeshBody(module, entity, meshCollider, px, py, pz, r, ppu, body.layer, t?.worldScale);
    }
    const hull = has(ConvexCollider3D)
        ? world.get(entity, ConvexCollider3D) as ConvexCollider3DData : undefined;
    if (hull?.enabled && hull.mesh !== 0) {
        return addConvexBody(module, entity, hull, px, py, pz, r, ppu, how, t?.worldScale);
    }
    const capsule = has(CapsuleCollider3D)
        ? world.get(entity, CapsuleCollider3D) as CapsuleCollider3DData : undefined;
    if (capsule?.enabled) {
        return module._physics3d_addCapsule(
            entity as number, capsule.radius / ppu, capsule.halfHeight / ppu,
            px, py, pz, r.x, r.y, r.z, r.w,
            ...how, capsule.friction, capsule.restitution, capsule.isSensor ? 1 : 0, ...centreOf(capsule.center, ppu));
    }
    // No shape, no body: otherwise an invisible point falls forever.
    return 0;
}

function addMeshBody(module: Physics3DWasmModule, entity: Entity,
                     collider: MeshCollider3DData,
                     px: number, py: number, pz: number,
                     r: { x: number; y: number; z: number; w: number },
                     ppu: number, layer: number, scale?: Vec3): number {
    const geometry = getMeshCollision(collider.mesh);
    if (!geometry) return 0;
    return addTriangles(module, entity, geometry.positions, geometry.indices, px, py, pz, r, ppu, layer,
                        collider.friction, collider.restitution, scale);
}

/** One static body at (px, py, pz) in metres; triangles arrive in world units and are scaled on the module heap. */
export function addTriangles(module: Physics3DWasmModule, entity: Entity,
                      positions: Float32Array, indices: Uint32Array,
                      px: number, py: number, pz: number,
                      r: { x: number; y: number; z: number; w: number },
                      ppu: number, layer: number, friction: number, restitution: number, scale?: Vec3): number {
    const vertexPtr = module._malloc(positions.length * 4);
    const indexPtr = module._malloc(indices.length * 4);
    try {
        const heapF32 = module.HEAPF32;
        for (let i = 0; i < positions.length; i++) heapF32[(vertexPtr >> 2) + i] = positions[i]! * (scale ? (i % 3 === 0 ? scale.x : i % 3 === 1 ? scale.y : scale.z) : 1) / ppu;
        module.HEAPU32.set(indices, indexPtr >> 2);
        if (scale && scale.x * scale.y * scale.z < 0) {
            for (let i = 0; i < indices.length; i += 3) {
                module.HEAPU32[(indexPtr >> 2) + i + 1] = indices[i + 2]!;
                module.HEAPU32[(indexPtr >> 2) + i + 2] = indices[i + 1]!;
            }
        }
        return module._physics3d_addMeshBody(
            entity as number, vertexPtr, positions.length / 3, indexPtr, indices.length,
            px, py, pz, r.x, r.y, r.z, r.w, layer, friction, restitution);
    } finally {
        module._free(vertexPtr);
        module._free(indexPtr);
    }
}

/** Only positions cross: the backend builds the hull itself. */
function addConvexBody(module: Physics3DWasmModule, entity: Entity,
                       collider: ConvexCollider3DData, px: number, py: number, pz: number,
                       r: { x: number; y: number; z: number; w: number },
                       ppu: number,
                       how: readonly [number, number, number, number, number, number, number], scale?: Vec3,
): number {
    const geometry = getMeshCollision(collider.mesh);
    if (!geometry) return 0;
    const { positions } = geometry;
    const vertexPtr = module._malloc(positions.length * 4);
    try {
        const heapF32 = module.HEAPF32;
        for (let i = 0; i < positions.length; i++) heapF32[(vertexPtr >> 2) + i] = positions[i]! * (scale ? (i % 3 === 0 ? scale.x : i % 3 === 1 ? scale.y : scale.z) : 1) / ppu;
        return module._physics3d_addConvexBody(
            entity as number, vertexPtr, positions.length / 3,
            px, py, pz, r.x, r.y, r.z, r.w, ...how,
            collider.friction, collider.restitution, collider.isSensor ? 1 : 0);
    } finally {
        module._free(vertexPtr);
    }
}

const NO_FILTERS: AnyComponentDef[] = [];
const COLLIDER_OWNERS = [RigidBody3D, CharacterController3D];
/** Colliders that make a static body without a RigidBody3D. */
const IMPLICIT_STATIC_QUERIES = [
    MeshCollider3D, BoxCollider3D, SphereCollider3D, CapsuleCollider3D, ConvexCollider3D, CompoundCollider3D,
].map(collider => {
    const required = [collider];
    return {
        collider, required,
        key: computeQueryCacheKey(required, NO_FILTERS, COLLIDER_OWNERS),
        deps: queryDepIds(required, NO_FILTERS, COLLIDER_OWNERS),
    };
});
const IMPLICIT_STATIC: RigidBody3DData = {
    bodyType: 0, layer: 0, gravityScale: 0, linearDamping: 0, angularDamping: 0,
    fixedRotation: false, continuousCollision: false, enabled: true, mass: 0,
};

export class BodySync3D {
    private readonly mutations_: ComponentMutationReader;
    private moved_: CompositionReader | null = null;
    /** Where each static and kinematic body was last put, in metres. */
    private readonly poses_ = new Map<Entity, number[]>();
    private readonly implicit_ = new Set<Entity>();
    /** Entities seen carrying a RigidBody3D: a collider below one is no body of its own. */
    private readonly owners_ = new Set<Entity>();
    /** Dynamic bodies, with the mass last sent for each. */
    private readonly dynamic_ = new Map<Entity, number>();
    /** Wants a body and has no shape to give it yet, such as a mesh still loading. */
    private readonly shapeless_ = new Set<Entity>();

    constructor(private readonly app_: App, private readonly module_: Physics3DWasmModule,
                private readonly bodies_: BodyMap, private readonly joints_: Joint3DMap, private readonly ppu_: number) {
        this.mutations_ = new ComponentMutationReader(app_.world,
            [RigidBody3D, ...IMPLICIT_STATIC_QUERIES.map((c) => c.collider)], [CharacterController3D], [Parent, Disabled]);
    }

    sync(): void {
        const world = this.app_.world;
        // Creation reads composed parent transforms. O(1) when nothing moved.
        world.ensureTransformsComposed();
        const batch = this.mutations_.read();
        this.moved_ ??= world.openCompositionReader();
        const moved = this.moved_.changes();
        const all = !batch || batch.full;
        const doomed = new Set<Entity>();
        // Ids of a world that was cleared may already name other entities.
        if (batch?.reset) this.retire_(new Set(this.bodies_.keys()));

        if (all) {
            this.owners_.clear();
            this.shapeless_.clear();
            const live = new Set<Entity>();
            for (const [entity, body, implicit] of this.everyBody_()) {
                if (!implicit) this.owners_.add(entity);
                if (!body.enabled || live.has(entity)) continue;
                live.add(entity);
                this.reconcile_(entity, body, implicit);
            }
            for (const entity of this.bodies_.keys()) if (!live.has(entity) || !world.valid(entity)) doomed.add(entity);
        } else {
            const asked = new Set([...batch.entities, ...this.shapeless_, ...this.dynamic_.keys()]);
            for (const entity of batch.entities) this.askBelow_(entity, asked);
            for (const entity of asked) {
                const body = this.bodyOf_(entity);
                if (body?.enabled) this.reconcile_(entity, body, !world.has(entity, RigidBody3D));
                else {
                    this.shapeless_.delete(entity);
                    if (this.bodies_.has(entity)) doomed.add(entity);
                }
            }
        }
        this.retire_(doomed);

        const followed = all || !moved || moved.overflowed ? this.poses_.keys() : moved.changed;
        for (const entity of followed) if (this.poses_.has(entity)) this.follow_(entity);
        this.moved_.take();
        if (batch) this.mutations_.commit(batch);
    }

    /** While nothing steps nothing reads either; the next sync looks at everything once. */
    pause(): void {
        this.mutations_.pause();
        this.moved_?.dispose();
        this.moved_ = null;
    }

    dispose(): void {
        this.pause();
        this.mutations_.dispose();
    }

    private *everyBody_(): Generator<[Entity, RigidBody3DData, boolean]> {
        const world = this.app_.world;
        for (const entity of world.queryEntities([RigidBody3D])) yield [entity, world.get(entity, RigidBody3D) as RigidBody3DData, false];
        // The cached query excludes own bodies and controllers; ancestor ownership changes independently, so it is checked per entity.
        for (const { collider, required, key, deps } of IMPLICIT_STATIC_QUERIES) {
            for (const entity of world.queryEntities(required, NO_FILTERS, COLLIDER_OWNERS, key, undefined, deps)) {
                if (isImplicitStatic(world, entity)) yield [entity, this.implicitBody_(entity, collider), true];
            }
        }
    }

    /** What {@link everyBody_} says of one entity. */
    private bodyOf_(entity: Entity): RigidBody3DData | null {
        const world = this.app_.world;
        if (!world.isEntityActive(entity)) return null;
        if (world.has(entity, RigidBody3D)) return world.get(entity, RigidBody3D) as RigidBody3DData;
        const shape = IMPLICIT_STATIC_QUERIES.find((c) => world.has(entity, c.collider));
        return shape && isImplicitStatic(world, entity) ? this.implicitBody_(entity, shape.collider) : null;
    }

    /** A collider with no RigidBody3D is a static body (an imported level's MeshCollider3Ds); its own `layer` is used. */
    private implicitBody_(entity: Entity, collider: AnyComponentDef): RigidBody3DData {
        return { ...IMPLICIT_STATIC, layer: (this.app_.world.get(entity, collider) as { layer?: number }).layer ?? 0 };
    }

    /** Colliders under an entity change hands when its RigidBody3D comes or goes. */
    private askBelow_(entity: Entity, asked: Set<Entity>): void {
        const world = this.app_.world;
        const owns = world.valid(entity) && world.has(entity, RigidBody3D);
        if (owns === this.owners_.has(entity)) return;
        if (owns) this.owners_.add(entity); else this.owners_.delete(entity);
        const pending = world.valid(entity) ? [entity] : [];
        while (pending.length) {
            const at = pending.pop()!;
            if (!world.valid(at) || !world.has(at, Children)) continue;
            for (const child of world.get(at, Children).entities) { asked.add(child); pending.push(child); }
        }
    }

    private reconcile_(entity: Entity, body: RigidBody3DData, implicit: boolean): void {
        const module = this.module_, world = this.app_.world;
        let id = this.bodies_.get(entity);
        // RigidBody3D added or removed under a kept collider: rebuild as the new kind.
        if (id !== undefined && implicit !== this.implicit_.has(entity)) {
            module._physics3d_removeBody(id);
            this.forget_(entity);
            id = undefined;
        }
        if (id === undefined) {
            id = createBody(world, module, entity, body, this.ppu_) || undefined;
            if (id === undefined) { this.shapeless_.add(entity); return; }
            this.bodies_.set(entity, id);
            this.shapeless_.delete(entity);
            if (implicit) this.implicit_.add(entity);
            this.dynamic_.delete(entity);
            if (body.bodyType !== MOTION.Dynamic && world.has(entity, Transform)) this.poses_.set(entity, this.poseOf_(entity));
        }
        if (body.bodyType !== MOTION.Dynamic) {
            this.dynamic_.delete(entity);
            if (!this.poses_.has(entity) && world.has(entity, Transform)) this.poses_.set(entity, []);
            return;
        }
        this.poses_.delete(entity);
        // 0 keeps the shape's mass. Read each time (unlike gravityScale) because games change mass at runtime.
        const mass = body.mass ?? 0;
        if (mass > 0 && this.dynamic_.get(entity) !== mass) module._physics3d_setMass?.(id, mass);
        this.dynamic_.set(entity, mass);
    }

    private poseOf_(entity: Entity): number[] {
        const t = this.app_.world.get(entity, Transform), p = t.worldPosition, r = t.worldRotation, ppu = this.ppu_;
        return [p.x / ppu, p.y / ppu, p.z / ppu, r.x, r.y, r.z, r.w];
    }

    private follow_(entity: Entity): void {
        const id = this.bodies_.get(entity), world = this.app_.world;
        if (id === undefined || !world.valid(entity) || !world.has(entity, Transform)) return;
        const pose = this.poseOf_(entity), previous = this.poses_.get(entity)!;
        if (pose.every((v, i) => v === previous[i])) return;
        this.module_._physics3d_setTransform(id, ...pose as [number, number, number, number, number, number, number]);
        this.poses_.set(entity, pose);
    }

    private forget_(entity: Entity): void {
        this.bodies_.delete(entity);
        this.poses_.delete(entity);
        this.implicit_.delete(entity);
        this.dynamic_.delete(entity);
    }

    private retire_(doomed: ReadonlySet<Entity>): void {
        // Joints go before their bodies; see syncJoints3D.
        syncJoints3D(this.app_, this.module_, this.bodies_, this.joints_, this.ppu_, doomed);
        for (const entity of doomed) {
            this.module_._physics3d_removeBody(this.bodies_.get(entity)!);
            this.forget_(entity);
        }
    }
}

const syncs = new WeakMap<BodyMap, BodySync3D>();

/** The one that keeps this body map, made on the first call. */
export function bodySyncOf(app: App, module: Physics3DWasmModule, bodies: BodyMap, joints: Joint3DMap, ppu: number): BodySync3D {
    let sync = syncs.get(bodies);
    if (!sync) { sync = new BodySync3D(app, module, bodies, joints, ppu); syncs.set(bodies, sync); }
    return sync;
}
