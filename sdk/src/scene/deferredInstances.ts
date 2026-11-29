// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    deferredInstances.ts
 * @brief   Which entities of a world are virtual instances not yet opened, and what each would be made from.
 *
 * Loading a scene that has virtual prefab instances (prefab/deferred.ts) makes only their roots. This is where those roots are
 * remembered: per world, by entity, so that `UIPages` (or any caller) can open one when it is wanted. A record goes with its entity:
 * once the entity is despawned there is nothing to open.
 */
import type { DeferredRecord } from '../prefab/deferred';
import type { World } from '../ecs/world';
import { INVALID_ENTITY, type Entity } from '../types';

interface RegisteredDeferred {
    entity: Entity;
    record: DeferredRecord;
    order: number;
}

const records = new WeakMap<World, { lifetime: symbol; entities: Map<Entity, RegisteredDeferred>; nextOrder: number }>();
const observedWorlds = new WeakSet<World>();
const bindings = new WeakMap<DeferredRecord, ReadonlyMap<number, Entity>>();

function recordsFor(world: World, lifetime?: symbol) {
    const state = records.get(world);
    if (!state) return undefined;
    if (state.lifetime === (lifetime ?? world.entityLifetime)) return state;
    records.delete(world);
    return undefined;
}

/** Resolved in the owning world when its scene loads, before page-local source ids can collide. */
export function deferredExternalEntities(record: DeferredRecord): ReadonlyMap<number, Entity> | undefined {
    return bindings.get(record);
}

/**
 * Whether the page was asked to make virtual instances whole (`?expand-virtual` in its address): a switch for looking at a game as
 * the editor shows it (an authoring preview, a pixel check of every page) and for ruling virtual instances in or out when something
 * is wrong. A page without an address (a test host, a device) answers no.
 */
export function expandVirtualRequested(): boolean {
    try {
        return new URLSearchParams((globalThis as { location?: { search?: string } }).location?.search ?? '').has('expand-virtual');
    } catch {
        return false;
    }
}

/** Remember the virtual instances a scene was loaded with: `entities` is the scene's id -> entity map the load answered. */
export function registerDeferredInstances(world: World, list: readonly DeferredRecord[] | undefined,
    entities: ReadonlyMap<number, Entity>, external?: ReadonlyMap<number, Entity>): void {
    if (!list || list.length === 0) return;
    const lifetime = world.entityLifetime;
    let state = recordsFor(world, lifetime);
    if (!state) records.set(world, state = { lifetime, entities: new Map(), nextOrder: 0 });
    if (!observedWorlds.has(world)) {
        observedWorlds.add(world);
        world.onDespawn(entity => records.get(world)?.entities.delete(entity));
    }
    const own = state.entities;
    for (const record of list) {
        const entity = entities.get(record.id);
        if (entity === undefined) continue;
        let local = record;
        if (record.externalIds?.length) {
            local = { ...record };
            bindings.set(local, new Map(record.externalIds.map(id => [id, entities.get(id) ?? external?.get(id) ?? INVALID_ENTITY])));
        }
        own.set(entity, { entity, record: local, order: own.get(entity)?.order ?? state.nextOrder++ });
    }
}

/** What `entity` would be made from, if it is a virtual instance. */
export function deferredRecord(world: World, entity: Entity): DeferredRecord | undefined {
    const own = recordsFor(world)?.entities;
    const record = own?.get(entity);
    if (record === undefined) return undefined;
    if (!world.valid(entity)) { own!.delete(entity); return undefined; }
    return record.record;
}

/** Every virtual instance of the world (or the given members), in registration order. */
export function deferredEntities(world: World, members?: readonly Entity[]): Entity[] {
    const own = recordsFor(world)?.entities;
    if (!own) return [];
    if (members) {
        const matches: RegisteredDeferred[] = [];
        for (const entity of members) {
            const entry = own.get(entity);
            if (!entry) continue;
            if (world.valid(entity)) matches.push(entry);
            else own.delete(entity);
        }
        return matches.sort((a, b) => a.order - b.order).map(entry => entry.entity);
    }
    const out: Entity[] = [];
    for (const entity of own.keys()) { if (world.valid(entity)) out.push(entity); else own.delete(entity); }
    return out;
}
