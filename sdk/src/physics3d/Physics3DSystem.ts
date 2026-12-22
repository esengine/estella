// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Physics3DSystem.ts
 * @brief   Fixed-step sync between the 3D world and the ECS: bodies, characters, joints, readback.
 *
 * Positions cross to the solver in metres (world units / pixelsPerUnit): a solver tuned for metres
 * misbehaves when a character is 180 units tall.
 */
import { gravityAt } from './gravityField';
import type { App } from '../app/app';
import { Parent, Transform } from '../ecs/component';
import type { ParentData, TransformData } from '../ecs/component.generated';
import { q } from '../math/quat';
import { v3 } from '../math/vec3';
import type { Quat, Vec3 } from '../types';
import { RigidBody3D, CharacterController3D, type RigidBody3DData, type CharacterController3DData } from './Physics3DComponents';
import { addTriangles, bodySyncOf, MOTION, type BodyMap } from './BodySync3D';
import { breakJoints3D, type Joint3DMap } from './Physics3DJoints';
import type { Entity } from '../types';
import type { Physics3DWasmModule, Physics3DEventsData } from './Physics3DModule';
import { PHYSICS3D_TRANSFORM_STRIDE, drainPhysics3DEvents } from './Physics3DModule';
import type { CollisionGeometry, CollisionPiece } from '../runtime/collisionGeometry';

export interface Physics3DConfig {
    /** Layers i and j collide when bit j of `layerMasks[i]` and bit i of `layerMasks[j]` are both set. Absent: all collide. */
    layerMasks?: number[];
    gravity: { x: number; y: number; z: number };
    fixedTimestep: number;
    collisionSteps: number;
    pixelsPerUnit: number;
    maxBodies: number;
    /** Solver passes; 0 keeps the backend's own (Jolt 10 / PhysX 1). */
    velocityIterations: number;
    /** 0 keeps the backend's own (Jolt 2 / PhysX 6). */
    positionIterations: number;
    enableSleep: boolean;
    /** Slower impacts than this (m/s) do not bounce; 0 keeps the backend's own (Jolt 1 / PhysX 2). */
    bounceThreshold: number;
}

export const DEFAULT_PHYSICS3D_CONFIG: Physics3DConfig = {
    gravity: { x: 0, y: -9.81, z: 0 },
    fixedTimestep: 1 / 60,
    collisionSteps: 1,
    pixelsPerUnit: 100,
    maxBodies: 1024,
    velocityIterations: 0,
    positionIterations: 0,
    enableSleep: true,
    bounceThreshold: 0,
};

/** Collision-geometry pieces by key, with the body each was built as. */
export type PieceMap = Map<string, { piece: CollisionPiece; id: number }>;

/** CharacterVirtual's ground state. */
const ON_GROUND = 0;

/** Characters in a local gravity field (a planet's), so one that leaves it gets the world's gravity back. */
const framedCharacters = new WeakMap<App, Set<Entity>>();
function framedOf(app: App): Set<Entity> {
    let set = framedCharacters.get(app);
    if (!set) framedCharacters.set(app, set = new Set());
    return set;
}

/**
 * Runs before the solver steps, so bodies react to where a character went and a character
 * is not pushed by the body it just displaced.
 */
