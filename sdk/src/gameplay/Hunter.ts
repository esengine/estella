// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Hunter.ts
 * @brief   An enemy that hunts what it perceives, through the same chain a player uses.
 *
 * The twin of {@link ThirdPersonController}, turning perception rather than input into requests; navigation,
 * character controller, animator and MeleeAttack downstream are identical. A concrete enemy, not a framework: games
 * declare their own with the FSM and behaviour-tree runtimes.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import { Transform, type TransformData } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity, Vec3 } from '../types';
import { CharacterController3D, type CharacterController3DData } from '../physics3d/Physics3DComponents';
import { Perception, type PerceptionData } from '../ai/perception/components';
import { NavAgent, setNavDestination, stopNavAgent } from '../ai/nav/NavAgent';
import { Animator } from '../animation/Animator';
import type { AnimatorControllerAPI } from '../animation/Animator';
import { Health, type HealthData } from './Health';
import {
    facingYaw, turnToward, yawQuaternion, yawOfQuaternion,
    TPC_SPEED, TPC_GROUNDED,
} from './ThirdPersonController';
import { COMBAT_ATTACK_ACTIVE } from './vocabulary';
import { modelFront } from './modelFront';
import { MeshRenderer, Sprite, Children } from '../ecs/component';
import type { Color } from '../types';

/** Engine-written. @experimental */
export type HunterState = 'idle' | 'chase' | 'attack' | 'dead';

/**
 * The swing: windup (the tell a player reads), strike (the blow can land), recover (the opening a player punishes),
 * wait (others are swinging at the target), or none. Engine-written. @experimental
 */
export type HunterPhase = '' | 'windup' | 'strike' | 'recover' | 'wait';

/** The fields of the `Hunter` component. @experimental */
export interface HunterData {
    /** Ground-plane distance, world units. */
    attackRange: number;
    /** Seconds between swings. */
    attackInterval: number;
    /** Degrees per second. */
    rotationSpeed: number;
    /** Below this speed the animator is told it stands still. */
    idleThreshold: number;
    enabled: boolean;
    /** Engine-written {@link HunterState}. */
    state: string;
    /** Engine-written: seconds until it may swing again. */
    cooldown: number;
    /**
     * Seconds of wind-up before a swing lands. 0 lets the animation's `attack-active` window time the swing; above 0
     * the hunter times it itself, with `strike` seconds of reach after, and needs no clip.
     */
    windup?: number;
    /** Seconds a self-timed swing can land in, after the windup. */
    strike?: number;
    /** Seconds it stays committed after a swing, not turning. */
    recover?: number;
    /** Tint its meshes and sprites flush toward while winding up; `a` is the strength (0 = none). */
    telegraphColor?: Color;
    /** Max hunters winding up or striking at one target; the rest wait. 0 = any number. */
    maxAttackers?: number;
    /** Engine-written {@link HunterPhase}. */
    phase?: string;
    /** Engine-written: seconds in the current phase. */
    phaseTime?: number;
}

/**
 * Add beside `Perceiver`/`Perception`, `NavAgent`, `CharacterController3D` and an `Animator` whose graph answers
 * `attack`. Damage stays with `MeleeAttack`.
 *
 * @experimental
 */
