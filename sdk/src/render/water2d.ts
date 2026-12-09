// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    water2d.ts
 * @brief   Water2D: a sprite of a 2D water material whose surface ripples where a body breaks it.
 *
 * The ripples are the material's eight `u_ripple` slots, each (x, start time, height, y): a splash takes the slot that started
 * longest ago. Side-on water (Water 2D) ripples where a body crosses its surface line; top-down water (Water 2D Top, told by
 * its `u_shoreWidth`) rings where a body comes into it and in a wake behind one moving through it. A water entity draws
 * with an instance of its material of its own, made the first time it is seen in play.
 */
import type { App } from '../app/app';
import type { Entity } from '../types';
import { defineComponent, getComponent, Sprite, Transform, type SpriteData, type TransformData } from '../ecs/component';
import { defineResource, Time } from '../ecs/resource';
import { defineSystem, Schedule } from '../ecs/system';
import { Query, Mut } from '../ecs/query';
import { isEditor, isPlayMode } from '../ecs/env';
import { Material } from './material';
import { WATER_2D_RIPPLES } from './water2dShader';

/** @experimental */
export interface Water2DData {
    /** A body (RigidBody2D) that crosses the surface makes a ripple there, as high as it was fast. */
    splashOnEnter: boolean;
    /** World units of ripple per 100 world units a second of a body's speed across the surface. */
    splashStrength: number;
    /** The tallest ripple a body can make, in world units. */
    maxSplash: number;
    /** Top-down water: seconds between the rings a body moving through it leaves behind, half as high as a splash; 0 for none. */
    wakeEvery: number;
    enabled: boolean;
}

/**
 * A side-on water body: the entity's Sprite draws with the Water 2D material, and this makes its surface ripple where
 * a body crosses it. A script asks for a ripple of its own through {@link Water2DSplashes}.
 *
 * @experimental
 */
export const Water2D = defineComponent<Water2DData>('Water2D', {
    splashOnEnter: true,
    splashStrength: 4,
    maxSplash: 24,
    wakeEvery: 0.3,
    enabled: true,
}, {
    fields: {
        splashOnEnter: { tooltip: 'A RigidBody2D that crosses the surface makes a ripple there, as high as it was fast.' },
        splashStrength: { min: 0, step: 0.1, tooltip: 'World units of ripple per 100 world units a second of a body\'s speed across the surface.' },
        maxSplash: { min: 0, step: 1, tooltip: 'The tallest ripple a body can make, in world units.' },
        wakeEvery: { min: 0, step: 0.05, tooltip: 'Top-down water: seconds between the rings a body moving through it leaves behind; 0 for none.' },
    },
});

/** A ripple slot as the shader reads it. */
export interface RippleSlot { x: number; y: number; z: number; w: number }

/** The ripple names a Water 2D material declares. */
export const WATER_2D_RIPPLE_UNIFORMS: readonly string[] = Array.from({ length: WATER_2D_RIPPLES }, (_, i) => `u_ripple${i}`);

/** Which slot a new ripple takes: an unused one, else the one that started longest ago. */
export function rippleSlotFor(slots: readonly RippleSlot[]): number {
    let pick = 0;
    for (let i = 0; i < slots.length; i++) {
        if (slots[i]!.z === 0) return i;
        if (slots[i]!.y < slots[pick]!.y) pick = i;
    }
    return pick;
}

/** The world line a sprite's surface rests on, and the span it covers, from its transform, size, pivot and headroom. */
export function waterRest(transform: TransformData, sprite: SpriteData, headroom: number): { y: number; left: number; right: number } {
    const p = transform.worldPosition;
    const s = transform.worldScale;
    const width = sprite.size.x * Math.abs(s.x);
    const height = sprite.size.y * Math.abs(s.y);
    const left = p.x - sprite.pivot.x * width;
    return { y: p.y + (1 - sprite.pivot.y) * height - headroom, left, right: left + width };
}

/** The rectangle a sprite covers in the world, from its transform, size and pivot (its rotation left out). */
export function waterBounds(transform: TransformData, sprite: SpriteData): { left: number; right: number; bottom: number; top: number } {
    const p = transform.worldPosition;
    const s = transform.worldScale;
    const width = sprite.size.x * Math.abs(s.x);
    const height = sprite.size.y * Math.abs(s.y);
    const left = p.x - sprite.pivot.x * width;
    const bottom = p.y - sprite.pivot.y * height;
    return { left, right: left + width, bottom, top: bottom + height };
}

/** How high the ripple a body makes is, from how fast it crosses (world units a second). */
export function splashHeight(water: Water2DData, speed: number): number {
    return Math.min(Math.abs(speed) * water.splashStrength / 100, water.maxSplash);
}

interface WaterState {
    material: number;
    slots: RippleSlot[];
    topDown: boolean;
}

/**
 * Ripples asked for by scripts, made on the next update: `splash(water, x, height, y)` starts one at world x (and y, which
 * top-down water rings from and side-on water leaves out).
 *
 * @experimental
 */
