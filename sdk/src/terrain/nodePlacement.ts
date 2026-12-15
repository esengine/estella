// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import type { App } from '../app/app';
import { engineApi } from '../ecs/bridge/engineApi';
import { ComponentMutationReader } from '../ecs/ComponentMutationReader';
import { MeshRenderer, Transform } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import type { CppRegistry } from '../wasm';
import { ENTITY_CHANGE_NO_COMPONENT } from '../wasm/constants.generated';
import type { PageTable } from './pages';

export interface NodePlacement {
    drawn: ReadonlyMap<string, unknown>;
    table: PageTable;
    pageRevision: number;
    drawRoot: Entity;
    mesh: number;
    material: number;
    registry: CppRegistry;
    revision: number;
    worldRevision: number;
    padding: number;
    surfaceSlots?: ReadonlyMap<string, number>;
}

/** Restore the renderer fields owned by a terrain patch. Return whether the draw changed. */
export function syncPageMesh(world: World, entity: Entity, mesh: number, material: number,
                             r: number, g: number, b: number, a: number): boolean {
    const current = world.tryGet(entity, MeshRenderer);
    if (current && current.enabled && current.mesh === mesh && current.material === material
        && current.lit && current.opaque && current.cullBackfaces
        && current.color.r === r && current.color.g === g && current.color.b === b && current.color.a === a) return false;
    world.insert(entity, MeshRenderer, { ...current, mesh, material, lit: true, opaque: true, cullBackfaces: true,
        color: { r, g, b, a }, enabled: true });
    return true;
}

interface MutationWindow {
    registry: CppRegistry;
    reader: ComponentMutationReader;
    from: number;
    through: number;
    worldFrom: number;
    worldThrough: number;
    entities: ReadonlySet<Entity> | null;
}

const unchanged: ReadonlySet<Entity> = new Set();

export class NodePlacementTracker {
    private readonly types_ = new WeakMap<CppRegistry, { transform: number; mesh: number }>();
    private readonly windows_ = new WeakMap<App, MutationWindow>();

    capture(app: App, drawn: ReadonlyMap<string, unknown>, table: PageTable, drawRoot: Entity, mesh: number, material: number,
            padding = 0, surfaceSlots?: ReadonlyMap<string, number>): NodePlacement | undefined {
        const core = engineApi(app), world = app.world, registry = world.getCppRegistry();
        if (!registry?.componentTypeId || !core?.registry_componentMutationRevision) return undefined;
        let types = this.types_.get(registry);
        if (!types) {
            types = { transform: registry.componentTypeId(Transform._cppName), mesh: registry.componentTypeId(MeshRenderer._cppName) };
            this.types_.set(registry, types);
        }
        const { transform, mesh: meshType } = types;
        if (transform < 0 || meshType < 0) return undefined;
        world.flushEngineStamps();
        const entities = core.registry_componentMutationRevision(registry, ENTITY_CHANGE_NO_COMPONENT, false);
        const transforms = core.registry_componentMutationRevision(registry, transform, false);
        const meshes = core.registry_componentMutationRevision(registry, meshType, false);
        if (!(entities >= 0 && transforms >= 0 && meshes >= 0)) return undefined;
        // SDK writes can precede or omit the engine's journal entry, depending on the bridge.
        const worldRevision = Math.max(world.mutationRevision(Transform, 'write'), world.mutationRevision(Transform, 'topology'),
            world.mutationRevision(MeshRenderer, 'write'), world.mutationRevision(MeshRenderer, 'topology'));
        // The stamps share a registry counter. Entity changes account for removals and resets.
        return { drawn, table, pageRevision: table.revision, drawRoot, mesh, material, registry,
            revision: Math.max(entities, transforms, meshes), worldRevision, padding, surfaceSlots };
    }

    /** Return the entire cut for a rebuild, only affected patches for a repair, or undefined to skip placement. */
    updates<T>(app: App, nodes: ReadonlyMap<string, Entity>, drawn: ReadonlyMap<string, T>,
               previous: NodePlacement | undefined, next: NodePlacement | undefined): ReadonlyMap<string, T> | undefined {
        if (!previous || !next || !sameNodePlacement(previous, next)) return drawn;
        const entities = this.changedEntities(app, previous, next);
        if (!entities) return drawn;
        if (!entities.size) return undefined;
        let repairs: Map<string, T> | undefined;
        for (const [key, entity] of nodes) {
            if (entities.has(entity)) (repairs ??= new Map()).set(key, drawn.get(key)!);
        }
        return repairs;
    }

    /** A null result means the journal cannot rule out changes to any patch. */
    changedEntities(app: App, previous: NodePlacement, next: NodePlacement): ReadonlySet<Entity> | null {
        if (previous.registry !== next.registry) return null;
        if (previous.revision === next.revision && previous.worldRevision === next.worldRevision) return unchanged;
        if (!engineApi(app)?.registry_readEntityChanges) return null;

        let window = this.windows_.get(app);
        if (window?.registry !== next.registry) {
            window?.reader.dispose();
            window = { registry: next.registry, reader: new ComponentMutationReader(app.world, [Transform, MeshRenderer], [], []),
                from: -1, through: -1, worldFrom: -1, worldThrough: -1, entities: null };
            this.windows_.set(app, window);
        }
        if (window.through !== next.revision || window.worldThrough !== next.worldRevision) {
            const batch = window.reader.read({ refreshWorld: false });
            window.from = window.through;
            window.through = next.revision;
            window.worldFrom = window.worldThrough;
            window.worldThrough = next.worldRevision;
            window.entities = batch && !batch.full && !batch.refreshPoses ? batch.entities : null;
            if (batch) window.reader.commit(batch);
        }
        // Another terrain can reuse this window only if it covers its last placement.
        if (previous.revision < window.from || previous.worldRevision < window.worldFrom) return null;
        return window.entities;
    }

    dispose(app: App): void {
        this.windows_.get(app)?.reader.dispose();
        this.windows_.delete(app);
    }
}

function sameNodePlacement(previous: NodePlacement, next: NodePlacement): boolean {
    if (previous.drawn !== next.drawn || previous.table !== next.table
        || previous.pageRevision !== next.pageRevision || previous.drawRoot !== next.drawRoot
        || previous.mesh !== next.mesh || previous.material !== next.material
        || previous.registry !== next.registry || previous.padding !== next.padding) return false;
    // Each surface-cache update returns a snapshot of the slots that are ready.
    const oldSlots = previous.surfaceSlots, slots = next.surfaceSlots;
    if (oldSlots === slots) return true;
    if (!oldSlots || !slots || oldSlots.size !== slots.size) return false;
    for (const [key, slot] of slots) if (oldSlots.get(key) !== slot) return false;
    return true;
}
