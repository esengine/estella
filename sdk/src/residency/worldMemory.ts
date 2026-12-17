// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    worldMemory.ts
 * @brief   What a streamed world remembers of unloaded cells: remembered entities' state, and what was destroyed.
 *
 * A remembered entity's state is patched into the cell document before anything spawns, so it never appears as
 * authored for a frame. Only project-defined components are kept; built-ins hold asset handles and runtime state
 * the cell rebuilds itself. Entity fields are stored as authored ids.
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
    /** Also keep the Transform, so something moved is found where it was left. */
    keepTransform: boolean;
}

/**
 * Its game components (and Transform) survive its cell unloading, and if destroyed while the cell is in (a chest
 * looted, a boss killed) it stays destroyed.
 *
 * @experimental
 */
export const RememberState: ComponentDef<RememberStateData> = defineComponent<RememberStateData>(
    'RememberState', { keepTransform: true },
    { fields: { keepTransform: { tooltip: 'Keep where it stood as well, so something moved is found where it was left.' } } },
);

interface Remembered {
    gone?: true;
    components?: SceneComponentData[];
    removedComponents?: string[];
}

// String keys keep unknown entries verbatim for the next save.
type RememberedCells = Map<string | null, Map<number | string, Remembered>>;

// One name as a string, several as an array, to avoid allocating in the common case.
type LoadedComponents = { lifetime: symbol; rows: Map<Entity, string | string[]> };
const loadedComponents = new WeakMap<WorldMemory, LoadedComponents>();

/** @internal Records which script components each staged entity actually loaded with. */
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

/** The save format. @experimental */
export interface WorldMemoryData {
    version: 1;
    /** The persistent scene; a save of another world is not applied. */
    world: string;
    /** Keyed `cell:authoredId`. */
    entries: Record<string, Remembered>;
}

/** `toJSON` and `read` carry the memory through a save. @experimental */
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

    /** Includes gone entities. */
    get size(): number {
        let count = 0;
        for (const rows of this.entries_().values()) count += rows.size;
        return count;
    }

    isGone(cell: string, id: number): boolean {
        return this.entries_().get(cell)?.get(id)?.gone === true;
    }

    /** For a new game. */
    clear(): void {
        this.saved_.clear();
    }

    toJSON(): WorldMemoryData {
        const entries: WorldMemoryData['entries'] = Object.create(null);
        for (const [cell, rows] of this.entries_()) {
            for (const [id, state] of rows) entries[cell === null ? String(id) : `${cell}:${id}`] = state;
        }
        return { version: 1, world: this.world_, entries: cloneJsonValue(entries) };
    }

    /** Replaces this world's memory. Resident cells are unaffected; cells loaded later read it. */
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
     * Removes destroyed entities (with their subtrees) from a cell document and restores remembered state. Other
     * scenes pass through unchanged.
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
            // Walk by parent, as the runtime attaches; children lists can be stale.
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

    /** Called for every despawn; records a remembered entity's state, or that it is gone. */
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
        // Destroyed while its cell is in: gone for good. Unloaded with its cell: remembered as it is.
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

    /** Of the cells holding this authored id, the one whose scene owns the entity. */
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

/** @experimental */
export const WorldMemoryRes = defineResource<WorldMemory>(null!, 'WorldMemory');