function moveCharacters(app: App, module: Physics3DWasmModule, characters: BodyMap,
                        config: Physics3DConfig, geometry: CollisionGeometry | null = null): void {
    const ppu = config.pixelsPerUnit;
    const live = new Set<Entity>();
    for (const entity of app.world.queryEntities([CharacterController3D])) {
        const character = app.world.get(entity, CharacterController3D) as CharacterController3DData;
        if (!character.enabled) continue;
        live.add(entity);

        let id = characters.get(entity);
        if (id === undefined) {
            const t = app.world.get(entity, Transform) as TransformData | undefined;
            const p = t?.worldPosition ?? { x: 0, y: 0, z: 0 };
            id = module._physics3d_addCharacter(
                entity as number, character.radius / ppu, character.halfHeight / ppu,
                p.x / ppu, p.y / ppu, p.z / ppu, character.maxSlope, character.mass,
                character.layer, character.pushForce);
            if (id === 0) continue;
            characters.set(entity, id);
        }

        // Ground still being made (CollisionGeometry.owe): wait in place, or the character falls through it.
        if (geometry?.owing) {
            const p = (app.world.get(entity, Transform) as TransformData | undefined)?.worldPosition;
            if (p && geometry.owedAt(p.x, p.y, p.z)) continue;
        }

        // On a planet the character's up and gravity follow the field; zeros restore the world's.
        if (module._physics3d_setCharacterFrame) {
            const at = (app.world.get(entity, Transform) as TransformData | undefined)?.worldPosition;
            const field = at ? gravityAt(app.world, at.x, at.y, at.z) : null;
            const framed = framedOf(app);
            if (field) {
                const [ux, uy, uz] = field.up, g = field.strength / ppu;
                module._physics3d_setCharacterFrame(id, ux, uy, uz, -ux * g, -uy * g, -uz * g);
                framed.add(entity);
            } else if (framed.delete(entity)) {
                module._physics3d_setCharacterFrame(id, 0, 0, 0, 0, 0, 0);
            }
        }

        module._physics3d_moveCharacter(
            id, character.velocity.x / ppu, character.velocity.y / ppu,
            character.velocity.z / ppu, config.fixedTimestep,
            character.stepHeight / ppu, character.snapDown / ppu);

        const bytes = module._physics3d_queryResultBytes();
        if (bytes === 0) continue;
        const base = module._physics3d_queryResult() >> 2;
        const f32 = module.HEAPF32;
        character.isOnFloor = f32[base + 3] === ON_GROUND;
        character.floorNormal.x = f32[base + 4]!;
        character.floorNormal.y = f32[base + 5]!;
        character.floorNormal.z = f32[base + 6]!;
        character.realVelocity.x = f32[base + 7]! * ppu;
        character.realVelocity.y = f32[base + 8]! * ppu;
        character.realVelocity.z = f32[base + 9]! * ppu;
        app.world.set(entity, CharacterController3D, character);

        if (!app.world.has(entity, Transform)) continue;
        const t = app.world.get(entity, Transform) as TransformData;
        const placed = localFromWorld(app, entity, {
            x: f32[base]! * ppu, y: f32[base + 1]! * ppu, z: f32[base + 2]! * ppu,
        });
        t.position.x = placed.position.x;
        t.position.y = placed.position.y;
        t.position.z = placed.position.z;
        app.world.set(entity, Transform, t);
    }
    for (const [entity, id] of characters) {
        if (live.has(entity) && app.world.valid(entity)) continue;
        module._physics3d_removeCharacter(id);
        characters.delete(entity);
    }
}

/**
 * The solver answers in world space, so a parented body's parent transform is removed
 * or composition applies it twice. Non-uniform parent scale keeps translation exact but skews rotation.
 */
function localFromWorld(app: App, entity: Entity, world: Vec3, rotation?: Quat):
{ position: Vec3; rotation?: Quat } {
    const link = app.world.has(entity, Parent)
        ? (app.world.get(entity, Parent) as ParentData) : null;
    const parent = link?.entity;
    if (parent === undefined || !app.world.valid(parent) || !app.world.has(parent, Transform)) {
        return { position: world, rotation };
    }
    const p = app.world.get(parent, Transform) as TransformData;
    const inverse = q.conjugate(p.worldRotation as Quat);
    const offset = q.rotate(inverse, v3.sub(world, p.worldPosition as Vec3));
    const s = p.worldScale as Vec3;
    return {
        position: {
            x: s.x !== 0 ? offset.x / s.x : offset.x,
            y: s.y !== 0 ? offset.y / s.y : offset.y,
            z: s.z !== 0 ? offset.z / s.z : offset.z,
        },
        rotation: rotation ? q.mul(inverse, rotation) : undefined,
    };
}