export class Water2DSplashQueue {
    readonly pending: { water: Entity; x: number; height: number; y: number }[] = [];
    splash(water: Entity, x: number, height: number, y = 0): void {
        this.pending.push({ water, x, height, y });
    }
}

/** @experimental */
export const Water2DSplashes = defineResource<Water2DSplashQueue>(new Water2DSplashQueue(), 'Water2DSplashes');

export function installWater2D(app: App): () => void {
    if (!app.hasResource(Water2DSplashes)) app.insertResource(Water2DSplashes, new Water2DSplashQueue());
    const states = new Map<Entity, WaterState>();
    const last = new Map<Entity, { x: number; y: number }>();
    const lastWake = new Map<Entity, number>();

    const stateOf = (entity: Entity, sprite: SpriteData): WaterState | null => {
        let state = states.get(entity);
        if (state && sprite.material === state.material) return state;
        if (!sprite.material || Material.getUniform(sprite.material, WATER_2D_RIPPLE_UNIFORMS[0]!) === undefined) return null;
        // Its own instance, so two pools of one material do not ripple together.
        const material = state ? sprite.material : Material.createInstance(sprite.material);
        sprite.material = material;
        state = {
            material,
            slots: WATER_2D_RIPPLE_UNIFORMS.map(() => ({ x: 0, y: -1000, z: 0, w: 0 })),
            topDown: Material.getUniform(material, 'u_shoreWidth') !== undefined,
        };
        states.set(entity, state);
        return state;
    };
    const ripple = (state: WaterState, x: number, height: number, now: number, y = 0): void => {
        if (!(height > 0)) return;
        const i = rippleSlotFor(state.slots);
        state.slots[i] = { x, y: now, z: height, w: y };
        Material.setUniform(state.material, WATER_2D_RIPPLE_UNIFORMS[i]!, state.slots[i]!);
    };

    // Bodies come from the physics module when it is in the build; without it water only ripples when asked.
    const body = getComponent('RigidBody2D');
    const system = defineSystem(
        [Query(Water2D, Mut(Sprite), Transform), Query(body ?? Water2D, Transform)],
        (waters: Iterable<[Entity, Water2DData, SpriteData, TransformData]>, found: Iterable<[Entity, unknown, TransformData]>) => {
            const bodies = body ? found : [];
            if (isEditor() && !isPlayMode()) return;
            const now = app.getResource(Time).elapsed;
            const queue = app.getResource(Water2DSplashes);
            const moves: { body: Entity; x0: number; y0: number; x: number; y: number; speedY: number; speed: number }[] = [];
            const dt = Math.max(app.getResource(Time).delta, 1e-4);
            const seen = new Set<Entity>();
            for (const [body, , transform] of bodies) {
                const p = transform.worldPosition;
                const before = last.get(body);
                last.set(body, { x: p.x, y: p.y });
                seen.add(body);
                if (before === undefined || (before.x === p.x && before.y === p.y)) continue;
                moves.push({ body, x0: before.x, y0: before.y, x: p.x, y: p.y, speedY: (p.y - before.y) / dt,
                    speed: Math.hypot(p.x - before.x, p.y - before.y) / dt });
            }
            for (const body of last.keys()) if (!seen.has(body)) { last.delete(body); lastWake.delete(body); }

            const live = new Set<Entity>();
            for (const [entity, water, sprite, transform] of waters) {
                if (!water.enabled) continue;
                const state = stateOf(entity, sprite);
                if (!state) continue;
                live.add(entity);
                if (state.topDown) {
                    const b = waterBounds(transform, sprite);
                    const inside = (x: number, y: number) => x >= b.left && x <= b.right && y >= b.bottom && y <= b.top;
                    for (const m of moves) {
                        if (!inside(m.x, m.y)) continue;
                        if (!inside(m.x0, m.y0)) {
                            if (water.splashOnEnter) ripple(state, m.x, splashHeight(water, m.speed), now, m.y);
                            lastWake.set(m.body, now);
                        } else if (water.wakeEvery > 0 && now - (lastWake.get(m.body) ?? -Infinity) >= water.wakeEvery) {
                            ripple(state, m.x, splashHeight(water, m.speed) * 0.5, now, m.y);
                            lastWake.set(m.body, now);
                        }
                    }
                } else if (water.splashOnEnter) {
                    const headroom = Number(Material.getUniform(state.material, 'u_headroom') ?? 16);
                    const rest = waterRest(transform, sprite, headroom);
                    for (const m of moves) {
                        if (m.x < rest.left || m.x > rest.right) continue;
                        if ((m.y0 - rest.y) * (m.y - rest.y) > 0) continue;
                        ripple(state, m.x, splashHeight(water, m.speedY), now);
                    }
                }
                for (const ask of queue.pending) if (ask.water === entity) ripple(state, ask.x, ask.height, now, ask.y);
            }
            queue.pending.length = 0;
            for (const entity of states.keys()) if (!live.has(entity)) states.delete(entity);
        },
        { name: 'Water2DSystem' },
    );
    app.addSystemToSchedule(Schedule.PostUpdate, system, { activeWhen: [Water2D] });
    return () => { states.clear(); last.clear(); lastWake.clear(); };
}