export const Hunter: ComponentDef<HunterData> = defineComponent<HunterData>('Hunter', {
    attackRange: 110,
    attackInterval: 1.6,
    rotationSpeed: 540,
    idleThreshold: 8,
    enabled: true,
    state: 'idle',
    cooldown: 0,
    windup: 0,
    strike: 0.2,
    recover: 0.8,
    telegraphColor: { r: 1, g: 0.82, b: 0.45, a: 0 },
    maxAttackers: 0,
    phase: '',
    phaseTime: 0,
}, {
    // Authored at 100 units a metre and scaled to the project (ecs/worldUnits.ts).
    worldUnitFields: ['attackRange', 'idleThreshold'],
    readonlyFields: ['state', 'cooldown', 'phase', 'phaseTime'],
    fields: {
        attackRange: { min: 0, tooltip: 'How close it gets before it swings.' },
        attackInterval: { min: 0, unit: 's' },
        rotationSpeed: { min: 0, unit: '°/s' },
        idleThreshold: { min: 0, step: 0.05, advanced: true },
        state: { advanced: true },
        cooldown: { advanced: true, unit: 's' },
        windup: { min: 0, step: 0.05, unit: 's', tooltip: 'How long it winds up before a swing lands, the tell a player dodges by. 0 = the attack animation times it.' },
        strike: { min: 0, step: 0.05, unit: 's', tooltip: 'How long a swing it times itself can land in.' },
        recover: { min: 0, step: 0.05, unit: 's', tooltip: 'How long it stands committed after a swing, not turning: the opening a player punishes.' },
        telegraphColor: { tooltip: 'The colour it flushes while winding up; alpha is how far. 0 = no tell of its own.' },
        maxAttackers: { min: 0, step: 1, tooltip: 'At most this many hunters swing at the same target at once; the rest wait their turn. 0 = any number.' },
        phase: { advanced: true },
        phaseTime: { advanced: true, unit: 's' },
    },
});

// =============================================================================
// The decision, as a pure function
// =============================================================================

/** Everything the decision depends on, so it can be made without a world. */
export interface HunterSituation {
    alive: boolean;
    visible: boolean;
    /** In the ground plane: two capsules on one floor are never as close as their 3D distance says. */
    distance: number;
    attackRange: number;
}

/** Recomputed every frame rather than latched, so a target that steps out of reach is chased again. */
export function decideHunterState(s: HunterSituation): HunterState {
    if (!s.alive) return 'dead';
    if (!s.visible) return 'idle';
    return s.distance <= s.attackRange ? 'attack' : 'chase';
}

// =============================================================================
// The system
// =============================================================================

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

/** Navigation skips an agent with no destination, so its last velocity would keep the hunter walking. */
function halt(world: World, entity: Entity): void {
    if (!world.has(entity, CharacterController3D)) return;
    world.update(entity, CharacterController3D, (c: CharacterController3DData) => {
        c.velocity.x = 0;
        c.velocity.z = 0;
    });
}

/** A zero direction holds the current facing. */
function face(world: World, entity: Entity, wanted: Vec3, degreesPerSecond: number, dt: number): void {
    if (Math.hypot(wanted.x, wanted.z) < 1e-6 || !world.has(entity, Transform)) return;
    const to = facingYaw({ x: wanted.x, y: 0, z: wanted.z });
    world.update(entity, Transform, (t: TransformData) => {
        const front = modelFront(world, entity);
        const turned = turnToward(yawOfQuaternion(t.rotation) + front, to, degreesPerSecond, dt);
        const yaw = yawQuaternion(turned - front);
        t.rotation.w = yaw.w; t.rotation.x = yaw.x; t.rotation.y = yaw.y; t.rotation.z = yaw.z;
    });
}

/** Identifies a target by its perceived position, which every hunter sees alike this frame. */
function targetKey(sight: PerceptionData): string {
    return `${sight.targetX},${sight.targetY},${sight.targetZ}`;
}

/** Swing counts per hunter; each self-timed swing gets a fresh window id. */
const swingCounts = new WeakMap<World, Map<Entity, number>>();

/**
 * A self-timed hunter's (`windup` above 0) stand-in for a clip's `attack-active` window, while it strikes. Null
 * otherwise and for animation-timed hunters.
 *
 * @experimental
 */
export function hunterStrikeWindow(world: World, entity: Entity): { id: number } | null {
    if (!world.has(entity, Hunter)) return null;
    const h = world.get(entity, Hunter) as HunterData;
    if (!((h.windup ?? 0) > 0) || h.phase !== 'strike') return null;
    return { id: swingCounts.get(world)?.get(entity) ?? 1 };
}