/** World units around a changed piece within which resting bodies are woken. */
const PIECE_WAKE_MARGIN = 4;

/**
 * A sleeping body is not re-checked, so one whose ground was dug out would float. A negligible force wakes
 * it in both solvers.
 */
function wakeOn(app: App, module: Physics3DWasmModule, bodies: BodyMap, piece: CollisionPiece, ppu: number): void {
    if (!module._physics3d_addForce || bodies.size === 0) return;
    const [ox, oy, oz] = piece.origin, p = piece.positions;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
        x0 = Math.min(x0, p[i]!); y0 = Math.min(y0, p[i + 1]!); z0 = Math.min(z0, p[i + 2]!);
        x1 = Math.max(x1, p[i]!); y1 = Math.max(y1, p[i + 1]!); z1 = Math.max(z1, p[i + 2]!);
    }
    const m = PIECE_WAKE_MARGIN;
    for (const [entity, id] of bodies) {
        if (!app.world.valid(entity) || !app.world.has(entity, RigidBody3D) || !app.world.has(entity, Transform)) continue;
        if ((app.world.get(entity, RigidBody3D) as RigidBody3DData).bodyType !== MOTION.Dynamic) continue;
        const at = (app.world.get(entity, Transform) as TransformData).worldPosition;
        const x = at.x - ox, y = at.y - oy, z = at.z - oz;
        if (x < x0 - m || x > x1 + m || y < y0 - m || y > y1 + m || z < z0 - m || z > z1 + m) continue;
        module._physics3d_addForce(id, 0, -1e-6, 0, at.x / ppu, at.y / ppu, at.z / ppu);
    }
}

/** One static mesh body per collision-geometry piece, rebuilt when the piece is replaced. */
function syncPieces(app: App, module: Physics3DWasmModule, geometry: CollisionGeometry | null, pieces: PieceMap, bodies: BodyMap, ppu: number): void {
    if (!geometry && pieces.size === 0) return;
    const live = new Set<string>();
    if (geometry) {
        // Pieces of inactive owners are left out.
        const inactive = app.world.inactiveEntityLookup();
        for (const [key, piece] of geometry.entries()) {
            if (inactive?.has(piece.owner)) continue;
            live.add(key);
            const had = pieces.get(key);
            if (had?.piece === piece) continue;
            if (had) {
                module._physics3d_removeBody(had.id);
                wakeOn(app, module, bodies, had.piece, ppu);
            }
            const [ox, oy, oz] = piece.origin;
            const id = addTriangles(module, piece.owner, piece.positions, piece.indices,
                ox / ppu, oy / ppu, oz / ppu, { x: 0, y: 0, z: 0, w: 1 }, ppu, piece.layer, piece.friction, piece.restitution);
            if (id !== 0) pieces.set(key, { piece, id });
            else pieces.delete(key);
        }
    }
    for (const [key, had] of pieces) {
        if (live.has(key)) continue;
        module._physics3d_removeBody(had.id);
        wakeOn(app, module, bodies, had.piece, ppu);
        pieces.delete(key);
    }
}

/** Per body map: dynamic bodies held asleep over ground still being made. */
const heldBodies = new WeakMap<BodyMap, Set<Entity>>();

/**
 * Keeps dynamic bodies asleep (velocity zeroed) while their ground is owed (CollisionGeometry.owe), so a crate on
 * streaming terrain lands on it instead of falling through before its tiles exist.
 */
