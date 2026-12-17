// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    behavior.ts
 * @brief   defineBehavior — per-entity scripted behavior, compiled to one ECS system.
 *
 * A behavior is a `defineComponent` (its `state`, tunable per entity in the editor)
 * plus a system that drives `start` / `update` / `destroy` for every entity carrying
 * it. There is no second runtime: it desugars onto ordinary ECS systems.
 */
import type { Entity } from './types';
import {
    defineComponent,
    type AnyComponentDef,
    type ComponentData,
    type ComponentDef,
    type ComponentMetadata,
} from './ecs/component';
import { Schedule, defineSystem, addSystemToSchedule, GetWorld, type SystemTouches } from './ecs/system';
import { Query, Mut } from './ecs/query';
import { Res, Time, type TimeData } from './ecs/resource';
import { Commands, type CommandsInstance } from './ecs/commands';
import { Input, type InputState } from './input/input';
import type { World } from './ecs/world';

/**
 * The per-entity handle passed to a behavior's lifecycle hooks. The object is
 * reused across entities and frames: do not retain it past the hook call.
 */
export interface BehaviorContext<S extends object> {
    readonly entity: Entity;
    /** This behavior's own component data; mutations persist. */
    readonly self: S;
    readonly time: TimeData;
    readonly input: InputState;
    /** Deferred structural ops, safe mid-iteration. */
    readonly commands: CommandsInstance;
    readonly world: World;
    /**
     * Read another component on this entity. A script component is the stored object, so mutating it sticks; an
     * engine component (Transform, Sprite, anything C++-backed) is a copy out of the wasm heap, so change it and hand
     * it back through {@link set}.
     */
    get<C extends AnyComponentDef>(component: C): ComponentData<C>;
    /** Write another component on THIS entity — how an engine component is changed. */
    set<C extends AnyComponentDef>(component: C, data: ComponentData<C>): void;
    has(component: AnyComponentDef): boolean;
}

export interface BehaviorDef<S extends object> {
    /** Per-entity state, becomes a `defineComponent`. */
    state?: S;
    /** Defaults to `Schedule.Update`. */
    schedule?: Schedule;
    /** Field metadata for `state`, forwarded to the component. */
    metadata?: ComponentMetadata;
    /**
     * The components this behaviour reaches for through `ctx.get`/`ctx.set`, by
     * name — its own state component is already declared. Undeclared, the
     * schedule assumes anything, and this conflicts with every other system.
     */
    touches?: SystemTouches;
    /** Runs the frame the component first appears on an entity. */
    start?(ctx: BehaviorContext<S>): void;
    /** `dt` is `ctx.time.delta`. */
    update?(ctx: BehaviorContext<S>, dt: number): void;
    /** Runs once when the component is removed OR the entity is despawned. */
    destroy?(ctx: BehaviorContext<S>): void;
}

interface MutableContext<S extends object> {
    entity: Entity;
    self: S;
    time: TimeData;
    input: InputState;
    commands: CommandsInstance;
    world: World;
    get<C extends AnyComponentDef>(component: C): ComponentData<C>;
    set<C extends AnyComponentDef>(component: C, data: ComponentData<C>): void;
    has(component: AnyComponentDef): boolean;
}

/**
 * Define a per-entity behavior. Returns the backing {@link ComponentDef} and registers the lifecycle system as a side
 * effect. In `update(ctx, dt)`, `ctx.get(Transform)` is a copy: change it, then `ctx.set(Transform, t)`.
 */
export function defineBehavior<S extends object>(name: string, def: BehaviorDef<S>): ComponentDef<S> {
    const Comp = defineComponent<S>(name, (def.state ?? ({} as S)), def.metadata);
    const schedule = def.schedule ?? Schedule.Update;

    // Presence-diffed against the live query, not tick-based removal detection,
    // which misses a same-tick removal when this runs before the despawner.
    // `started` is rebuilt on hot reload, so a reload re-runs `start`.
    const started = new Set<Entity>();
    const seen = new Set<Entity>();
    const lastData = def.destroy ? new Map<Entity, S>() : null;
    const gone: Entity[] = [];

    // Methods close over `ctx`, not `this`, so they survive destructuring.
    const ctx: MutableContext<S> = {
        entity: 0 as Entity,
        self: null as unknown as S,
        time: null as unknown as TimeData,
        input: null as unknown as InputState,
        commands: null as unknown as CommandsInstance,
        world: null as unknown as World,
        get(component) { return ctx.world.get(ctx.entity, component); },
        set(component, data) { ctx.world.set(ctx.entity, component, data); },
        has(component) { return ctx.world.has(ctx.entity, component); },
    };

    const { start, update, destroy } = def;

    const system = defineSystem(
        [Query(Mut(Comp)), Res(Time), Res(Input), Commands(), GetWorld()],
        (q, time, input, commands, world) => {
            ctx.time = time;
            ctx.input = input;
            ctx.commands = commands;
            ctx.world = world;
            seen.clear();

            for (const [entity, data] of q) {
                const self = data as unknown as S;
                seen.add(entity);
                ctx.entity = entity;
                ctx.self = self;
                if (!started.has(entity)) {
                    started.add(entity);
                    start?.(ctx);
                }
                update?.(ctx, time.delta);
                lastData?.set(entity, self);
            }

            if (destroy) {
                gone.length = 0;
                for (const e of started) if (!seen.has(e)) gone.push(e);
                for (const e of gone) {
                    started.delete(e);
                    ctx.entity = e;
                    ctx.self = (lastData?.get(e) ?? ({} as S));
                    destroy(ctx);
                    lastData?.delete(e);
                }
            }
        },
        {
            name: `Behavior:${name}`,
            // Opaque on purpose: the schedule must not read silence from project
            // code as touching nothing.
            touches: def.touches ?? { opaque: true },
        },
    );

    addSystemToSchedule(schedule, system);
    return Comp;
}