/** Original colours a telegraph replaced, restored when the windup ends. */
const flushed = new WeakMap<World, Map<Entity, Color>>();

/** Mesh and sprite entities at or up to four levels under @p entity. */
function drawnParts(world: World, entity: Entity, out: Entity[] = [], depth = 0): Entity[] {
    if (world.has(entity, MeshRenderer) || world.has(entity, Sprite)) out.push(entity);
    if (depth < 4 && world.has(entity, Children)) {
        for (const child of (world.get(entity, Children) as { entities: Entity[] }).entities) drawnParts(world, child, out, depth + 1);
    }
    return out;
}

/**
 * Tints a winding-up hunter toward `telegraphColor` over the windup, and restores its colours after. Exported for
 * tests. @internal
 */
export function telegraph(world: World, entity: Entity, data: HunterData, phase: string, phaseTime: number): void {
    const tint = data.telegraphColor;
    const strength = tint && tint.a > 0 && phase === 'windup'
        ? tint.a * ((data.windup ?? 0) > 0 ? Math.min(1, phaseTime / (data.windup ?? 1)) : 1)
        : 0;
    let saved = flushed.get(world);
    if (strength <= 0 && !saved?.size) return;
    if (!saved) { saved = new Map(); flushed.set(world, saved); }
    for (const part of drawnParts(world, entity)) {
        const component = world.has(part, MeshRenderer) ? MeshRenderer : Sprite;
        const colour = (world.get(part, component) as { color: Color }).color;
        if (strength <= 0) {
            const base = saved.get(part);
            if (!base) continue;
            world.update(part, component, (c: { color: Color }) => { c.color = { ...base }; });
            saved.delete(part);
            continue;
        }
        if (!saved.has(part)) saved.set(part, { ...colour });
        const base = saved.get(part)!;
        world.update(part, component, (c: { color: Color }) => {
            c.color = {
                r: base.r + (tint!.r - base.r) * strength,
                g: base.g + (tint!.g - base.g) * strength,
                b: base.b + (tint!.b - base.b) * strength,
                a: base.a,
            };
        });
    }
}

/**
 * Call when a blow breaks @p entity's poise: its current swing is lost and the next waits a full `attackInterval`.
 * The animator's `stagger` comes from the damage system.
 *
 * @experimental
 */
export function staggerHunter(world: World, entity: Entity): void {
    if (!world.has(entity, Hunter)) return;
    world.update(entity, Hunter, (h: HunterData) => {
        h.cooldown = Math.max(h.cooldown, h.attackInterval);
        h.phase = '';
        h.phaseTime = 0;
    });
}

/**
 * Runs after perception and before navigation, so a destination is planned the frame it is chosen. It moves
 * nothing; the animator hears the character controller's real speed.
 */
