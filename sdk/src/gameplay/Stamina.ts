// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Stamina.ts
 * @brief   One pool a character's roll, swing and sprint all draw on.
 *
 * An action is allowed while anything is left and empties the bar at worst: refusing a roll short of its full cost
 * would leave the player staring at a bar that is nearly enough.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity } from '../types';

/** The fields of the `Stamina` component. @experimental */
export interface StaminaData {
    current: number;
    max: number;
    /** Per second. */
    regen: number;
    /** Seconds after the last spend before it starts to come back. */
    regenDelay: number;
    /** Engine-written: seconds until it starts to come back. */
    cooldown: number;
}

/**
 * Paid by a ThirdPersonController's sprint, dodge, attack and jump and a PlatformerController2D's dash. Without it
 * those actions cost nothing.
 *
 * @experimental
 */
export const Stamina: ComponentDef<StaminaData> = defineComponent<StaminaData>('Stamina', {
    current: 100,
    max: 100,
    regen: 26,
    regenDelay: 0.7,
    cooldown: 0,
}, {
    readonlyFields: ['cooldown'],
    fields: {
        current: { min: 0 },
        max: { min: 0 },
        regen: { min: 0, unit: '/s', tooltip: 'How fast the bar comes back.' },
        regenDelay: { min: 0, step: 0.05, unit: 's', tooltip: 'How long after the last spend before it starts to come back.' },
        cooldown: { advanced: true },
    },
});

/**
 * Preview the same rule as spendStamina without spending or delaying recovery.
 * Any positive remainder allows one last action. Pass null for an actor without a pool.
 * @experimental
 */
export function canSpendStamina(pool: Readonly<StaminaData> | null | undefined): boolean {
    return pool == null || pool.current > 0;
}

/**
 * False, and nothing taken, when the bar is empty: the action is refused. An entity without Stamina pays nothing and
 * is always allowed.
 *
 * @experimental
 */
export function spendStamina(world: World, entity: Entity, amount: number): boolean {
    if (!world.has(entity, Stamina)) return true;
    const pool = world.get(entity, Stamina) as StaminaData;
    if (!canSpendStamina(pool)) return false;
    if (amount <= 0) return true;
    world.update(entity, Stamina, (s: StaminaData) => {
        s.current = Math.max(0, s.current - amount);
        s.cooldown = s.regenDelay;
    });
    return true;
}

/**
 * Runs out the wait after a spend first, then refills at `regen` up to `max`.
 *
 * @experimental
 */
export function regenerateStamina(world: World, dt: number): void {
    if (dt <= 0) return;
    for (const entity of world.getEntitiesWithComponents([Stamina])) {
        const pool = world.get(entity, Stamina) as StaminaData;
        if (pool.current >= pool.max && pool.cooldown <= 0) continue;
        world.update(entity, Stamina, (s: StaminaData) => {
            const waited = Math.min(dt, Math.max(0, s.cooldown));
            s.cooldown = Math.max(0, s.cooldown - dt);
            s.current = Math.min(s.max, s.current + s.regen * (dt - waited));
        });
    }
}
