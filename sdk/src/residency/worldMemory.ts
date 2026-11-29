// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    worldMemory.ts
 * @brief   What a streamed world remembers of a cell once it has gone: the state of what asked to be remembered, and what was
 *          destroyed.
 *
 * @details A cell that unloads loses its runtime state and comes back as authored. An entity carrying `RememberState` does
 *          not: as it is taken out with its cell, its game components (and its Transform) are written down under the id it was
 *          authored with, and when the cell is next brought in its document is changed before anything spawns, so it arrives as
 *          it was left, not as it was authored, and never for a frame as authored. One destroyed while its cell is in (a chest
 *          looted, a boss killed, an ore mined) is written down as gone, and its cell never brings it back.
 *
 *          Only game components are kept, the ones a project defines: the engine's own hold asset handles and runtime state a
 *          cell rebuilds on its own. Entity fields are written as authored ids, the form a document holds. `toJSON` and `read`
 *          carry the memory through a save.
 */

import type { App } from '../app/app';
import { INVALID_ENTITY, type Entity } from '../types';
import { defineComponent, getComponent, SceneOwner, type ComponentDef } from '../ecs/component';
import { mapEntityRefField } from '../ecs/entityRefField';
import { visitSerializedComponents, type SceneComponentData, type SceneData, type SceneEntityData } from '../scene/scene';
import { requireUnambiguousSceneHierarchy } from '../scene/sceneFormat';
import { canonicalComponentType } from '../scene/legacyComponents';
import { SceneManager } from '../scene/sceneManager';
import { sceneDocumentOriginOf, sceneOriginOf } from '../scene/sceneOrigins';
import { defineResource } from '../ecs/resource';
import { cloneJsonValue } from '../util/cloneJsonValue';
import type { WorldManifest } from './cells';
import { WorldStreaming } from './WorldStreamer';

/** The fields of the `RememberState` component. @experimental */
export interface RememberStateData {
    /** Whether where it stood is kept too, so something moved or carried is found where it was left. */
    keepTransform: boolean;
}

/**
 * Asks a streamed world to remember this entity across its cell unloading: its game components (and, unless told not to, its
 * Transform) come back as they were left, and if it is destroyed it stays destroyed.
 *
 * @experimental
 */
export const RememberState: ComponentDef<RememberStateData> = defineComponent<RememberStateData>(
    'RememberState', { keepTransform: true },
    { fields: { keepTransform: { tooltip: 'Keep where it stood as well, so something moved is found where it was left.' } } },
);

/** One remembered entity: what it was left as, or that it is gone. */
interface Remembered {
    gone?: true;
    components?: SceneComponentData[];
    removedComponents?: string[];
}

// String keys retain older or unknown entries verbatim for the next save.
type RememberedCells = Map<string | null, Map<number | string, Remembered>>;

// A single script component needs only its name. Allocate a list for multiple names.
type LoadedComponents = { lifetime: symbol; rows: Map<Entity, string | string[]> };
const loadedComponents = new WeakMap<WorldMemory, LoadedComponents>();

/** @internal Capture the components that actually loaded, one staged entity at a time. */
export function captureWorldMemoryComponents(app: App, scene: string | undefined): ((entity: Entity) => void) | undefined {
    if (!scene || !app.hasResource(WorldMemoryRes) || !app.hasResource(WorldStreaming)) return;
    const memory = app.getResource(WorldMemoryRes);
    const manifest = app.getResource(WorldStreaming).manifest;
    if (!manifest?.cells.some(cell => cell.name === scene)) return;
    const world = app.world;
    let loaded = loadedComponents.get(memory);
    if (loaded?.lifetime !== world.entityLifetime) {
        loadedComponents.set(memory, loaded = { lifetime: world.entityLifetime, rows: new Map() });
    }
    const rows = loaded.rows;
    return entity => {
        let names: string | string[] | undefined;
        for (const definition of world.getStoredScriptComponents(entity)) {
            if (definition.transient || definition === RememberState || definition === SceneOwner) continue;
            if (names === undefined) names = definition._name;
            else if (typeof names === 'string') names = [names, definition._name];
            else names.push(definition._name);
        }
        if (names !== undefined) rows.set(entity, names);
    };
}

/** A world's memory as a save holds it. @experimental */
export interface WorldMemoryData {
    version: 1;
    /** The persistent scene the memory is of: a save of another world is not applied to this one. */
    world: string;
    /** `cell:id` (the cell's name and the id the entity was authored with) to what is remembered of it. */
    entries: Record<string, Remembered>;
}

