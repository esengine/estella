// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MeleeAttack.ts
 * @brief   Melee swings: animation timing, physics reach, and who may be hurt.
 *
 * An animation event, a hit and damage stay separate so combat can be re-timed, re-aimed and re-balanced apart. The
 * animator posts `hit`, physics answers what is at the animated anchor, and filtering (self, already hit,
 * damageable) lives here, not in the physics layer.
 */

import { defineComponent, type ComponentDef } from '../ecs/component';
import { Transform, type TransformData } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import type { Overlap3DHit } from '../physics3d/Physics3DQueries';
import type { AnimatorEventPayload } from '../animation/animatorEvent';
import { Health, type DamagePayload, type HealthData } from './Health';

import { COMBAT_ATTACK_START, COMBAT_HIT, COMBAT_ATTACK_END, COMBAT_ATTACK_ACTIVE } from './vocabulary';
export { COMBAT_ATTACK_START, COMBAT_HIT, COMBAT_ATTACK_END, COMBAT_ATTACK_ACTIVE, COMBAT_COMBO_WINDOW, COMBAT_INVULNERABLE } from './vocabulary';

/** The fields of the `MeleeAttack` component. @experimental */
export interface MeleeAttackData {
    /** World units. */
    radius: number;
    damage: number;
    /** 0 is every layer. */
    layers: number;
    /**
     * Usually a socket under an animated joint, so the reach follows the animation. 0 uses the attacker itself (a
     * body slam, not a sword).
     */
    anchor: Entity;
    /**
     * Seconds the whole game freezes when this swing lands. 0 = none. It freezes everything, so keep it 0 in a game
     * whose clock others share (networked).
     */
    hitStop?: number;
    enabled: boolean;
    /** Engine-written: the live swing, or 0. */
    attackId: number;
    /** Engine-written: targets the live swing has landed on. */
    hitCount: number;
}

/**
 * Add beside an `Animator` whose attack clip declares an `attack-active` window, or the `attack-start`, `hit` and
 * `attack-end` events.
 *
 * @experimental
 */
export const MeleeAttack: ComponentDef<MeleeAttackData> =
    defineComponent<MeleeAttackData>('MeleeAttack', {
        radius: 60,
        damage: 25,
        layers: 0,
        anchor: 0 as Entity,
        hitStop: 0,
        enabled: true,
        attackId: 0,
        hitCount: 0,
    }, {
    // Authored at 100 units a metre and scaled to the project (ecs/worldUnits.ts).
    worldUnitFields: ['radius'],
        entityFields: ['anchor'],
        readonlyFields: ['attackId', 'hitCount'],
        fields: {
            radius: { min: 0 },
            damage: { min: 0 },
            layers: { min: 0, max: 15, step: 1, advanced: true },
            anchor: { tooltip: 'The animated socket the swing reaches from.' },
            hitStop: { min: 0, max: 0.3, step: 0.01, unit: 's', tooltip: 'How long the game holds still when this swing lands; 0.04 to 0.08 gives a blow weight. 0 = none.' },
            attackId: { advanced: true },
            hitCount: { advanced: true },
        },
    });

// =============================================================================
// Attack instances
// =============================================================================

interface LiveAttack {
    id: number;
    hit: Set<Entity>;
    /** The animator window this swing reaches in, or 0. */
    window: number;
    /**
     * Opened by `attack-start` (or a lone `hit`), so only `attack-end` ends it; a window inside it is just the
     * stretch it sweeps.
     */
    byEvent: boolean;
    /** Anchor position at the last sweep. */
    last: { x: number; y: number; z: number } | null;
}

/**
 * Live swings, one per attacker. A swing lands on each target once; the next swing may land again. Relying on "the
 * event fires once" breaks silently with multi-frame windows, and double damage reads as a balance problem.
 */
export class MeleeAttacks {
    private readonly live_ = new Map<Entity, LiveAttack>();
    private nextId_ = 1;

    /** Ends any swing this attacker had live. */
    open(entity: Entity, window = 0): number {
        const id = this.nextId_++;
        this.live_.set(entity, { id, hit: new Set(), window, last: null, byEvent: window === 0 });
        return id;
    }

