// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Physics3DJoints.ts
 * @brief   Joints between 3D bodies, as a scene authors them.
 *
 * A joint lives on the entity that declares it and names the other, as in 2D. Anchors and axes are in
 * this entity's local space (world units), resolved when the joint is made, so moving the piece moves the joint.
 */
import { defineComponent, Transform } from '../ecs/component';
import type { TransformData } from '../ecs/component.generated';
import type { App } from '../app/app';
import type { World } from '../ecs/world';
import type { Entity, Vec3 } from '../types';
import type { JointBreak3DEvent, Physics3DWasmModule } from './Physics3DModule';
import { rotateVec3ByQuat } from './ColliderShape3D';
import { SwingTwistJoint3D, SixDOFJoint3D, joint3DSettingsError, advancedJointSettings, jointMotionBits,
    type SwingTwistJoint3DData, type SixDOFJoint3DData } from './AdvancedJoint3D';
export { SwingTwistJoint3D, SixDOFJoint3D, JointMotion3D, joint3DSettingsError,
    type SwingTwistJoint3DData, type SixDOFJoint3DData } from './AdvancedJoint3D';

export interface PointJoint3DData {
    connectedEntity: number;
    anchor: Vec3;
    collideConnected: boolean;
    enabled: boolean;
    /** Newtons; past it the joint breaks and `enabled` is lowered. 0 never breaks. */
    breakForce: number;
    /** Newton metres. 0 never breaks. */
    breakTorque: number;
}

/**
 * A shared point the two bodies turn freely about — a chain link, a ragdoll limb.
 *
 * @experimental
 */
export const PointJoint3D = defineComponent<PointJoint3DData>('PointJoint3D', {
    connectedEntity: -1,
    anchor: { x: 0, y: 0, z: 0 },
    collideConnected: false,
    enabled: true,
    breakForce: 0,
    breakTorque: 0,
}, {
    entityFields: ['connectedEntity'],
    fields: { anchor: { tooltip: 'Where the joint attaches, in THIS entity\'s frame (world units).' } },
});

export interface HingeJoint3DData {
    connectedEntity: number;
    anchor: Vec3;
    axis: Vec3;
    enableLimit: boolean;
    lowerAngle: number;
    upperAngle: number;
    enableMotor: boolean;
    motorSpeed: number;
    maxMotorTorque: number;
    collideConnected: boolean;
    enabled: boolean;
    /** Newtons; past it the joint breaks and `enabled` is lowered. 0 never breaks. */
    breakForce: number;
    /** Newton metres. 0 never breaks. */
    breakTorque: number;
    /** Radians; written by the world each step. */
    angle: number;
}

/**
 * One axis of rotation — a door, a lever, a driven wheel. Limits are radians
 * measured from the pose the joint was made in, so zero is where you placed it.
 *
 * @experimental
 */
export const HingeJoint3D = defineComponent<HingeJoint3DData>('HingeJoint3D', {
    connectedEntity: -1,
    anchor: { x: 0, y: 0, z: 0 },
    axis: { x: 0, y: 1, z: 0 },
    enableLimit: false,
    lowerAngle: -Math.PI / 2,
    upperAngle: Math.PI / 2,
    enableMotor: false,
    motorSpeed: 0,
    maxMotorTorque: 0,
    collideConnected: false,
    enabled: true,
    breakForce: 0,
    breakTorque: 0,
    angle: 0,
}, {
    entityFields: ['connectedEntity'],
    fields: { anchor: { tooltip: 'Where the joint attaches, in THIS entity\'s frame (world units).' } },
});

export interface SliderJoint3DData {
    connectedEntity: number;
    anchor: Vec3;
    axis: Vec3;
    enableLimit: boolean;
    lowerTranslation: number;
    upperTranslation: number;
    enableMotor: boolean;
    motorSpeed: number;
    maxMotorForce: number;
    collideConnected: boolean;
    enabled: boolean;
    /** Newtons; past it the joint breaks and `enabled` is lowered. 0 never breaks. */
    breakForce: number;
    /** Newton metres. 0 never breaks. */
    breakTorque: number;
    /** World units along the axis; written by the world each step. */
    translation: number;
}

