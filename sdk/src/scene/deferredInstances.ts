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

const records = new WeakMap<World, { lifetime: symbol; entities: Map<Entity, DeferredRecord> }>();
const bindings = new WeakMap<DeferredRecord, ReadonlyMap<number, Entity>>();

function recordsFor(world: World, lifetime?: symbol): Map<Entity, DeferredRecord> | undefined {
    const state = records.get(world);
    if (!state) return undefined;
    if (state.lifetime === (lifetime ?? world.entityLifetime)) return state.entities;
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
    let own = recordsFor(world, lifetime);
    if (!own) records.set(world, { lifetime, entities: own = new Map() });
    for (const record of list) {
        const entity = entities.get(record.id);
        if (entity === undefined) continue;
        if (!record.externalIds?.length) {
            own.set(entity, record);
            continue;
        }
        const local = { ...record };
        bindings.set(local, new Map(record.externalIds.map(id => [id, entities.get(id) ?? external?.get(id) ?? INVALID_ENTITY])));
        own.set(entity, local);
    }
}

/** What `entity` would be made from, if it is a virtual instance. */
export function deferredRecord(world: World, entity: Entity): DeferredRecord | undefined {
    const own = recordsFor(world);
    const record = own?.get(entity);
    if (record === undefined) return undefined;
    if (!world.valid(entity)) { own!.delete(entity); return undefined; }
    return record;
}

/** Every virtual instance of the world, in the order they were registered. */
export function deferredEntities(world: World): Entity[] {
    const own = recordsFor(world);
    if (!own) return [];
    const out: Entity[] = [];
    for (const entity of [...own.keys()]) { if (world.valid(entity)) out.push(entity); else own.delete(entity); }
    return out;
}
