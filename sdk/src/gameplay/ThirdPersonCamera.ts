// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ThirdPersonCamera.ts
 * @brief   An eye that orbits a target and does not go through walls.
 *
 * It moves nothing but the camera; {@link ThirdPersonController} reads its yaw to know what "forward" means.
 * Obstruction queries the same physics world the character walks against.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import type { Entity } from '../types';
import type { Vec3 } from '../types';

/**
 * A named framing (aim, sprint, build, carry, drive). An omitted field keeps the camera's own value. @experimental
 */
export interface ThirdPersonView {
    /** Matched against `view`. `sprint` also applies on its own while the target sprints and no view is asked. */
    name: string;
    /** World units. */
    distance?: number;
    /** World units right of the target; negative is left. */
    shoulder?: number;
    targetOffset?: Vec3;
    /** Degrees added to the field of view: negative to aim, positive to drive. */
    fov?: number;
    /** Degrees added to the orbit pitch; positive looks down, within the pitch limits. */
    pitchOffset?: number;
}

/** The fields of the `ThirdPersonCamera` component. @experimental */
export interface ThirdPersonCameraData {
    /** 0 = inert. */
    target: Entity;
    /** World units, when nothing is in the way. */
    distance: number;
    /** Degrees about world up. */
    yaw: number;
    /** Degrees; positive looks down at the target. */
    pitch: number;
    minPitch: number;
    maxPitch: number;
    /** Degrees per pointer pixel. */
    sensitivity: number;
    /**
     * Per second; 0 holds the camera rigidly on the character. Rigid by default: trailing a character moved on the
     * fixed step shows it jolting on every frame the step does not run, which on a fast display is most of them.
     */
    followDamping: number;
    /** Frames the chest rather than the feet. */
    targetOffset: Vec3;
    /** Pull in when something solid stands between the pivot and the eye. */
    obstruction: boolean;
    /** Probe radius, so the eye stops before it clips a wall. */
    obstructionRadius: number;
    /** 0 = every layer. */
    obstructionLayers: number;
    /** World units right of the target (negative: left), drawn in when a wall is beside it. */
    shoulder?: number;
    /**
     * Per second, for easing back out after an obstruction clears. Pulling in is instant so nothing comes between;
     * easing out keeps a passed pillar from snapping the view. 0 = instant.
     */
    recoverDamping?: number;
    /** World units; 0 = no lock-on. */
    lockRange?: number;
    /** Set by the lock key or a game; released when the foe dies or gets too far. */
    lockTarget?: Entity;
    /** Per second. */
    lockTurnRate?: number;
    /** Degrees the view widens while the target sprints. 0 = none. */
    sprintFov?: number;
    /** Per second. */
    fovDamping?: number;
    /** Seconds without pointer turning before the view swings behind a moving target; 0 = never. */
    recenterDelay?: number;
    /** World units the view is thrown when the target takes a blow (half when it lands one). 0 = none. */
    hitShake?: number;
    views?: ThirdPersonView[];
    /** Empty is the camera's own framing (or `sprint` while the target sprints, if defined). */
    view?: string;
    /** Per second. 0 = instant. */
    viewDamping?: number;
    enabled: boolean;
}

/**
 * A camera that orbits a target under pointer control.
 *
 * @experimental
 */
