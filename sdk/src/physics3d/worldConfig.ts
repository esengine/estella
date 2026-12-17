// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    worldConfig.ts
 * @brief   Project settings for the 3D physics world (Project Settings → Physics → 3D).
 *
 * Types and pure functions only, so the scene loader can read it without pulling in 3D physics.
 */
import type { Vec3 } from '../types';
import type { Physics3DConfig } from './Physics3DSystem';

export interface Physics3DWorldConfig {
    /** Scene units per metre: 100 (default) makes a unit a centimetre, 1 a metre as in glTF. The solver works in metres. */
    unitsPerMeter: number;
    /** m/s^2, whatever the scene unit. */
    gravity: Vec3;
    /** Per fixed step; more prevents tunnelling at a cost. */
    collisionSteps: number;
    /** The solver refuses bodies past this. */
    maxBodies: number;
    /** 0 = the backend's own (Jolt 10 / PhysX 1). */
    velocityIterations: number;
    /** 0 = the backend's own (Jolt 2 / PhysX 6). */
    positionIterations: number;
    enableSleep: boolean;
    /** m/s; slower impacts do not bounce. 0 = the backend's own (Jolt 1 / PhysX 2). */
    bounceThreshold: number;
}

export const DEFAULT_PHYSICS3D_WORLD: Physics3DWorldConfig = {
    unitsPerMeter: 100,
    gravity: { x: 0, y: -9.81, z: 0 },
    collisionSteps: 1,
    maxBodies: 1024,
    velocityIterations: 0,
    positionIterations: 0,
    enableSleep: true,
    bounceThreshold: 0,
};

/** Only valid, set values are carried over. */
export function physics3DPluginConfigOf(world: Partial<Physics3DWorldConfig> | undefined): Partial<Physics3DConfig> {
    const out: Partial<Physics3DConfig> = {};
    if (!world) return out;
    const u = world.unitsPerMeter;
    if (typeof u === 'number' && Number.isFinite(u) && u > 0) out.pixelsPerUnit = u;
    const g = world.gravity;
    if (g && [g.x, g.y, g.z].every((v) => typeof v === 'number' && Number.isFinite(v))) out.gravity = { x: g.x, y: g.y, z: g.z };
    const count = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min;
    if (count(world.collisionSteps, 1)) out.collisionSteps = world.collisionSteps;
    if (count(world.maxBodies, 1)) out.maxBodies = world.maxBodies;
    if (count(world.velocityIterations, 0)) out.velocityIterations = world.velocityIterations;
    if (count(world.positionIterations, 0)) out.positionIterations = world.positionIterations;
    if (typeof world.enableSleep === 'boolean') out.enableSleep = world.enableSleep;
    const b = world.bounceThreshold;
    if (typeof b === 'number' && Number.isFinite(b) && b >= 0) out.bounceThreshold = b;
    return out;
}

/** Adds the fixed step and collision matrix, which are shared with 2D, from the project's physics settings. */
export function physics3DInstallConfig(world: Partial<Physics3DWorldConfig> | undefined,
                                       shared: { fixedTimestep?: number; collisionLayerMasks?: number[] } | undefined): Partial<Physics3DConfig> {
    const out = physics3DPluginConfigOf(world);
    const step = shared?.fixedTimestep;
    if (typeof step === 'number' && Number.isFinite(step) && step > 0) out.fixedTimestep = step;
    if (Array.isArray(shared?.collisionLayerMasks)) out.layerMasks = shared.collisionLayerMasks.slice(0, 16);
    return out;
}