/**
 * One axis of travel — a lift, a piston, a sliding door. Limits are world units
 * along `axis`, again measured from where the joint was made.
 *
 * @experimental
 */
export const SliderJoint3D = defineComponent<SliderJoint3DData>('SliderJoint3D', {
    connectedEntity: -1,
    anchor: { x: 0, y: 0, z: 0 },
    axis: { x: 0, y: 1, z: 0 },
    enableLimit: false,
    lowerTranslation: -100,
    upperTranslation: 100,
    enableMotor: false,
    motorSpeed: 0,
    maxMotorForce: 0,
    collideConnected: false,
    enabled: true,
    breakForce: 0,
    breakTorque: 0,
    translation: 0,
}, {
    entityFields: ['connectedEntity'],
    fields: { anchor: { tooltip: 'Where the joint attaches, in THIS entity\'s frame (world units).' } },
});

export interface DistanceJoint3DData {
    connectedEntity: number;
    anchor: Vec3;
    connectedAnchor: Vec3;
    minLength: number;
    maxLength: number;
    frequency: number;
    damping: number;
    collideConnected: boolean;
    enabled: boolean;
    /** Newtons; past it the joint breaks and `enabled` is lowered. 0 never breaks. */
    breakForce: number;
    /** Newton metres. 0 never breaks. */
    breakTorque: number;
}

/**
 * A distance kept between two points: a rope when only `maxLength` matters, a rod
 * when the two lengths meet, a spring when `frequency` is above zero.
 *
 * @experimental
 */
export const DistanceJoint3D = defineComponent<DistanceJoint3DData>('DistanceJoint3D', {
    connectedEntity: -1,
    anchor: { x: 0, y: 0, z: 0 },
    connectedAnchor: { x: 0, y: 0, z: 0 },
    minLength: 0,
    maxLength: 100,
    frequency: 0,
    damping: 0.5,
    collideConnected: false,
    enabled: true,
    breakForce: 0,
    breakTorque: 0,
}, { entityFields: ['connectedEntity'] });

export interface FixedJoint3DData {
    connectedEntity: number;
    collideConnected: boolean;
    enabled: boolean;
    /** Newtons; past it the joint breaks and `enabled` is lowered. 0 never breaks. */
    breakForce: number;
    /** Newton metres. 0 never breaks. */
    breakTorque: number;
}

/**
 * No freedom at all: the two move as one. It has no anchor — the pose the pieces
 * are in when the joint is made is the joint.
 *
 * @experimental
 */
export const FixedJoint3D = defineComponent<FixedJoint3DData>('FixedJoint3D', {
    connectedEntity: -1,
    collideConnected: false,
    enabled: true,
    breakForce: 0,
    breakTorque: 0,
}, { entityFields: ['connectedEntity'] });

/** In priority order: an entity's first joint component is the one built. */
export const JOINT3D_TYPES = [
    PointJoint3D, HingeJoint3D, SliderJoint3D, DistanceJoint3D, FixedJoint3D, SwingTwistJoint3D, SixDOFJoint3D,
] as const;

/** The two bodies are what removing the joint needs. */
export interface Joint3DRecord {
    bodyA: number;
    bodyB: number;
    /** A joint whose component type changed is rebuilt. */
    type: string;
    /** Last motor sent, so a joint is re-driven only when gameplay changed it. */
    motorOn: boolean;
    motorSpeed: number;
    settings?: string;
    motorSettings?: string;
    /** Last range, motor limit or lengths sent, so a change in play applies without rebuilding. */
    shape?: string;
}

export type Joint3DMap = Map<Entity, Joint3DRecord>;