export const ThirdPersonCamera: ComponentDef<ThirdPersonCameraData> =
    defineComponent<ThirdPersonCameraData>('ThirdPersonCamera', {
        target: 0 as Entity,
        distance: 420,
        yaw: 0,
        pitch: 15,
        minPitch: -30,
        maxPitch: 70,
        sensitivity: 0.2,
        followDamping: 0,
        targetOffset: { x: 0, y: 90, z: 0 },
        obstruction: true,
        obstructionRadius: 15,
        obstructionLayers: 0,
        shoulder: 0,
        recoverDamping: 4,
        lockRange: 0,
        lockTarget: 0 as Entity,
        lockTurnRate: 4.5,
        sprintFov: 7,
        fovDamping: 5,
        recenterDelay: 0,
        hitShake: 0,
        views: [] as ThirdPersonView[],
        view: '',
        viewDamping: 5,
        enabled: true,
    }, {
    // Authored at 100 units a metre and scaled to the project (ecs/worldUnits.ts).
    worldUnitFields: ['distance', 'targetOffset', 'obstructionRadius', 'shoulder', 'lockRange', 'hitShake'],
        entityFields: ['target', 'lockTarget'],
        fields: {
            target: { tooltip: 'The transform this camera orbits.' },
            minPitch: { unit: '°' },
            maxPitch: { unit: '°' },
            yaw: { unit: '°' },
            pitch: { unit: '°' },
            obstructionRadius: { min: 0, advanced: true },
            obstructionLayers: { min: 0, max: 15, step: 1, advanced: true },
            followDamping: { min: 0, tooltip: 'How fast the camera catches up with the character, per second. 0 holds it rigidly on the character.' },
            shoulder: { tooltip: 'How far right of the character the eye sits (negative: left). Drawn in when a wall is beside it.' },
            recoverDamping: { min: 0, step: 0.5, advanced: true, tooltip: 'How fast the eye goes back out after something pulled it in, per second. 0 = at once.' },
            lockRange: { min: 0, tooltip: 'How far a foe may be for Q to lock onto it. 0 = no lock-on.' },
            lockTarget: { tooltip: 'The foe it is locked onto. Set by Q or by a game; let go when it dies or gets too far.' },
            lockTurnRate: { min: 0, step: 0.5, advanced: true, tooltip: 'How fast the view turns to keep a locked foe ahead, per second.' },
            sprintFov: { min: 0, max: 30, step: 1, unit: '°', tooltip: 'Degrees the view widens while the character sprints. 0 = none.' },
            fovDamping: { min: 0, step: 0.5, advanced: true, tooltip: 'How fast the field of view follows, per second.' },
            recenterDelay: { min: 0, step: 0.1, unit: 's', tooltip: 'Seconds without turning the camera before it swings round behind a moving character. 0 = never.' },
            hitShake: { min: 0, tooltip: 'How far the view is thrown when the character takes a blow (half when it lands one). 0 = none.' },
            views: { tooltip: 'Ways of framing the character a game asks for by name: each may change the distance, the shoulder, the height and the field of view. One named sprint is taken by itself while the character sprints.' },
            view: { tooltip: 'The view asked for, by name. Empty is the framing the camera has of its own.' },
            viewDamping: { min: 0, step: 0.5, advanced: true, tooltip: 'How fast the camera moves from one view to the next, per second. 0 = at once.' },
        },
    });

const DEG2RAD = Math.PI / 180;

/** Unit offset from the pivot to the eye, pointing behind the target. */
export function orbitOffset(yawDeg: number, pitchDeg: number): Vec3 {
    const yaw = yawDeg * DEG2RAD;
    const pitch = pitchDeg * DEG2RAD;
    const flat = Math.cos(pitch);
    return { x: Math.sin(yaw) * flat, y: Math.sin(pitch), z: Math.cos(yaw) * flat };
}

/**
 * The ground basis input is read in. Pitch is deliberately ignored, so a camera looking steeply down still walks the
 * character across the floor rather than into it.
 */
export function cameraGroundBasis(yawDeg: number): { forward: Vec3; right: Vec3 } {
    const yaw = yawDeg * DEG2RAD;
    return {
        forward: { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) },
        right: { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) },
    };
}

/** Share of the way a damped value travels in `dt`. `damping` is per second; 0 arrives at once. */
export function dampFactor(damping: number, dt: number): number {
    if (damping <= 0) return 1;
    return 1 - Math.exp(-damping * dt);
}

/** Accepts the limits in either order. */
export function clampPitch(pitch: number, min: number, max: number): number {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return Math.min(Math.max(pitch, lo), hi);
}

/** The camera's own framing with the active view laid over it. */
export interface ThirdPersonFraming {
    distance: number;
    shoulder: number;
    targetOffset: Vec3;
    /** Degrees added to the field of view. */
    fov: number;
    /** Degrees added to the pitch without moving the input orbit. */
    pitchOffset?: number;
}

/** The view named by `view`, else `sprint` while @p sprinting; an unknown name gives the camera's own framing. */
export function thirdPersonFraming(data: ThirdPersonCameraData, sprinting: boolean): ThirdPersonFraming {
    const views = data.views ?? [];
    const asked = data.view ?? '';
    const view = views.find((v) => v.name === (asked || (sprinting ? 'sprint' : ''))) ?? null;
    const offset = view?.targetOffset ?? data.targetOffset;
    return {
        distance: view?.distance ?? data.distance,
        shoulder: view?.shoulder ?? data.shoulder ?? 0,
        targetOffset: { x: offset.x, y: offset.y, z: offset.z },
        fov: view?.fov ?? 0,
        pitchOffset: view?.pitchOffset ?? 0,
    };
}

/** Linear blend by @p k. */
export function blendFraming(from: ThirdPersonFraming, to: ThirdPersonFraming, k: number): ThirdPersonFraming {
    const mix = (a: number, b: number): number => a + (b - a) * k;
    return {
        distance: mix(from.distance, to.distance),
        shoulder: mix(from.shoulder, to.shoulder),
        targetOffset: { x: mix(from.targetOffset.x, to.targetOffset.x), y: mix(from.targetOffset.y, to.targetOffset.y), z: mix(from.targetOffset.z, to.targetOffset.z) },
        fov: mix(from.fov, to.fov),
        pitchOffset: mix(from.pitchOffset ?? 0, to.pitchOffset ?? 0),
    };
}
