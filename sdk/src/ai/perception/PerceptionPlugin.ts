// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PerceptionPlugin.ts
 * @brief   Writes each Perceiver's view of the nearest visible PerceptionTarget into its Perception component.
 *
 * Runs in PreUpdate so FSM/BT read a fresh Perception the same frame. Line of sight raycasts through Physics3D,
 * else Physics2D, and is skipped (range + FOV only) without either.
 */

import type { App, Plugin } from '../../app/app';
import type { Entity } from '../../types';
import { defineSystem, Schedule, GetWorld } from '../../ecs/system';
import { playModeOnly } from '../../ecs/env';
import { Transform } from '../../ecs/component';
import type { AnyComponentDef, ComponentData } from '../../ecs/component';
import { Physics2D } from '../../physics/Physics2DPlugin';
import type { Physics2DAPI } from '../../physics/Physics2D';
import { Physics3D } from '../../physics3d/Physics3DPlugin';
import type { Physics3DQueries } from '../../physics3d/Physics3DQueries';
import { senseTarget, facingFromRotation } from './sense';
import type { Vec3 } from '../../types';
import { Perceiver, Perception, PerceptionTarget, Noise, type PerceptionData, type NoisePayload } from './components';
import { EventReader } from '../../ecs/event';
import { Res, Time, type TimeData } from '../../ecs/resource';

/** The slice of `World` the perception step needs, so tests can inject a fake. */
export interface PerceptionWorldView {
    getEntitiesWithComponents(components: readonly AnyComponentDef[]): readonly Entity[];
    get<C extends AnyComponentDef>(entity: Entity, component: C): ComponentData<C>;
    set<C extends AnyComponentDef>(entity: Entity, component: C, data: ComponentData<C>): void;
    has(entity: Entity, component: AnyComponentDef): boolean;
    insert<C extends AnyComponentDef>(entity: Entity, component: C, data?: Partial<ComponentData<C>>): unknown;
    ensureTransformsComposed?(): void;
}

/**
 * True when the line is occluded by something other than `observer` and `target`, the bodies at its ends.
 * `layers` is the 3D layer mask (0 = every layer); a 2D check ignores it.
 */
export type LosCheck = (
    from: Vec3, to: Vec3,
    observer: Entity, target: Entity,
    layers: number,
) => boolean;

/** The composed pose where the world keeps one, the local one otherwise (a fake world). */
const worldAt = (tf: { position: unknown; worldPosition?: unknown }) => (tf.worldPosition ?? tf.position) as Vec3;

/**
 * Positions are world positions, so a perceiver can sit on an eye (a head bone) and a target on what is looked at;
 * sight measured feet to feet is cut by every kerb. `noises` are this step's {@link Noise} events; `dt` ages what
 * was heard before.
 */