type AnyJoint = { connectedEntity: number; collideConnected: boolean; enabled: boolean };
type Joint3DDef = (typeof JOINT3D_TYPES)[number];

/** The first joint component wins: the module keys one constraint per entity. */
function jointOn(app: App, entity: Entity): { def: Joint3DDef; data: AnyJoint } | null {
    for (const def of JOINT3D_TYPES) {
        if (app.world.has(entity, def)) {
            return { def, data: app.world.get(entity, def) as unknown as AnyJoint };
        }
    }
    return null;
}

/** Anchors and axes are in the declaring entity's space, in world units. */
export interface Joint3DShape {
    type: string;
    connectedEntity: number;
    /** Null for a fixed joint. */
    anchor: Vec3 | null;
    /** On the connected entity. Distance joints only. */
    connectedAnchor: Vec3 | null;
    axis: Vec3 | null;
    enabled: boolean;
    limits?: SwingTwistJoint3DData | SixDOFJoint3DData;
}

/** Same first-wins choice as the world, so the editor never draws a joint the solver ignores. */
export function readJoint3D(world: World, entity: number): Joint3DShape | null {
    for (const def of JOINT3D_TYPES) {
        if (!world.has(entity, def)) continue;
        const d = world.get(entity, def) as unknown as Record<string, unknown>;
        return {
            type: def._name,
            connectedEntity: d.connectedEntity as number,
            anchor: (d.anchor as Vec3 | undefined) ?? null,
            connectedAnchor: (d.connectedAnchor as Vec3 | undefined) ?? null,
            axis: (d.axis as Vec3 | undefined) ?? null,
            enabled: d.enabled !== false,
            limits: def === SwingTwistJoint3D || def === SixDOFJoint3D ? d as unknown as SwingTwistJoint3DData | SixDOFJoint3DData : undefined,
        };
    }
    return null;
}

function anchorInMetres(app: App, entity: Entity, local: Vec3, ppu: number): Vec3 {
    const t = app.world.get(entity, Transform) as TransformData | undefined;
    const p = t?.worldPosition ?? { x: 0, y: 0, z: 0 };
    const r = t?.worldRotation ?? { x: 0, y: 0, z: 0, w: 1 };
    const turned = rotateVec3ByQuat(r, local);
    return { x: (p.x + turned.x) / ppu, y: (p.y + turned.y) / ppu, z: (p.z + turned.z) / ppu };
}

function axisInWorld(app: App, entity: Entity, local: Vec3): Vec3 {
    const t = app.world.get(entity, Transform) as TransformData | undefined;
    return rotateVec3ByQuat(t?.worldRotation ?? { x: 0, y: 0, z: 0, w: 1 }, local);
}