function holdOverOwedGround(app: App, module: Physics3DWasmModule, geometry: CollisionGeometry | null, bodies: BodyMap): void {
    const held = heldBodies.get(bodies) ?? new Set<Entity>();
    heldBodies.set(bodies, held);
    if (!module._physics3d_setAwake || (!geometry?.owing && held.size === 0)) return;
    for (const [entity, id] of bodies) {
        if (!app.world.valid(entity) || !app.world.has(entity, RigidBody3D)) continue;
        if ((app.world.get(entity, RigidBody3D) as RigidBody3DData).bodyType !== MOTION.Dynamic) continue;
        const p = (app.world.get(entity, Transform) as TransformData | undefined)?.worldPosition;
        const owed = !!geometry && !!p && geometry.owedAt(p.x, p.y, p.z);
        if (owed) {
            module._physics3d_setLinearVelocity(id, 0, 0, 0);
            module._physics3d_setAwake(id, 0);
            held.add(entity);
        } else if (held.delete(entity)) {
            module._physics3d_setAwake(id, 1);
        }
    }
    for (const entity of held) if (!bodies.has(entity)) held.delete(entity);
}

/** Brings the world's bodies in line with the ECS, then steps and reads back. */
export function stepPhysics3D(app: App, module: Physics3DWasmModule,
                              bodies: BodyMap, config: Physics3DConfig,
                              characters: BodyMap = new Map(),
                              events?: Physics3DEventsData,
                              joints: Joint3DMap = new Map(),
                              pieces: PieceMap = new Map(),
                              geometry: CollisionGeometry | null = null): void {
    const ppu = config.pixelsPerUnit;
    // Creation and readback both read composed parent transforms. O(1) when nothing moved.
    app.world.ensureTransformsComposed();
    moveCharacters(app, module, characters, config, geometry);
    bodySyncOf(app, module, bodies, joints, ppu).sync();
    syncPieces(app, module, geometry, pieces, bodies, ppu);
    holdOverOwedGround(app, module, geometry, bodies);

    // Characters just wrote local poses, and a body may be parented to one.
    app.world.ensureTransformsComposed();

    module._physics3d_step(config.fixedTimestep, config.collisionSteps);
    // The module's event buffers hold one step; the next step clears them.
    if (events) drainPhysics3DEvents(module, events, ppu);
    // Now, while the joint reports this step's force.
    breakJoints3D(app, module, joints, events?.jointBreaks);

    // The buffer holds only bodies the solver moved.
    const bytes = module._physics3d_transformsBytes();
    if (bytes === 0) return;
    const base = module._physics3d_transforms() >> 2;
    const f32 = module.HEAPF32;
    const count = bytes / 4 / PHYSICS3D_TRANSFORM_STRIDE;
    for (let i = 0; i < count; i++) {
        const o = base + i * PHYSICS3D_TRANSFORM_STRIDE;
        const entity = f32[o] as Entity;
        if (!app.world.valid(entity) || !app.world.has(entity, Transform)) continue;
        const t = app.world.get(entity, Transform) as TransformData;
        // Position and rotation are the solver's; scale stays the scene's.
        const placed = localFromWorld(app, entity, {
            x: f32[o + 1]! * ppu, y: f32[o + 2]! * ppu, z: f32[o + 3]! * ppu,
        }, { x: f32[o + 4]!, y: f32[o + 5]!, z: f32[o + 6]!, w: f32[o + 7]! });
        // Compared as float32 so an unchanged pose does not dirty the hierarchy.
        if (t.position.x === Math.fround(placed.position.x) && t.position.y === Math.fround(placed.position.y)
            && t.position.z === Math.fround(placed.position.z) && t.rotation.x === Math.fround(placed.rotation!.x)
            && t.rotation.y === Math.fround(placed.rotation!.y) && t.rotation.z === Math.fround(placed.rotation!.z)
            && t.rotation.w === Math.fround(placed.rotation!.w)) continue;
        t.position.x = placed.position.x;
        t.position.y = placed.position.y;
        t.position.z = placed.position.z;
        t.rotation.x = placed.rotation!.x;
        t.rotation.y = placed.rotation!.y;
        t.rotation.z = placed.rotation!.z;
        t.rotation.w = placed.rotation!.w;
        app.world.set(entity, Transform, t);
    }
}