export function stepPerception(world: PerceptionWorldView, isBlocked?: LosCheck,
                               noises: readonly NoisePayload[] = [], dt = 0): void {
    world.ensureTransformsComposed?.();
    const targets = world.getEntitiesWithComponents([PerceptionTarget, Transform]).map(e => {
        const t = world.get(e, Transform);
        return { e, at: worldAt(t) };
    });

    for (const e of world.getEntitiesWithComponents([Perceiver, Transform])) {
        const cfg = world.get(e, Perceiver);
        const tf = world.get(e, Transform);
        const at = worldAt(tf);
        const facing = facingFromRotation((tf.worldRotation ?? tf.rotation) as typeof tf.rotation, cfg.facingAxis);
        const halfFov = ((cfg.fovDegrees * Math.PI) / 180) / 2;

        let best: { at: Vec3; distance: number; dir: Vec3 } | null = null;
        for (const t of targets) {
            if (t.e === e) continue;
            const r = senseTarget(at, facing, t.at, cfg.range, halfFov,
                isBlocked && ((from, to) => isBlocked(from, to, e, t.e, cfg.losLayers)));
            if (r.visible && (!best || r.distance < best.distance)) {
                best = { at: t.at, distance: r.distance, dir: r.dir };
            }
        }

        // The nearest noise within reach this step, else what was heard before, a step older.
        const before = world.has(e, Perception) ? world.get(e, Perception) as Partial<PerceptionData> : null;
        let heard: NoisePayload | null = null, heardAt = Infinity;
        const hearing = cfg.hearingRange ?? 0;
        if (hearing > 0) {
            for (const n of noises) {
                if (n.source === e) continue;
                const d = Math.hypot(n.x - at.x, n.y - at.y, n.z - at.z);
                if (d <= hearing * (n.loudness ?? 1) && d < heardAt) { heard = n; heardAt = d; }
            }
        }
        const since = before?.sinceHeard ?? -1;
        const ears = heard
            ? { heard: true, noiseX: heard.x, noiseY: heard.y, noiseZ: heard.z, sinceHeard: 0 }
            : { heard: false, noiseX: before?.noiseX ?? 0, noiseY: before?.noiseY ?? 0, noiseZ: before?.noiseZ ?? 0, sinceHeard: since < 0 ? -1 : since + dt };

        const p: PerceptionData = best
            ? {
                visible: true, distance: best.distance,
                targetX: best.at.x, targetY: best.at.y, targetZ: best.at.z,
                dirX: best.dir.x, dirY: best.dir.y, dirZ: best.dir.z, ...ears,
            }
            : { visible: false, distance: 0, targetX: 0, targetY: 0, targetZ: 0, dirX: 0, dirY: 0, dirZ: 0, ...ears };

        if (world.has(e, Perception)) world.set(e, Perception, p);
        else world.insert(e, Perception, p);
    }
}

/**
 * The end bodies are skipped: a character's collider sits at its feet, so a ray aimed at the origin passes through
 * the target's own capsule, and counting that hides everyone approached from below.
 */
export function makeLosCheck(physics: Physics2DAPI): LosCheck {
    return (from, to, observer, target) => {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const dist = Math.hypot(dx, dy);
        if (dist === 0) return false;
        const hits = physics.raycast({ x: from.x, y: from.y }, { x: dx / dist, y: dy / dist }, dist);
        return hits.some(h => h.fraction < 0.98 && h.entity !== observer && h.entity !== target);
    };
}

/**
 * The 3D solver reports only the nearest body: a ray starting inside the observer's collider reports the observer
 * and nothing behind it, which reads as "not blocked". `Perceiver.losLayers` avoids that.
 */
export function makeLosCheck3D(queries: Physics3DQueries): LosCheck {
    return (from, to, observer, target, layers) => {
        const dir = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
        if (dir.x === 0 && dir.y === 0 && dir.z === 0) return false;
        const hit = queries.raycast(from, dir, layers);
        if (!hit || hit.entity === observer || hit.entity === target) return false;
        return hit.fraction < 0.98;
    };
}

export class PerceptionPlugin implements Plugin {
    name = 'perception';
    readonly activeWhen = [Perceiver];

    build(app: App): void {
        app.addSystemToSchedule(
            Schedule.PreUpdate,
            defineSystem(
                [GetWorld(), EventReader(Noise), Res(Time)],
                (world, noises: Iterable<NoisePayload>, time: TimeData) => {
                    // The 3D solver first: its bodies are a 3D scene's walls, which the 2D one knows nothing about.
                    const q3d = app.hasResource(Physics3D)
                        ? app.getResource<Physics3DQueries | null>(Physics3D) : null;
                    const physics = app.hasResource(Physics2D) ? app.getResource<Physics2DAPI>(Physics2D) : null;
                    const los = q3d ? makeLosCheck3D(q3d) : physics ? makeLosCheck(physics) : undefined;
                    stepPerception(world as PerceptionWorldView, los, [...noises], time.delta);
                },
                {
                    name: 'PerceptionSystem',
                    // The World is for the cross-entity sweep, not for reach beyond these four.
                    touches: {
                        reads: [Perceiver._name, PerceptionTarget._name, Transform._name],
                        writes: [Perception._name],
                    },
                },
            ),
            { runIf: playModeOnly },
        );
    }
}

export const perceptionPlugin = new PerceptionPlugin();
