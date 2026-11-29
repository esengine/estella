// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  sceneOrigins.ts — which authored entity a live entity was loaded from.
 *
 * A resource rather than a module table, because the answer belongs to one App:
 * an editor runs its own world beside the game's, and a module-scoped map is one
 * bundle chunk away from being two maps that never meet.
 */
import type { App } from '../app/app';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import { defineResource } from '../ecs/resource';

/**
 * Per loaded entity, the id it carried in the scene document.
 *
 * Absent unless a consumer asks for it. The editor, streamed cells and authored
 * procedural zones use the document identity across entity lifetimes; games
 * without those consumers do not pay for the table.
 *
 * @experimental
 */
export const SceneOrigins = defineResource<Map<Entity, number>>(new Map(), 'SceneOrigins');

// Keep the public numeric map while remembering the document that owns each id.
const documentsByTable = new WeakMap<Map<Entity, number>, Map<Entity, string>>();
type RetiringDocument = { count: number; deferred: Set<Entity> };
const retiringByTable = new WeakMap<Map<Entity, number>, Map<string, RetiringDocument>>();

function deferOriginRemoval(retiring: ReadonlyMap<string, RetiringDocument>, document: string | undefined, entity: Entity): boolean {
    const hold = document === undefined ? undefined : retiring.get(document);
    if (!hold) return false;
    hold.deferred.add(entity);
    return true;
}

function documentTable(table: Map<Entity, number>, document: string | undefined): Map<Entity, string> | undefined {
    let documents = documentsByTable.get(table);
    if (!documents && document !== undefined) documentsByTable.set(table, documents = new Map());
    return documents;
}

/** The resource can be read as a Map, including through a reference held across a reset. */
class SceneOriginMap extends Map<Entity, number> {
    readonly #world: World;
    #lifetime: symbol;
    #prunedAt: number | undefined;

    constructor(world: World) {
        super();
        this.#world = world;
        this.#lifetime = world.entityLifetime;
    }

    private refresh_(): void {
        const lifetime = this.#world.entityLifetime;
        if (this.#lifetime !== lifetime) {
            super.clear();
            documentsByTable.delete(this);
            retiringByTable.delete(this);
            this.#lifetime = lifetime;
            this.#prunedAt = undefined;
        }
    }

    record(entityMap: ReadonlyMap<number, Entity>, document?: string): void {
        this.refresh_();
        const documents = documentTable(this, document);
        const retiring = retiringByTable.get(this);
        const forget = (entity: Entity): void => {
            if (retiring && deferOriginRemoval(retiring, documents?.get(entity), entity)) return;
            super.delete(entity);
            documents?.delete(entity);
        };
        const world = this.#world;
        const revision = world.entityRemovalRevision;
        if (this.#prunedAt !== revision) {
            const covered = world.visitEntityRemovals(this.#prunedAt, entity => {
                if (super.has(entity) && !world.valid(entity)) forget(entity);
            });
            if (!covered) {
                for (const entity of super.keys()) {
                    if (!world.valid(entity)) forget(entity);
                }
            }
            this.#prunedAt = Number.isSafeInteger(revision) ? revision : undefined;
        }
        for (const [source, entity] of entityMap) {
            // Keep accepting caller-supplied IDs and prune their dead rows on the next batch.
            if (this.#prunedAt !== undefined && !world.valid(entity)) this.#prunedAt = undefined;
            super.set(entity, source);
            if (document !== undefined) documents!.set(entity, document);
            else documents?.delete(entity);
        }
    }

    visit(entities: Iterable<Entity>, use: (entity: Entity, source: number) => void): void {
        this.refresh_();
        for (const entity of entities) {
            const source = super.get(entity);
            if (source !== undefined) use(entity, source);
        }
    }

    override get size(): number { this.refresh_(); return super.size; }
    override get(entity: Entity): number | undefined { this.refresh_(); return super.get(entity); }
    override has(entity: Entity): boolean { this.refresh_(); return super.has(entity); }
    override clear(): void { this.refresh_(); documentsByTable.delete(this); retiringByTable.delete(this); super.clear(); }
    override delete(entity: Entity): boolean { this.refresh_(); documentsByTable.get(this)?.delete(entity); return super.delete(entity); }
    override set(entity: Entity, source: number): this {
        this.refresh_();
        this.#prunedAt = undefined;
        documentsByTable.get(this)?.delete(entity);
        return super.set(entity, source);
    }
    override entries() { this.refresh_(); return super.entries(); }
    override keys() { this.refresh_(); return super.keys(); }
    override values() { this.refresh_(); return super.values(); }
    override [Symbol.iterator]() { return this.entries(); }
    override forEach(callback: (value: number, key: Entity, map: Map<Entity, number>) => void, thisArg?: unknown): void {
        this.refresh_();
        super.forEach(callback, thisArg);
    }
}