/** What a streamed world remembers of its cells. @experimental */
export class WorldMemory {
    private readonly saved_ = new Map<string, RememberedCells>();
    /** Authored row ids are local to the current world. */
    private readonly cellsOf_ = new Map<number, string | Set<string>>();
    private world_ = '';
    private indexed_: WorldManifest | null = null;

    constructor(private readonly app_: App, private readonly manifest_: () => WorldManifest | null) {}

    private entries_(): RememberedCells {
        const manifest = this.manifest_();
        if (manifest !== this.indexed_) {
            this.indexed_ = manifest;
            this.cellsOf_.clear();
        }
        if (manifest) this.world_ = manifest.scene;
        let entries = this.saved_.get(this.world_);
        if (!entries) this.saved_.set(this.world_, entries = new Map());
        return entries;
    }

    /** How many entities are remembered, gone ones included. */
    get size(): number {
        let count = 0;
        for (const rows of this.entries_().values()) count += rows.size;
        return count;
    }

    /** Whether the entity authored as `id` in `cell` was destroyed and stays so. */
    isGone(cell: string, id: number): boolean {
        return this.entries_().get(cell)?.get(id)?.gone === true;
    }

    /** Forget everything: a new game. */
    clear(): void {
        this.saved_.clear();
    }

    /** The memory as a save holds it. */
    toJSON(): WorldMemoryData {
        const entries: WorldMemoryData['entries'] = Object.create(null);
        for (const [cell, rows] of this.entries_()) {
            for (const [id, state] of rows) entries[cell === null ? String(id) : `${cell}:${id}`] = state;
        }
        return { version: 1, world: this.world_, entries: cloneJsonValue(entries) };
    }

    /** Take a save's memory in place of this one. Cells already in keep what they are; the next one brought in reads it. */
    read(data: WorldMemoryData): void {
        if (data?.version !== 1) throw new Error('WorldMemory: not a world memory this version reads');
        const cells: RememberedCells = new Map();
        for (const [key, state] of Object.entries(cloneJsonValue(data.entries ?? {}))) {
            const split = key.lastIndexOf(':');
            const cell = split < 0 ? null : key.slice(0, split);
            const suffix = key.slice(split + 1);
            const id = Number(suffix);
            let rows = cells.get(cell);
            if (!rows) cells.set(cell, rows = new Map());
            rows.set(cell !== null && Number.isSafeInteger(id) && String(id) === suffix ? id : suffix, state);
        }
        this.saved_.set(data.world, cells);
        if (!this.manifest_()) this.world_ = data.world;
    }

    /**
     * A cell's document, as it should be brought in: what was destroyed taken out, with everything under it, and what was
     * remembered set back to how it was left. Any other scene is handed back as it is.
     */
    adapt(sceneName: string, data: SceneData): SceneData {
        const manifest = this.manifest_();
        if (!manifest || !manifest.cells.some((c) => c.name === sceneName)) return data;
        const entries = this.entries_().get(sceneName);
        const entities = data.entities ?? [];
        let doomed: Set<number> | undefined;
        if (entries) {
            for (const entity of entities) {
                if (entries.get(entity.id)?.gone) (doomed ??= new Set()).add(entity.id);
            }
        }
        if (doomed) {
            // Validate before a deletion can hide an ambiguous authored hierarchy.
            requireUnambiguousSceneHierarchy(data);
            // The runtime attaches by parent. Older files can have stale children lists.
            const byParent = new Map<number, number[]>();
            for (const { id, parent } of entities) {
                if (parent == null) continue;
                const siblings = byParent.get(parent);
                if (siblings) siblings.push(id);
                else byParent.set(parent, [id]);
            }
            // Set iteration visits newly discovered descendants in the same pass.
            for (const id of doomed) {
                const children = byParent.get(id);
                if (children) for (const child of children) doomed.add(child);
            }
        }
        for (const entity of entities) {
            const cells = this.cellsOf_.get(entity.id);
            if (cells === undefined) this.cellsOf_.set(entity.id, sceneName);
            else if (cells instanceof Set) cells.add(sceneName);
            else if (cells !== sceneName) this.cellsOf_.set(entity.id, new Set([cells, sceneName]));
        }
        if (!entries) return data;
        const kept: SceneEntityData[] = [];
        const removed = doomed;
        for (const entity of entities) {
            if (removed?.has(entity.id)) continue;
            const state = entries.get(entity.id);
            const left = state?.components;
            const removedTypes = state?.removedComponents;
            let row = entity;
            if (left || removedTypes?.length) {
                const components = entity.components.filter((c) => {
                    if (left?.some((l) => l.type === c.type)) return false;
                    if (!removedTypes?.length) return true;
                    const type = canonicalComponentType(c.type);
                    return !removedTypes.includes(getComponent(type)?._name ?? type);
                });
                row = { ...row, components: left ? [...components, ...cloneJsonValue(left)] : components };
            }
            if (removed && entity.children?.some(id => removed.has(id))) row = { ...row, children: entity.children.filter(id => !removed.has(id)) };
            kept.push(row);
        }
        return { ...data, entities: kept };
    }