/** The declaring entity is body A and the named one body B; a hinge's angle grows the way the axis points. */
function build(app: App, module: Physics3DWasmModule, entity: Entity,
               def: Joint3DDef, bodyA: number, bodyB: number, ppu: number): boolean {
    const raw = app.world.get(entity, def) as unknown;
    const collide = (raw as AnyJoint).collideConnected ? 1 : 0;
    const e = entity as number;

    if (def === SwingTwistJoint3D || def === SixDOFJoint3D) {
        const d = raw as SwingTwistJoint3DData | SixDOFJoint3DData;
        if (joint3DSettingsError(d)) return false;
        const a = anchorInMetres(app, entity, d.anchor, ppu);
        const x = axisInWorld(app, entity, d.axis), y = axisInWorld(app, entity, d.normalAxis);
        if ('translationMotion' in d) {
            const lo = d.translationLower, hi = d.translationUpper;
            const rl = d.rotationLower, rh = d.rotationUpper;
            return module._physics3d_addSixDOFJoint(e, bodyA, bodyB, a.x, a.y, a.z,
                x.x, x.y, x.z, y.x, y.y, y.z,
                jointMotionBits(d.translationMotion), jointMotionBits(d.rotationMotion),
                lo.x / ppu, lo.y / ppu, lo.z / ppu, hi.x / ppu, hi.y / ppu, hi.z / ppu,
                rl.x, rl.y, rl.z, rh.x, rh.y, rh.z, collide) !== 0;
        }
        return module._physics3d_addSwingTwistJoint(e, bodyA, bodyB, a.x, a.y, a.z,
            x.x, x.y, x.z, y.x, y.y, y.z, d.normalHalfConeAngle, d.planeHalfConeAngle,
            d.twistMinAngle, d.twistMaxAngle, collide) !== 0;
    }
    if (def === PointJoint3D) {
        const d = raw as PointJoint3DData;
        const a = anchorInMetres(app, entity, d.anchor, ppu);
        return module._physics3d_addPointJoint(e, bodyA, bodyB, a.x, a.y, a.z, collide) !== 0;
    }
    if (def === HingeJoint3D) {
        const d = raw as HingeJoint3DData;
        const a = anchorInMetres(app, entity, d.anchor, ppu);
        const axis = axisInWorld(app, entity, d.axis);
        return module._physics3d_addHingeJoint(
            e, bodyA, bodyB, a.x, a.y, a.z, axis.x, axis.y, axis.z,
            d.enableLimit ? 1 : 0, d.lowerAngle, d.upperAngle,
            d.enableMotor ? 1 : 0, d.motorSpeed, d.maxMotorTorque, collide) !== 0;
    }
    if (def === SliderJoint3D) {
        const d = raw as SliderJoint3DData;
        const a = anchorInMetres(app, entity, d.anchor, ppu);
        const axis = axisInWorld(app, entity, d.axis);
        // Travel and speed are lengths and scale by ppu; force does not.
        return module._physics3d_addSliderJoint(
            e, bodyA, bodyB, a.x, a.y, a.z, axis.x, axis.y, axis.z,
            d.enableLimit ? 1 : 0, d.lowerTranslation / ppu, d.upperTranslation / ppu,
            d.enableMotor ? 1 : 0, d.motorSpeed / ppu, d.maxMotorForce, collide) !== 0;
    }
    if (def === DistanceJoint3D) {
        const d = raw as DistanceJoint3DData;
        const a = anchorInMetres(app, entity, d.anchor, ppu);
        const b = anchorInMetres(app, d.connectedEntity as Entity, d.connectedAnchor, ppu);
        return module._physics3d_addDistanceJoint(
            e, bodyA, bodyB, a.x, a.y, a.z, b.x, b.y, b.z,
            d.minLength / ppu, d.maxLength / ppu, d.frequency, d.damping, collide) !== 0;
    }
    return module._physics3d_addFixedJoint(e, bodyA, bodyB, collide) !== 0;
}

/**
 * Must run before bodies are removed: a body removed from under a live joint
 * leaves the solver holding a dangling constraint.
 *
 * @param doomed Entities whose bodies are about to go, so their joints go first.
 */