const suppliedLifetimes = new WeakMap<Map<Entity, number>, symbol>();

function originTable(app: App): Map<Entity, number> | undefined {
    if (!app.hasResource(SceneOrigins)) return undefined;
    const table = app.getResource(SceneOrigins);
    // Hosts can still explicitly supply their own map. Keep SDK records bound
    // to a population even when that map has no lifetime-aware methods.
    if (!(table instanceof SceneOriginMap)) {
        const lifetime = app.world.entityLifetime;
        const previous = suppliedLifetimes.get(table);
        if (previous !== lifetime) {
            if (previous !== undefined) {
                table.clear();
                documentsByTable.delete(table);
                retiringByTable.delete(table);
            }
            suppliedLifetimes.set(table, lifetime);
        }
    }
    return table;
}

/**
 * Start recording origins on `app`. Call before the first scene loads — what is
 * already spawned was not recorded.
 *
 * @experimental
 */
export function enableSceneOrigins(app: App): void {
    if (!app.hasResource(SceneOrigins)) app.insertResource(SceneOrigins, new SceneOriginMap(app.world));
    else originTable(app);
}

/** @experimental */
export function sceneOriginsEnabled(app: App): boolean {
    return app.hasResource(SceneOrigins);
}

/**
 * Record a scene load's document-id → entity map. No-op unless enabled.
 *
 * @experimental
 */
export function recordSceneOrigins(app: App, entityMap: ReadonlyMap<number, Entity>): void {
    recordSceneDocumentOrigins(app, entityMap);
}

/** @internal Record the document scope for references whose numeric ids can overlap. */
export function recordSceneDocumentOrigins(app: App, entityMap: ReadonlyMap<number, Entity>, document?: string): void {
    const table = originTable(app);
    if (!table) return;
    if (table instanceof SceneOriginMap) {
        table.record(entityMap, document);
        return;
    }
    const documents = documentTable(table, document);
    const retiring = retiringByTable.get(table);
    // A scene reloaded on every death would otherwise grow one dead row per
    // entity per restart, forever.
    for (const entity of table.keys()) {
        if (app.world.valid(entity) || (retiring && deferOriginRemoval(retiring, documents?.get(entity), entity))) continue;
        table.delete(entity);
    }
    if (documents) {
        for (const entity of documents.keys()) if (!table.has(entity)) documents.delete(entity);
    }
    for (const [src, entity] of entityMap) {
        table.set(entity, src);
        if (document !== undefined) documents!.set(entity, document);
        else documents?.delete(entity);
    }
}

/** @internal Retiring actors can still reference rows removed in an earlier unload frame. */
export function holdSceneDocumentOrigins(app: App, document: string): (() => void) | undefined {
    const table = originTable(app);
    if (!table) return;
    const lifetime = app.world.entityLifetime;
    let retiring = retiringByTable.get(table);
    if (!retiring) retiringByTable.set(table, retiring = new Map());
    let hold = retiring.get(document);
    if (!hold) retiring.set(document, hold = { count: 0, deferred: new Set() });
    hold.count++;
    return () => {
        if (--hold.count || app.world.entityLifetime !== lifetime || retiringByTable.get(table) !== retiring) return;
        retiring.delete(document);
        if (retiring.size === 0) retiringByTable.delete(table);
        const documents = documentsByTable.get(table);
        for (const entity of hold.deferred) {
            if (documents?.get(entity) !== document || app.world.valid(entity)) continue;
            table.delete(entity);
            documents.delete(entity);
        }
    };
}

/** @internal The context of a recorded id, including while its entity is being retired. */
export function sceneDocumentOriginOf(app: App, entity: Entity): string | undefined {
    const table = originTable(app);
    return table?.has(entity) ? documentsByTable.get(table)?.get(entity) : undefined;
}

/**
 * The document id `entity` was loaded from; undefined if the game spawned it (or
 * nothing is recording).
 *
 * @experimental
 */
export function sceneOriginOf(app: App, entity: Entity): number | undefined {
    return originTable(app)?.get(entity);
}

/** @internal Read one population's origins in a synchronous scan. */
export function visitSceneOrigins(app: App, entities: Iterable<Entity>, use: (entity: Entity, source: number) => void): void {
    const table = originTable(app);
    if (table instanceof SceneOriginMap) table.visit(entities, use);
    else if (table) {
        for (const entity of entities) {
            const source = table.get(entity);
            if (source !== undefined) use(entity, source);
        }
    }
}