    /** Told of every entity the world destroys: a remembered one is written down as left, or as gone. */
    despawned(entity: Entity): void {
        const world = this.app_.world;
        const loaded = loadedComponents.get(this);
        const original = loaded?.lifetime === world.entityLifetime ? loaded.rows.get(entity) : undefined;
        if (original !== undefined) loaded!.rows.delete(entity);
        if (!world.has(entity, RememberState)) return;
        const id = sceneOriginOf(this.app_, entity);
        const manifest = this.manifest_();
        if (id === undefined || !manifest) return;
        const entries = this.entries_();
        const cell = this.cellOf_(entity, id);
        if (cell === null) return;
        const manager = this.app_.hasResource(SceneManager) ? this.app_.getResource(SceneManager) : null;
        const status = manager?.getSceneStatus(cell) ?? null;
        let rows = entries.get(cell);
        if (!rows) entries.set(cell, rows = new Map());
        // Destroyed while its cell is in: gone for good. Taken out with its cell: remembered as it is now.
        if (status !== null && status !== 'unloading') {
            rows.set(id, { gone: true });
            return;
        }
        const components = this.snapshot_(entity, cell, manifest);
        const previous = rows.get(id)?.removedComponents;
        if (original === undefined && !previous) {
            rows.set(id, { components });
            return;
        }
        const present = new Set<string>();
        for (const definition of world.getStoredScriptComponents(entity)) present.add(definition._name);
        const removed = new Set(previous);
        if (typeof original === 'string') {
            if (!present.has(original)) removed.add(original);
        } else if (original) {
            for (const type of original) if (!present.has(type)) removed.add(type);
        }
        for (const type of present) removed.delete(type);
        rows.set(id, removed.size ? { components, removedComponents: [...removed] } : { components });
    }

    /** The cell an entity was brought in with: the one of the cells holding its id whose scene owns it. */
    private cellOf_(entity: Entity, id: number): string | null {
        const cells = this.cellsOf_.get(id);
        if (cells === undefined) return null;
        const owner = this.app_.world.tryGet(entity, SceneOwner);
        if (typeof cells === 'string') return !owner || owner.scene === cells ? cells : null;
        if (owner) return cells.has(owner.scene) ? owner.scene : null;
        const manager = this.app_.hasResource(SceneManager) ? this.app_.getResource(SceneManager) : null;
        for (const name of cells) {
            if (manager?.getScene(name)?.entities.has(entity)) return name;
        }
        return null;
    }

    /** What is kept of an entity: its game components, its Transform if asked, entity fields as authored ids. */
    private snapshot_(entity: Entity, cell: string, manifest: WorldManifest): SceneComponentData[] {
        const world = this.app_.world;
        const keepTransform = (world.get(entity, RememberState) as RememberStateData).keepTransform !== false;
        const managed = this.app_.hasResource(SceneManager);
        const saveReference = (target: unknown): unknown => {
            if (typeof target !== 'number' || target === INVALID_ENTITY) return target;
            const handle = target as Entity;
            const id = sceneOriginOf(this.app_, handle);
            if (id === undefined) return INVALID_ENTITY;
            const document = sceneDocumentOriginOf(this.app_, handle) ?? world.tryGet(handle, SceneOwner)?.scene;
            const cells = this.cellsOf_.get(id);
            const local = cells === cell || (cells instanceof Set && cells.has(cell));
            if (document === cell || (!managed && document === undefined && local)) return id;
            // A local row wins during load. Only the published persistent ids may cross this boundary.
            if (!local && document === manifest.scene && manifest.persistentRefs.includes(id)) return id;
            return INVALID_ENTITY;
        };
        const out: SceneComponentData[] = [];
        visitSerializedComponents(world, entity, (component, def) => {
            if (component.type === 'Transform') {
                if (!keepTransform) return;
                const t = component.data as { position?: unknown; rotation?: unknown; scale?: unknown };
                out.push({ type: 'Transform', data: { position: t.position, rotation: t.rotation, scale: t.scale } });
                return;
            }
            if (def._builtin) return;
            const data = cloneJsonValue(component.data);
            for (const field of def.entityFields) {
                if (field in data) data[field] = mapEntityRefField(data[field], saveReference);
            }
            out.push({ type: component.type, data });
        });
        return out;
    }
}

/** The streamed world's memory. @experimental */
export const WorldMemoryRes = defineResource<WorldMemory>(null!, 'WorldMemory');