export function syncJoints3D(app: App, module: Physics3DWasmModule,
                             bodies: Map<Entity, number>, joints: Joint3DMap,
                             ppu: number, doomed: ReadonlySet<Entity>): void {
    for (const [entity, held] of joints) {
        const joint = app.world.valid(entity) ? jointOn(app, entity) : null;
        const connected = joint ? joint.data.connectedEntity as Entity : (-1 as Entity);
        const advanced = joint && (joint.def === SwingTwistJoint3D || joint.def === SixDOFJoint3D)
            ? joint.data as SwingTwistJoint3DData | SixDOFJoint3DData : null;
        const stillRight = (!advanced || (!joint3DSettingsError(advanced) && advancedJointSettings(advanced) === held.settings))
            && joint !== null
            && joint.data.enabled !== false
            && joint.def._name === held.type
            && !doomed.has(entity) && !doomed.has(connected)
            && bodies.get(entity) === held.bodyA
            && bodies.get(connected) === held.bodyB;
        if (stillRight) continue;
        module._physics3d_removeJoint(entity as number, held.bodyA, held.bodyB);
        joints.delete(entity);
    }

    for (const def of JOINT3D_TYPES) {
        for (const entity of app.world.queryEntities([def])) {
            if (joints.has(entity)) continue;
            const joint = jointOn(app, entity);
            if (!joint || joint.data.enabled === false) continue;
            const bodyA = bodies.get(entity);
            const bodyB = bodies.get(joint.data.connectedEntity as Entity);
            // Waits for both ends, so a partner spawned a frame later still gets joined.
            if (bodyA === undefined || bodyB === undefined || bodyA === bodyB) continue;
            if (build(app, module, entity, joint.def, bodyA, bodyB, ppu)) {
                const motor = motorOf(app, entity, joint.def, ppu);
                joints.set(entity, {
                    bodyA, bodyB, type: joint.def._name,
                    motorOn: motor.on, motorSpeed: motor.speed, shape: shapeOf(app, entity, joint.def, ppu)?.join(','),
                    settings: joint.def === SwingTwistJoint3D || joint.def === SixDOFJoint3D
                        ? advancedJointSettings(joint.data as SwingTwistJoint3DData | SixDOFJoint3DData) : undefined,
                });
            }
        }
    }

    driveJoints3D(app, module, joints, ppu);
}

/**
 * In module units: [enable, lower, upper, limit] for a hinge or slider, [min, max, frequency, damping]
 * for a distance joint, null otherwise.
 */
function shapeOf(app: App, entity: Entity, def: Joint3DDef, ppu: number): number[] | null {
    if (def === HingeJoint3D) {
        const d = app.world.get(entity, HingeJoint3D) as HingeJoint3DData;
        return [d.enableLimit ? 1 : 0, d.lowerAngle, d.upperAngle, d.maxMotorTorque];
    }
    if (def === SliderJoint3D) {
        const d = app.world.get(entity, SliderJoint3D) as SliderJoint3DData;
        return [d.enableLimit ? 1 : 0, d.lowerTranslation / ppu, d.upperTranslation / ppu, d.maxMotorForce];
    }
    if (def === DistanceJoint3D) {
        const d = app.world.get(entity, DistanceJoint3D) as DistanceJoint3DData;
        return [d.minLength / ppu, d.maxLength / ppu, d.frequency, d.damping];
    }
    return null;
}

function reshape(app: App, module: Physics3DWasmModule, entity: Entity, held: Joint3DRecord, def: Joint3DDef, ppu: number): void {
    const now = shapeOf(app, entity, def, ppu);
    if (!now) return;
    const signature = now.join(',');
    if (signature === held.shape) return;
    if (def === DistanceJoint3D) {
        module._physics3d_setDistanceJoint?.(entity as number, now[0]!, now[1]!, now[2]!, now[3]!);
    } else {
        module._physics3d_setJointLimits?.(entity as number, now[0]!, now[1]!, now[2]!);
        module._physics3d_setJointMotorLimit?.(entity as number, now[3]!);
    }
    held.shape = signature;
}

/**
 * Removes joints that exceeded breakForce or breakTorque in the last step and lowers their `enabled` so they are
 * not rebuilt. Re-enabling makes a fresh joint at the bodies' current poses.
 */
