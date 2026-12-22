// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Physics3DQueries.ts
 * @brief   3D spatial queries and body pushes, in world units (the solver works in metres).
 */
import { reportContact } from '../breakable/breakable';
import type { Entity, Vec3 } from '../types';
import type { Physics3DWasmModule } from './Physics3DModule';
import type { GroundSurface } from '../surface/surface';

/** Lets the queries resolve a surface without knowing the app. */
export type SurfaceOf = (entity: Entity, x: number, y: number, z: number) => GroundSurface | null;

/** World units. */
export interface Cast3DHit {
    entity: Entity;
    /** From `SurfaceMaterial` or a terrain's painted layer; absent otherwise and while the material loads. */
    surface?: GroundSurface;
    /** 0..1 along the cast. */
    fraction: number;
    x: number;
    y: number;
    z: number;
    normalX: number;
    normalY: number;
    normalZ: number;
}

export interface RaycastAll3DHit {
    entity: Entity;
    /** See {@link Cast3DHit.surface}. */
    surface?: GroundSurface;
    /** Entry, 0 at the line's start and 1 at its end. */
    fraction: number;
    /** 1 where the line ends inside the body. */
    exitFraction: number;
    /** World units of the body the line crosses. */
    thickness: number;
    x: number;
    y: number;
    z: number;
    normalX: number;
    normalY: number;
    normalZ: number;
}

/** A body an overlap test found, and a point where it touches. */
export interface Overlap3DHit {
    entity: Entity;
    x: number;
    y: number;
    z: number;
}

/** A layer mask of 0 means every layer, not none. */
export class Physics3DQueries {
    constructor(private readonly module_: Physics3DWasmModule,
                private readonly ppu_: number,
                private readonly characters_: ReadonlyMap<Entity, number> = new Map(),
                private readonly bodies_: ReadonlyMap<Entity, number> = new Map(),
                private readonly world_: { gravity: Vec3 } = { gravity: { x: 0, y: -9.81, z: 0 } },
                private readonly onContact_: (a: Entity, b: Entity, impulse: number, point: Vec3) => void = reportContact,
                private readonly surfaceOf_: SurfaceOf | null = null,
                private readonly syncBodies_: () => void = () => {}) {}

    /**
     * Gives bodies to what was spawned, moved or removed since the last step, so the queries below see the world as it
     * is now. A step does this anyway; call it to ask about something set down in the same frame. Costs what changed.
     */
    syncBodies(): void {
        this.syncBodies_();
    }

    // ── Pushing bodies ────────────────────────────────────────────────────────
    // Lengths are world units, masses kilograms, angles radians; force is kg*units/s^2, impulse kg*units/s.
    // Each answers false for an entity with no body yet, including on the frame it is spawned (see syncBodies).