    /** 0 for no window, null when no swing is live. */
    windowOf(entity: Entity): number | null {
        return this.live_.get(entity)?.window ?? null;
    }

    openedByEvent(entity: Entity): boolean {
        return this.live_.get(entity)?.byEvent ?? false;
    }

    /**
     * Sets the window the live swing reaches in (0 stops reaching). A clip with both `attack-start` and
     * `attack-active` swings once: the window is a stretch of the event-opened swing.
     */
    adopt(entity: Entity, window: number): void {
        const attack = this.live_.get(entity);
        if (!attack) return;
        attack.window = window;
        // Each window sweeps its own path.
        attack.last = null;
    }

    /** Stores the anchor's position and returns the one from the last sweep, or null. */
    trail(entity: Entity, at: { x: number; y: number; z: number }): { x: number; y: number; z: number } | null {
        const attack = this.live_.get(entity);
        if (!attack) return null;
        const before = attack.last;
        attack.last = { x: at.x, y: at.y, z: at.z };
        return before;
    }

    close(entity: Entity): void {
        this.live_.delete(entity);
    }

    live(entity: Entity): { id: number; hits: number } | null {
        const attack = this.live_.get(entity);
        return attack ? { id: attack.id, hits: attack.hit.size } : null;
    }

    /** False when the live swing already hit `target`. */
    record(entity: Entity, target: Entity): boolean {
        const attack = this.live_.get(entity);
        if (!attack || attack.hit.has(target)) return false;
        attack.hit.add(target);
        return true;
    }

    /** Wire to world.onDespawn. */
    forget(entity: Entity): void {
        this.live_.delete(entity);
    }

    clear(): void {
        this.live_.clear();
    }
}

// =============================================================================
// Resolution
// =============================================================================

/** Narrow on purpose: `Physics3DQueries` satisfies it without combat depending on the rest of that surface. */
export interface MeleeOverlapQuery {
    overlapSphere(
        centre: { x: number; y: number; z: number }, radius: number, layerMask?: number,
    ): readonly Overlap3DHit[];
}

function anchorOf(world: World, attacker: Entity, attack: MeleeAttackData): Entity {
    const anchor = attack.anchor;
    return anchor && world.valid(anchor) && world.has(anchor, Transform) ? anchor : attacker;
}

function publish(world: World, entity: Entity, attacks: MeleeAttacks): void {
    const live = attacks.live(entity);
    world.update(entity, MeleeAttack, (data: MeleeAttackData) => {
        data.attackId = live?.id ?? 0;
        data.hitCount = live?.hits ?? 0;
    });
}

/**
 * Turns posted animation events into blows. Runs on last frame's events before this frame's animator poses, so the
 * joints still hold the pose that produced each event.
 */
export function resolveMeleeHits(
    world: World, attacks: MeleeAttacks, queries: MeleeOverlapQuery | null,
    events: Iterable<AnimatorEventPayload>,
    damage: { send(blow: DamagePayload): void },
): void {
    for (const event of events) {
        const attacker = event.entity;
        if (!world.valid(attacker) || !world.has(attacker, MeleeAttack)) continue;
        const attack = world.get(attacker, MeleeAttack) as MeleeAttackData;
        if (!attack.enabled) continue;
        // A downed attacker's swing lands on nobody; the animator may keep playing the clip.
        if (world.has(attacker, Health)
            && (world.get(attacker, Health) as HealthData).current <= 0) continue;

        if (event.name === COMBAT_ATTACK_START) {
            attacks.open(attacker);
            publish(world, attacker, attacks);
            continue;
        }
        if (event.name === COMBAT_ATTACK_END) {
            attacks.close(attacker);
            publish(world, attacker, attacks);
            continue;
        }
        if (event.name !== COMBAT_HIT) continue;

        // A clip with only `hit` still gets an instance, so dedup holds.
        if (!attacks.live(attacker)) attacks.open(attacker);

        const anchor = anchorOf(world, attacker, attack);
        // The anchor hangs off an animated joint; compose world transforms (O(1) when nothing moved).
        world.ensureTransformsComposed();
        const placement = world.get(anchor, Transform) as TransformData;
        const centre = placement.worldPosition ?? placement.position;

        for (const found of queries?.overlapSphere(centre, attack.radius, attack.layers) ?? []) {
            if (found.entity === attacker) continue;
            if (!world.valid(found.entity) || !world.has(found.entity, Health)) continue;
            if (!attacks.record(attacker, found.entity)) continue;
            damage.send({
                target: found.entity, source: attacker, amount: attack.damage,
                x: found.x, y: found.y, z: found.z,
            });
        }
        publish(world, attacker, attacks);
    }
}