export function breakJoints3D(app: App, module: Physics3DWasmModule, joints: Joint3DMap, broken?: JointBreak3DEvent[]): void {
    if (!module._physics3d_jointForce) return;
    for (const [entity, held] of [...joints]) {
        const def = JOINT3D_TYPES.find((d) => d._name === held.type);
        if (!def || !app.world.valid(entity) || !app.world.has(entity, def)) continue;
        const d = app.world.get(entity, def) as unknown as { breakForce?: number; breakTorque?: number; enabled: boolean };
        const maxForce = d.breakForce ?? 0, maxTorque = d.breakTorque ?? 0;
        if (!(maxForce > 0) && !(maxTorque > 0)) continue;
        if (!module._physics3d_jointForce(entity as number)) continue;
        const f32 = module.HEAPF32, o = module._physics3d_queryResult() >> 2;
        const force = f32[o]!, torque = f32[o + 1]!;
        if (!((maxForce > 0 && force > maxForce) || (maxTorque > 0 && torque > maxTorque))) continue;
        module._physics3d_removeJoint(entity as number, held.bodyA, held.bodyB);
        joints.delete(entity);
        d.enabled = false;
        app.world.set(entity, def, d as never);
        broken?.push({ entity, force, torque });
    }
}

/** In module units. */
function motorOf(app: App, entity: Entity, def: Joint3DDef, ppu: number,
): { on: boolean; speed: number } {
    if (def === HingeJoint3D) {
        const d = app.world.get(entity, HingeJoint3D) as HingeJoint3DData;
        return { on: d.enableMotor === true, speed: d.motorSpeed };
    }
    if (def === SliderJoint3D) {
        const d = app.world.get(entity, SliderJoint3D) as SliderJoint3DData;
        return { on: d.enableMotor === true, speed: d.motorSpeed / ppu };
    }
    return { on: false, speed: 0 };
}

/** Pushes motor changes into the built joint and reads its angle or translation back. */
function driveJoints3D(app: App, module: Physics3DWasmModule, joints: Joint3DMap,
                       ppu: number): void {
    for (const [entity, held] of joints) {
        if (held.type === SwingTwistJoint3D._name || held.type === SixDOFJoint3D._name) {
            const def = held.type === SwingTwistJoint3D._name ? SwingTwistJoint3D : SixDOFJoint3D;
            const d = app.world.get(entity, def) as SwingTwistJoint3DData | SixDOFJoint3DData;
            if (joint3DSettingsError(d)) continue;
            const a = d.angularVelocity;
            const v = 'linearVelocity' in d ? d.linearVelocity : { x: 0, y: 0, z: 0 };
            const force = 'maxMotorForce' in d ? d.maxMotorForce : 0;
            const args = [d.enableMotor ? 1 : 0, v.x / ppu, v.y / ppu, v.z / ppu,
                a.x, a.y, a.z, force, d.maxMotorTorque] as const;
            const signature = args.join(',');
            if (signature !== held.motorSettings) {
                module._physics3d_setAdvancedJointMotor(entity as number, ...args);
                held.motorSettings = signature;
            }
        } else if (held.type === DistanceJoint3D._name) {
            reshape(app, module, entity, held, DistanceJoint3D, ppu);
        } else if (held.type === HingeJoint3D._name) {
            reshape(app, module, entity, held, HingeJoint3D, ppu);
            const d = app.world.get(entity, HingeJoint3D) as HingeJoint3DData;
            const on = d.enableMotor === true;
            if (on !== held.motorOn || d.motorSpeed !== held.motorSpeed) {
                module._physics3d_setJointMotor(entity as number, on ? 1 : 0, d.motorSpeed);
                held.motorOn = on;
                held.motorSpeed = d.motorSpeed;
            }
            d.angle = module._physics3d_jointValue(entity as number);
            app.world.set(entity, HingeJoint3D, d);
        } else if (held.type === SliderJoint3D._name) {
            reshape(app, module, entity, held, SliderJoint3D, ppu);
            const d = app.world.get(entity, SliderJoint3D) as SliderJoint3DData;
            const on = d.enableMotor === true;
            const speed = d.motorSpeed / ppu;
            if (on !== held.motorOn || speed !== held.motorSpeed) {
                module._physics3d_setJointMotor(entity as number, on ? 1 : 0, speed);
                held.motorOn = on;
                held.motorSpeed = speed;
            }
            d.translation = module._physics3d_jointValue(entity as number) * ppu;
            app.world.set(entity, SliderJoint3D, d);
        }
    }
}
