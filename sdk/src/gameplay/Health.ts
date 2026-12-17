// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Health.ts
 * @brief   What a blow is, and the one place it lands.
 *
 * Blows travel as requests on the {@link Damage} bus. Only applyDamage and restoreToFull change `Health.current`, so armour,
 * shields and invulnerability have one seam to sit in. The bus is double buffered: a blow lands the frame after it
 * is sent.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import { defineEvent, type EventDef } from '../ecs/event';
import type { World } from '../ecs/world';
import type { Entity } from '../types';

/** The fields of the `Health` component. @experimental */
export interface HealthData {
    current: number;
    max: number;
    /** Seconds after a blow lands during which no other does. 0 = none. */
    graceTime?: number;
    /**
     * Damage within `poiseRecovery` seconds before a blow staggers it: the animator gets `stagger` and a Hunter loses
     * its wind-up. 0 = never staggers.
     */
    poise?: number;
    /** Seconds a full poise takes to come back after the last blow. */
    poiseRecovery?: number;
    /** Engine-written: remaining grace seconds. */
    invulnerable?: number;
    /** Engine-written: damage taken toward a stagger, falling back to 0 over `poiseRecovery`. */
    stagger?: number;
}

/**
 * Presence is what makes an entity damageable: a combat query finds every collider, the floor included.
 *
 * @experimental
 */
export const Health: ComponentDef<HealthData> = defineComponent<HealthData>('Health', {
    current: 100,
    max: 100,
    graceTime: 0,
    poise: 0,
    poiseRecovery: 2,
    invulnerable: 0,
    stagger: 0,
}, {
    readonlyFields: ['invulnerable', 'stagger'],
    fields: {
        current: { min: 0 },
        max: { min: 0 },
        graceTime: { min: 0, step: 0.05, unit: 's', tooltip: 'After a blow lands, how long no other does. 0 = none.' },
        poise: { min: 0, tooltip: 'Damage it takes, all within the recovery time, before a blow staggers it. 0 = never staggers.' },
        poiseRecovery: { min: 0, step: 0.1, unit: 's', advanced: true, tooltip: 'How long a full poise takes to come back after the last blow.' },
        invulnerable: { advanced: true },
        stagger: { advanced: true },
    },
});

/** @experimental */
export interface DamageOutcome {
    landed: DamagePayload[];
    staggered: Entity[];
}

/**
 * One blow. It carries the hit point because presentation cannot recover it: by the time a spark is drawn, the
 * swing has moved on.
 *
 * @experimental
 */
export interface DamagePayload {
    target: Entity;
    source: Entity;
    amount: number;
    x: number;
    y: number;
    z: number;
}

/**
 * Send to deal damage; read to react to one (a spark, a sound, a hit reaction).
 *
 * @experimental
 */
export const Damage: EventDef<DamagePayload> = defineEvent<DamagePayload>('Damage', {
    target: 0 as Entity, source: 0 as Entity, amount: 0, x: 0, y: 0, z: 0,
});

/**
 * Restores `current` to `max`. A respawn calls this rather than writing the field, so `Health` keeps one author.
 *
 * @experimental
 */
export function restoreToFull(world: World, entity: Entity): void {
    if (!world.valid(entity) || !world.has(entity, Health)) return;
    world.update(entity, Health, (h: HealthData) => { h.current = h.max; });
}

/** The only place damage reaches `Health`. A blow at an entity without Health, or already down, is skipped. */
export function applyDamage(
    world: World, blows: Iterable<DamagePayload>, shielded: ((entity: Entity) => boolean) | null = null,
): DamageOutcome {
    const outcome: DamageOutcome = { landed: [], staggered: [] };
    for (const blow of blows) {
        if (!world.valid(blow.target) || !world.has(blow.target, Health)) continue;
        const health = world.get(blow.target, Health) as HealthData;
        if (health.current <= 0) continue;
        // In the grace after a hit, or in frames its animation declares invulnerable (a dodge).
        if ((health.invulnerable ?? 0) > 0 || shielded?.(blow.target)) continue;
        let staggered = false;
        world.update(blow.target, Health, (h: HealthData) => {
            h.current = Math.max(0, h.current - blow.amount);
            if ((h.graceTime ?? 0) > 0) h.invulnerable = h.graceTime;
            const poise = h.poise ?? 0;
            if (poise > 0 && h.current > 0) {
                h.stagger = (h.stagger ?? 0) + blow.amount;
                if (h.stagger >= poise) { h.stagger = 0; staggered = true; }
            }
        });
        outcome.landed.push(blow);
        if (staggered) outcome.staggered.push(blow.target);
    }
    return outcome;
}

/**
 * Runs down the grace after a hit and recovers poise.
 *
 * @experimental
 */
export function tickHealth(world: World, dt: number): void {
    if (dt <= 0) return;
    for (const entity of world.getEntitiesWithComponents([Health])) {
        const health = world.get(entity, Health) as HealthData;
        if (!((health.invulnerable ?? 0) > 0) && !((health.stagger ?? 0) > 0)) continue;
        world.update(entity, Health, (h: HealthData) => {
            h.invulnerable = Math.max(0, (h.invulnerable ?? 0) - dt);
            const recovery = h.poiseRecovery ?? 0;
            h.stagger = recovery > 0 ? Math.max(0, (h.stagger ?? 0) - (h.poise ?? 0) * dt / recovery) : 0;
        });
    }
}
