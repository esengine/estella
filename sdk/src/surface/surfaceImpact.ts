// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    surfaceImpact.ts
 * @brief   A body that strikes things makes the sound and the effect of what it struck, on its own.
 *
 * @details `SurfaceImpact` goes on the body that does the striking: a bullet, a thrown crate, a hammer head. When the physics world
 *          says it met something hard enough, the struck thing's material gives its impact sound and its impact effect, at the
 *          contact and turned onto the surface it hit. What is struck needs a `SurfaceMaterial` (or to be a painted terrain); a thing
 *          that says nothing makes no sound and shows nothing.
 *
 *          Both bodies may carry it: each then strikes the other. A pair makes one impact a `cooldown`, so a body that rattles on a
 *          floor does not make a sound every step.
 */
import type { App } from '../app/app';
import type { Entity, Vec3 } from '../types';
import { defineComponent } from '../ecs/component';
import { Time } from '../ecs/resource';
import type { Contact3DEvent } from '../physics3d/Physics3DModule';
import type { CollisionHitEvent } from '../physics/PhysicsTypes';
import { groundSurfaceAt } from './surface';
import { playMaterialSound } from './surfaceSound';
import { playMaterialEffect } from './surfaceEffect';

/** The fields of the `SurfaceImpact` component. @experimental */
export interface SurfaceImpactData {
    enabled: boolean;
    /** The speed, in world units a second, the body must be closing on what it struck to make an impact; slower is a touch. */
    minSpeed: number;
    /** Seconds before the same pair makes another impact. */
    cooldown: number;
    /** Play the struck material's impact sound. */
    sound: boolean;
    /** Spawn the struck material's impact effect. */
    effect: boolean;
}

/**
 * Makes this body's strikes sound and show what it strikes: the impact sound and effect of the struck thing's physical material.
 *
 * @experimental
 */
export const SurfaceImpact = defineComponent<SurfaceImpactData>('SurfaceImpact', {
    enabled: true, minSpeed: 150, cooldown: 0.12, sound: true, effect: true,
}, {
    worldUnitFields: ['minSpeed'],
    fields: {
        minSpeed: { min: 0, unit: 'wu/s', tooltip: 'How fast the body must be closing on what it struck to count as a strike; slower is a touch and is silent. In 2D, the physics world\'s own hit threshold applies as well.' },
        cooldown: { min: 0, step: 0.01, unit: 's', tooltip: 'Seconds before the same pair of bodies makes another impact, so a rattle is not a drumroll.' },
        sound: { tooltip: "Play the impact sound of the physical material that was struck." },
        effect: { tooltip: "Spawn the impact effect (a prefab) of the physical material that was struck, turned onto the surface." },
    },
});

/** A meeting of two bodies as the impacts need it, whichever physics world said it. */
interface Meeting {
    a: Entity;
    b: Entity;
    /** From `a` into `b`. */
    normal: Vec3;
    point: Vec3;
    /** How fast `a` closes on `b`; undefined where the world does not say. */
    speed: number | undefined;
}

const lastImpact = new WeakMap<App, Map<string, number>>();

/** Make the impacts the meetings call for; how many were made. */
function strike(app: App, meetings: Iterable<Meeting>): number {
    const world = app.world;
    const clock = app.hasResource(Time) ? app.getResource(Time).elapsed : 0;
    let made = 0;
    for (const m of meetings) {
        // `a` striking `b` finds the surface of `b` facing `a`, which is against the normal; `b` striking `a` is with it.
        for (const [striker, struck, sign] of [[m.a, m.b, -1], [m.b, m.a, 1]] as const) {
            if (!world.valid(striker) || !world.valid(struck) || !world.has(striker, SurfaceImpact)) continue;
            const own = world.get(striker, SurfaceImpact) as SurfaceImpactData;
            if (!own.enabled || (!own.sound && !own.effect)) continue;
            if (m.speed !== undefined && Math.abs(m.speed) < own.minSpeed) continue;
            let seen = lastImpact.get(app);
            if (!seen) lastImpact.set(app, seen = new Map());
            const key = striker < struck ? `${striker}:${struck}` : `${struck}:${striker}`;
            if (clock - (seen.get(key) ?? -Infinity) < own.cooldown) continue;
            const found = groundSurfaceAt(app, m.point.x, m.point.y, m.point.z, struck);
            if (!found) continue;
            seen.set(key, clock);
            const normal = { x: sign * m.normal.x, y: sign * m.normal.y, z: sign * m.normal.z };
            const sounded = own.sound && playMaterialSound(app, found.material, 'impact', m.point.x, m.point.y, m.point.z);
            const shown = own.effect && playMaterialEffect(app, found.material, 'impact', m.point.x, m.point.y, m.point.z, normal);
            if (sounded || shown) made++;
        }
    }
    return made;
}

/** The impacts a 3D world's new contacts call for. Called by the 3D physics step with what it just said. @internal */
export function playContactImpacts3D(app: App, contacts: readonly Contact3DEvent[]): number {
    if (contacts.length === 0) return 0;
    return strike(app, contacts.map(c => ({
        a: c.entityA, b: c.entityB, normal: { x: c.normalX, y: c.normalY, z: c.normalZ },
        point: { x: c.pointX, y: c.pointY, z: c.pointZ }, speed: c.speed,
    })));
}

/** The impacts a 2D world's hard hits call for: the hit events, which the world raises past its own speed threshold. @internal */
export function playContactImpacts2D(app: App, hits: readonly CollisionHitEvent[]): number {
    if (hits.length === 0) return 0;
    return strike(app, hits.map(h => ({
        a: h.entityA, b: h.entityB, normal: { x: h.normalX, y: h.normalY, z: 0 },
        point: { x: h.pointX, y: h.pointY, z: 0 }, speed: h.approachSpeed,
    })));
}