// =============================================================================
// Active windows
// =============================================================================

/** Implemented by `AnimatorControllerAPI`. The id distinguishes one opening of a window from the next. */
export interface MeleeWindowSource {
    openWindow(entity: Entity, name: string): { id: number } | null;
}

/** Maximum gap between sweep spheres, as a fraction of their radius. */
const SWEEP_SPACING = 0.5;
/** Cap on spheres per frame; more means the anchor teleported. */
const SWEEP_MAX_STEPS = 32;

/**
 * Sweeps each swing with an open `attack-active` window along the line its anchor crossed since last frame, with
 * spheres at most half a radius apart, so a blade faster than its reach still hits what it passed. Like the event
 * path, it runs on the last animator update's pose and windows.
 *
 * @experimental
 */
export function sweepMeleeWindows(
    world: World, attacks: MeleeAttacks, queries: MeleeOverlapQuery | null,
    windows: MeleeWindowSource | null,
    damage: { send(blow: DamagePayload): void },
): void {
    if (!windows) return;
    for (const attacker of world.getEntitiesWithComponents([MeleeAttack])) {
        const attack = world.get(attacker, MeleeAttack) as MeleeAttackData;
        const down = world.has(attacker, Health) && (world.get(attacker, Health) as HealthData).current <= 0;
        const open = attack.enabled && !down ? windows.openWindow(attacker, COMBAT_ATTACK_ACTIVE) : null;
        const live = attacks.windowOf(attacker);
        if (!open) {
            // A window-opened swing ends with it; an event-opened one only stops reaching until `attack-end`.
            if (live !== null && live !== 0) {
                if (attacks.openedByEvent(attacker)) attacks.adopt(attacker, 0);
                else attacks.close(attacker);
                publish(world, attacker, attacks);
            }
            continue;
        }
        if (live === null || (live !== open.id && !attacks.openedByEvent(attacker))) attacks.open(attacker, open.id);
        else if (live !== open.id) attacks.adopt(attacker, open.id);

        const anchor = anchorOf(world, attacker, attack);
        world.ensureTransformsComposed();
        const placement = world.get(anchor, Transform) as TransformData;
        const now = placement.worldPosition ?? placement.position;
        const from = attacks.trail(attacker, now) ?? now;

        const dx = now.x - from.x, dy = now.y - from.y, dz = now.z - from.z;
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const spacing = Math.max(attack.radius * SWEEP_SPACING, 1e-6);
        const steps = Math.min(SWEEP_MAX_STEPS, Math.ceil(distance / spacing));
        for (let i = steps === 0 ? 0 : 1; i <= steps; i++) {
            // A swing's first frame has no path yet: one sphere at the anchor.
            const t = steps === 0 ? 1 : i / steps;
            const centre = { x: from.x + dx * t, y: from.y + dy * t, z: from.z + dz * t };
            for (const found of queries?.overlapSphere(centre, attack.radius, attack.layers) ?? []) {
                if (found.entity === attacker) continue;
                if (!world.valid(found.entity) || !world.has(found.entity, Health)) continue;
                if (!attacks.record(attacker, found.entity)) continue;
                damage.send({
                    target: found.entity, source: attacker, amount: attack.damage,
                    x: found.x, y: found.y, z: found.z,
                });
            }
        }
        publish(world, attacker, attacks);
    }
}
