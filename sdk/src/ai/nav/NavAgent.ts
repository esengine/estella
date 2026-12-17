// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavAgent.ts
 * @brief   NavAgent component — the authorable, serializable half of a
 *          pathfinding actor (tuning knobs + destination).
 *
 * The runtime path lives in the driving system, not in serialized data.
 */

import { defineComponent } from '../../ecs/component';
import type { World } from '../../ecs/world';
import type { Entity } from '../../types';

export interface NavAgentData {
    speed: number;
    /**
     * Planning routes the body around anything it would not fit through. 0 routes it as a point, the default so
     * existing projects are not re-routed.
     */
    radius: number;
    /** Stop distance from the final goal. */
    arriveRadius: number;
    /** Seconds; 0 disables periodic refresh. Target/topology changes and blocked-route recovery still replan. */
    repathInterval: number;
    /** Cleared on arrival or `stopNavAgent`. */
    hasTarget: boolean;
    targetX: number;
    targetY: number;
    targetZ: number;
    /** Set by the system the frame the agent reaches its goal. */
    arrived: boolean;
}

export const NavAgent = defineComponent<NavAgentData>('NavAgent', {
    speed: 120,
    radius: 0,
    arriveRadius: 6,
    repathInterval: 0.5,
    hasTarget: false,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    arrived: false,
}, {
    // Written at 100 units a metre, scaled to the project.
    worldUnitFields: ['speed', 'radius', 'arriveRadius'],
    fields: {
        speed: { min: 0, unit: 'px/s', category: 'Navigation' },
        radius: { min: 0, unit: 'px', category: 'Navigation' },
        arriveRadius: { min: 0, unit: 'px', category: 'Navigation' },
        repathInterval: {
            min: 0, unit: 's', category: 'Navigation',
            tooltip: 'Periodic replan cadence; 0 disables periodic refresh. Targets, obstacles and blocked-route recovery still replan.',
        },
        hasTarget: { category: 'Target' },
        targetX: { unit: 'px', category: 'Target' },
        targetY: { unit: 'px', category: 'Target' },
        targetZ: { unit: 'px', category: 'Target' },
        arrived: { category: 'Target', advanced: true },
    },
});

/** Safe to call every frame: the system replans only when the target moves or the repath timer elapses. */
export function setNavDestination(
    world: World,
    entity: Entity,
    target: { x: number; y: number; z?: number },
): void {
    if (!world.has(entity, NavAgent)) return;
    const agent = world.get(entity, NavAgent);
    agent.hasTarget = true;
    agent.targetX = target.x;
    agent.targetY = target.y;
    // A flat game names a destination in two axes; `z` then defaults to 0.
    agent.targetZ = target.z ?? 0;
    agent.arrived = false;
    world.set(entity, NavAgent, agent);
}

export function stopNavAgent(world: World, entity: Entity): void {
    if (!world.has(entity, NavAgent)) return;
    const agent = world.get(entity, NavAgent);
    agent.hasTarget = false;
    world.set(entity, NavAgent, agent);
}