    /**
     * `at` is a world point (default: centre of mass). A force lasts one step; a steady push is reapplied
     * each fixed step.
     */
    applyForce(entity: Entity, force: { x: number; y: number; z: number }, at?: { x: number; y: number; z: number }): boolean {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_addForce) return false;
        const p = this.ppu_;
        this.module_._physics3d_addForce(id, force.x / p, force.y / p, force.z / p, ...this.pointOf_(at));
        return true;
    }

    /** Velocity changes by impulse / mass. Wakes the body. */
    applyImpulse(entity: Entity, impulse: { x: number; y: number; z: number }, at?: { x: number; y: number; z: number }): boolean {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_addImpulse) return false;
        const p = this.ppu_;
        this.module_._physics3d_addImpulse(id, impulse.x / p, impulse.y / p, impulse.z / p, ...this.pointOf_(at));
        return true;
    }

    /** About each world axis, in kg*units^2/s^2; lasts one step. */
    applyTorque(entity: Entity, torque: { x: number; y: number; z: number }): boolean {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_addTorque) return false;
        const p2 = this.ppu_ * this.ppu_;
        this.module_._physics3d_addTorque(id, torque.x / p2, torque.y / p2, torque.z / p2);
        return true;
    }

    /** kg*units^2/s. */
    applyAngularImpulse(entity: Entity, impulse: { x: number; y: number; z: number }): boolean {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_addAngularImpulse) return false;
        const p2 = this.ppu_ * this.ppu_;
        this.module_._physics3d_addAngularImpulse(id, impulse.x / p2, impulse.y / p2, impulse.z / p2);
        return true;
    }

    /** World units per second; null without a body. */
    getLinearVelocity(entity: Entity): { x: number; y: number; z: number } | null {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_getBodyState(id)) return null;
        const f32 = this.module_.HEAPF32, o = this.module_._physics3d_queryResult() >> 2, p = this.ppu_;
        return { x: f32[o + 7]! * p, y: f32[o + 8]! * p, z: f32[o + 9]! * p };
    }

    /** Radians per second about each world axis; null for a non-dynamic body. */
    getAngularVelocity(entity: Entity): { x: number; y: number; z: number } | null {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_getBodyDynamics?.(id)) return null;
        const f32 = this.module_.HEAPF32, o = this.module_._physics3d_queryResult() >> 2;
        return { x: f32[o + 1]!, y: f32[o + 2]!, z: f32[o + 3]! };
    }

    /** Radians per second about each world axis. Wakes the body. */
    setAngularVelocity(entity: Entity, velocity: { x: number; y: number; z: number }): boolean {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_setAngularVelocity) return false;
        this.module_._physics3d_setAngularVelocity(id, velocity.x, velocity.y, velocity.z);
        return true;
    }

    /** Kilograms; null for a non-dynamic body. */
    getMass(entity: Entity): number | null {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_getBodyDynamics?.(id)) return null;
        return this.module_.HEAPF32[this.module_._physics3d_queryResult() >> 2]!;
    }

    setAwake(entity: Entity, awake: boolean): boolean {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_setAwake) return false;
        this.module_._physics3d_setAwake(id, awake ? 1 : 0);
        return true;
    }

    /** False also for a non-dynamic body or an entity with no body. */
    isAwake(entity: Entity): boolean {
        const id = this.bodies_.get(entity);
        return id !== undefined && (this.module_._physics3d_isAwake?.(id) ?? 0) === 1;
    }

    /** Metres per second squared, as in the project settings. Sleeping bodies stay put until woken. */
    setGravity(gravity: { x: number; y: number; z: number }): boolean {
        if (!this.module_._physics3d_setGravity) return false;
        this.module_._physics3d_setGravity(gravity.x, gravity.y, gravity.z);
        this.world_.gravity = { ...gravity };
        return true;
    }

    getGravity(): { x: number; y: number; z: number } {
        return { ...this.world_.gravity };
    }

    /**
     * Impulse falls off linearly to zero at `radius`; `upward` (0..1) tips the push skyward. Breakables in range are
     * struck as hard, moving or not. Returns how many bodies it moved.
     */
    explode(centre: { x: number; y: number; z: number }, radius: number, impulse: number,
            options: { upward?: number; layers?: number } = {}): number {
        if (!(radius > 0) || !(impulse > 0)) return 0;
        const upward = Math.max(0, Math.min(1, options.upward ?? 0));
        const seen = new Set<Entity>();
        let moved = 0;
        for (const hit of this.overlapSphere(centre, radius, options.layers ?? 0)) {
            if (seen.has(hit.entity)) continue;
            seen.add(hit.entity);
            const at = this.bodyPosition_(hit.entity) ?? { x: hit.x, y: hit.y, z: hit.z };
            let [x, y, z] = [at.x - centre.x, at.y - centre.y, at.z - centre.z];
            const far = Math.hypot(x, y, z);
            const share = Math.max(0, 1 - far / radius);
            if (share <= 0) continue;
            [x, y, z] = far > 1e-6 ? [x / far, y / far, z / far] : [0, 1, 0];
            y += upward;
            const long = Math.hypot(x, y, z) || 1;
            const blow = impulse * share;
            this.onContact_(hit.entity, hit.entity, blow, at);
            if (this.getMass(hit.entity) !== null
                && this.applyImpulse(hit.entity, { x: (x / long) * blow, y: (y / long) * blow, z: (z / long) * blow })) moved++;
        }
        return moved;
    }

    private bodyPosition_(entity: Entity): { x: number; y: number; z: number } | null {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_getBodyState(id)) return null;
        const f32 = this.module_.HEAPF32, o = this.module_._physics3d_queryResult() >> 2, p = this.ppu_;
        return { x: f32[o]! * p, y: f32[o + 1]! * p, z: f32[o + 2]! * p };
    }

    /** NaN means the centre of mass. */
    private pointOf_(at?: { x: number; y: number; z: number }): [number, number, number] {
        if (!at) return [NaN, NaN, NaN];
        const p = this.ppu_;
        return [at.x / p, at.y / p, at.z / p];
    }

    /** World units per second. False without a body, which includes the frame the entity is spawned. */
    setLinearVelocity(entity: Entity, velocity: { x: number; y: number; z: number }): boolean {
        const id = this.bodies_.get(entity);
        if (id === undefined) return false;
        const p = this.ppu_;
        this.module_._physics3d_setLinearVelocity(id, velocity.x / p, velocity.y / p, velocity.z / p);
        return true;
    }

    hasBody(entity: Entity): boolean {
        return this.bodies_.has(entity);
    }

    /**
     * A character's Transform is written by the step every frame, so this is the only way to place one.
     * Drops its velocity. False without a character.
     */
    teleportCharacter(entity: Entity, position: { x: number; y: number; z: number }): boolean {
        const id = this.characters_.get(entity);
        if (id === undefined) return false;
        const p = this.ppu_;
        this.module_._physics3d_setCharacterPosition(
            id, position.x / p, position.y / p, position.z / p);
        return true;
    }

    /**
     * `direction` carries the length. Characters are skipped unless `options.characters`; a ray starting inside
     * a character hits it at once, so a shooter excludes its own by layer.
     */
    raycast(origin: { x: number; y: number; z: number },
            direction: { x: number; y: number; z: number },
            layerMask = 0, options?: { characters?: boolean }): Cast3DHit | null {
        const p = this.ppu_;
        const args = [origin.x / p, origin.y / p, origin.z / p,
            direction.x / p, direction.y / p, direction.z / p, layerMask] as const;
        const hit = options?.characters
            ? this.module_._physics3d_raycastWith(...args, 1)
            : this.module_._physics3d_raycast(...args);
        return hit ? this.readCast_() : null;
    }

    /** The first body a sphere meets along `direction`; unlike a ray, it does not slip through gaps a body cannot. */
    sphereCast(origin: { x: number; y: number; z: number }, radius: number,
               direction: { x: number; y: number; z: number },
               layerMask = 0): Cast3DHit | null {
        const p = this.ppu_;
        const hit = this.module_._physics3d_sphereCast(
            origin.x / p, origin.y / p, origin.z / p, radius / p,
            direction.x / p, direction.y / p, direction.z / p, layerMask);
        return hit ? this.readCast_() : null;
    }

    /**
     * Every body on the line, nearest first, at most `maxHits`, for shots through cover. Characters are skipped;
     * a character with `Hitboxes` is hit through its bones.
     */
    raycastAll(origin: { x: number; y: number; z: number }, direction: { x: number; y: number; z: number },
               layerMask = 0, maxHits = 16): RaycastAll3DHit[] {
        if (!this.module_._physics3d_raycastAll) return [];
        const p = this.ppu_;
        const count = this.module_._physics3d_raycastAll(origin.x / p, origin.y / p, origin.z / p,
            direction.x / p, direction.y / p, direction.z / p, layerMask, Math.max(0, Math.floor(maxHits)));
        const f32 = this.module_.HEAPF32, base = this.module_._physics3d_queryResult() >> 2;
        const length = Math.hypot(direction.x, direction.y, direction.z);
        const out: RaycastAll3DHit[] = [];
        for (let i = 0; i < count; i++) {
            const o = base + i * 9;
            const hit: RaycastAll3DHit = {
                entity: f32[o] as Entity, fraction: f32[o + 1]!, exitFraction: f32[o + 2]!,
                thickness: (f32[o + 2]! - f32[o + 1]!) * length,
                x: f32[o + 3]! * p, y: f32[o + 4]! * p, z: f32[o + 5]! * p,
                normalX: f32[o + 6]!, normalY: f32[o + 7]!, normalZ: f32[o + 8]!,
            };
            const surface = this.surfaceOf_?.(hit.entity, hit.x, hit.y, hit.z);
            if (surface) hit.surface = surface;
            out.push(hit);
        }
        return out;
    }

    /** `direction` carries the distance. */
    boxCast(origin: { x: number; y: number; z: number }, halfExtents: { x: number; y: number; z: number },
            direction: { x: number; y: number; z: number }, layerMask = 0,
            rotation: { x: number; y: number; z: number; w: number } = { x: 0, y: 0, z: 0, w: 1 }): Cast3DHit | null {
        if (!this.module_._physics3d_boxCast) return null;
        const p = this.ppu_;
        const hit = this.module_._physics3d_boxCast(origin.x / p, origin.y / p, origin.z / p,
            halfExtents.x / p, halfExtents.y / p, halfExtents.z / p, rotation.x, rotation.y, rotation.z, rotation.w,
            direction.x / p, direction.y / p, direction.z / p, layerMask);
        return hit ? this.readCast_() : null;
    }

    /** `halfHeight` is half the straight part between the round ends, along the capsule's own y. */
    capsuleCast(origin: { x: number; y: number; z: number }, radius: number, halfHeight: number,
                direction: { x: number; y: number; z: number }, layerMask = 0,
                rotation: { x: number; y: number; z: number; w: number } = { x: 0, y: 0, z: 0, w: 1 }): Cast3DHit | null {
        if (!this.module_._physics3d_capsuleCast) return null;
        const p = this.ppu_;
        const hit = this.module_._physics3d_capsuleCast(origin.x / p, origin.y / p, origin.z / p, radius / p, halfHeight / p,
            rotation.x, rotation.y, rotation.z, rotation.w, direction.x / p, direction.y / p, direction.z / p, layerMask);
        return hit ? this.readCast_() : null;
    }

    /**
     * Mass in kg, world-space centre of mass, and inertia about the body's own axes in kg*units^2 (Infinity about
     * a locked axis). Null for a non-dynamic body.
     */
    getMassData(entity: Entity): { mass: number; centre: { x: number; y: number; z: number }; inertia: { x: number; y: number; z: number } } | null {
        const id = this.bodies_.get(entity);
        if (id === undefined || !this.module_._physics3d_getBodyMassData?.(id)) return null;
        const f32 = this.module_.HEAPF32, o = this.module_._physics3d_queryResult() >> 2, p = this.ppu_, p2 = p * p;
        return {
            mass: f32[o]!,
            centre: { x: f32[o + 1]! * p, y: f32[o + 2]! * p, z: f32[o + 3]! * p },
            inertia: { x: f32[o + 4]! * p2, y: f32[o + 5]! * p2, z: f32[o + 6]! * p2 },
        };
    }

    overlapSphere(centre: { x: number; y: number; z: number }, radius: number,
                  layerMask = 0): Overlap3DHit[] {
        const p = this.ppu_;
        const count = this.module_._physics3d_overlapSphere(
            centre.x / p, centre.y / p, centre.z / p, radius / p, layerMask);
        return this.readOverlaps_(count);
    }

    /** A binary without the turned query tests the turned box's axis-aligned bounds, which may find extra bodies. */
    overlapBox(centre: { x: number; y: number; z: number },
               halfExtents: { x: number; y: number; z: number },
               layerMask = 0,
               rotation?: { x: number; y: number; z: number; w: number }): Overlap3DHit[] {
        const p = this.ppu_;
        const turned = rotation && Math.abs(rotation.w) < 1 - 1e-7;
        if (turned && this.module_._physics3d_overlapTurnedBox) {
            const count = this.module_._physics3d_overlapTurnedBox(
                centre.x / p, centre.y / p, centre.z / p,
                halfExtents.x / p, halfExtents.y / p, halfExtents.z / p,
                rotation.x, rotation.y, rotation.z, rotation.w, layerMask);
            return this.readOverlaps_(count);
        }
        const h = turned ? boundsOfTurnedBox(halfExtents, rotation) : halfExtents;
        const count = this.module_._physics3d_overlapBox(
            centre.x / p, centre.y / p, centre.z / p, h.x / p, h.y / p, h.z / p, layerMask);
        return this.readOverlaps_(count);
    }

    private readCast_(): Cast3DHit {
        const f32 = this.module_.HEAPF32;
        const o = this.module_._physics3d_queryResult() >> 2;
        const p = this.ppu_;
        const hit: Cast3DHit = {
            entity: f32[o] as Entity,
            fraction: f32[o + 1]!,
            x: f32[o + 2]! * p, y: f32[o + 3]! * p, z: f32[o + 4]! * p,
            // A normal is a direction and is not scaled by ppu.
            normalX: f32[o + 5]!, normalY: f32[o + 6]!, normalZ: f32[o + 7]!,
        };
        const surface = this.surfaceOf_?.(hit.entity, hit.x, hit.y, hit.z);
        if (surface) hit.surface = surface;
        return hit;
    }

    private readOverlaps_(count: number): Overlap3DHit[] {
        if (count <= 0) return [];
        const f32 = this.module_.HEAPF32;
        const base = this.module_._physics3d_queryResult() >> 2;
        const p = this.ppu_;
        const out: Overlap3DHit[] = [];
        for (let i = 0; i < count; i++) {
            const o = base + i * 4;
            out.push({
                entity: f32[o] as Entity,
                x: f32[o + 1]! * p, y: f32[o + 2]! * p, z: f32[o + 3]! * p,
            });
        }
        return out;
    }
}

/** World-axis half-extents of the box `h` turned by `r`. */
function boundsOfTurnedBox(h: { x: number; y: number; z: number }, r: { x: number; y: number; z: number; w: number }): { x: number; y: number; z: number } {
    const { x, y, z, w } = r;
    const m = [
        1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
        2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
    ];
    const row = (i: number) => Math.abs(m[i]!) * h.x + Math.abs(m[i + 1]!) * h.y + Math.abs(m[i + 2]!) * h.z;
    return { x: row(0), y: row(3), z: row(6) };
}