export function huntTargets(
    world: World, animator: AnimatorControllerAPI | null, attackTrigger: string, dt: number,
    windows: { openWindow(entity: Entity, name: string): { id: number } | null } | null = null,
): void {
    // Count swings already under way per target before anyone decides.
    const swinging = new Map<string, number>();
    for (const entity of world.getEntitiesWithComponents([Hunter, Perception])) {
        const h = world.get(entity, Hunter) as HunterData;
        if (h.phase !== 'windup' && h.phase !== 'strike') continue;
        const key = targetKey(world.get(entity, Perception) as PerceptionData);
        swinging.set(key, (swinging.get(key) ?? 0) + 1);
    }
    for (const entity of world.getEntitiesWithComponents([Hunter, Perception, Transform])) {
        const data = world.get(entity, Hunter) as HunterData;
        if (!data.enabled) continue;

        const sight = world.get(entity, Perception) as PerceptionData;
        const here = (world.get(entity, Transform) as TransformData).position;
        const alive = !world.has(entity, Health)
            || (world.get(entity, Health) as HealthData).current > 0;
        const state = decideHunterState({
            alive,
            visible: sight.visible,
            distance: Math.hypot(sight.targetX - here.x, sight.targetZ - here.z),
            attackRange: data.attackRange,
        });

        // A swing under way is committed: no chasing a target that stepped away.
        let phase = (data.phase ?? '') as HunterPhase;
        let phaseTime = (data.phaseTime ?? 0) + dt;
        const committed = phase === 'windup' || phase === 'strike' || phase === 'recover';
        if (state === 'chase' && !committed && world.has(entity, NavAgent)) {
            setNavDestination(world, entity, {
                x: sight.targetX, y: sight.targetY, z: sight.targetZ,
            });
        } else {
            if (world.has(entity, NavAgent)) stopNavAgent(world, entity);
            halt(world, entity);
        }

        let cooldown = Math.max(0, data.cooldown - dt);
        const timed = (data.windup ?? 0) > 0;
        const next = (to: HunterPhase): void => { phase = to; phaseTime = 0; };
        // Tolerance: phase time is summed step by step.
        const over = (seconds: number | undefined): boolean => phaseTime >= (seconds ?? 0) - 1e-6;
        if (state === 'dead') next('');
        else if (timed) {
            if (phase === 'windup' && over(data.windup)) next('strike');
            else if (phase === 'strike' && over(data.strike)) next('recover');
            else if (phase === 'recover' && over(data.recover)) next('');
        } else {
            // The clip times it: windup until attack-active opens, strike while it stays open.
            const open = windows?.openWindow(entity, COMBAT_ATTACK_ACTIVE) ?? null;
            if (phase === 'windup' && open) next('strike');
            else if (phase === 'windup' && cooldown <= 0) next('');
            else if (phase === 'strike' && !open) next('recover');
            else if (phase === 'recover' && over(data.recover)) next('');
        }

        if (state !== 'attack' && phase === 'wait') next('');
        if (state === 'attack' && cooldown <= 0 && (phase === '' || phase === 'wait')) {
            const key = targetKey(sight);
            const limit = data.maxAttackers ?? 0;
            const canSwing = timed || (animator !== null && world.has(entity, Animator));
            if (limit > 0 && (swinging.get(key) ?? 0) >= limit) {
                if (phase !== 'wait') next('wait');
            } else if (canSwing) {
                // A trigger, not a clip: the animator graph decides whether there is a swing, as for a player.
                if (animator && world.has(entity, Animator)) animator.setTrigger(entity, attackTrigger);
                cooldown = data.attackInterval;
                next('windup');
                let counts = swingCounts.get(world);
                if (!counts) { counts = new Map(); swingCounts.set(world, counts); }
                counts.set(entity, (counts.get(entity) ?? 0) + 1);
                swinging.set(key, (swinging.get(key) ?? 0) + 1);
            }
        }

        const character = world.has(entity, CharacterController3D)
            ? world.get(entity, CharacterController3D) as CharacterController3DData : null;
        const moved = character?.realVelocity ?? ZERO;
        const speed = Math.hypot(moved.x, moved.z);
        if (animator && world.has(entity, Animator)) {
            animator.setFloat(entity, TPC_SPEED,
                              state === 'dead' || speed < data.idleThreshold ? 0 : speed);
            animator.setBool(entity, TPC_GROUNDED, character?.isOnFloor ?? true);
        }

        // Face the motion while chasing but the target while attacking: a swing aimed along leftover drift misses.
        if (state === 'chase' && speed >= data.idleThreshold) {
            face(world, entity, { x: moved.x, y: 0, z: moved.z }, data.rotationSpeed, dt);
        } else if (state === 'attack' && phase !== 'strike' && phase !== 'recover') {
            // Track only during windup: a blow that turned with the player could not be sidestepped.
            face(world, entity, { x: sight.dirX, y: 0, z: sight.dirZ }, data.rotationSpeed, dt);
        }

        telegraph(world, entity, data, phase, phaseTime);
        world.update(entity, Hunter, (h: HunterData) => {
            h.state = state;
            h.cooldown = cooldown;
            h.phase = phase;
            h.phaseTime = phaseTime;
        });
    }
}
