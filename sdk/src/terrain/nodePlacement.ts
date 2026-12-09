// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import type { App } from '../app/app';
import { engineApi } from '../ecs/bridge/engineApi';
import { MeshRenderer, Transform } from '../ecs/component';
import type { Entity } from '../types';
import type { CppRegistry } from '../wasm';
import { ENTITY_CHANGE_NO_COMPONENT } from '../wasm/constants.generated';
import type { PageTable } from './pages';

export interface NodePlacement {
    drawn: ReadonlyMap<string, unknown>;
    table: PageTable;
    pageRevision: number;
    drawRoot: Entity;
    material: number;
    registry: CppRegistry;
    revision: number;
    padding: number;
    surfaceSlots?: ReadonlyMap<string, number>;
}

export class NodePlacementTracker {
    private readonly types_ = new WeakMap<CppRegistry, { transform: number; mesh: number }>();

    capture(app: App, drawn: ReadonlyMap<string, unknown>, table: PageTable, drawRoot: Entity, material: number,
            padding = 0, surfaceSlots?: ReadonlyMap<string, number>): NodePlacement | undefined {
        const core = engineApi(app), world = app.world, registry = world.getCppRegistry();
        if (!registry?.componentTypeId || !core?.registry_componentMutationRevision) return undefined;
        let types = this.types_.get(registry);
        if (!types) {
            types = { transform: registry.componentTypeId(Transform._cppName), mesh: registry.componentTypeId(MeshRenderer._cppName) };
            this.types_.set(registry, types);
        }
        const { transform, mesh } = types;
        if (transform < 0 || mesh < 0) return undefined;
        world.flushEngineStamps();
        const entities = core.registry_componentMutationRevision(registry, ENTITY_CHANGE_NO_COMPONENT, false);
        const transforms = core.registry_componentMutationRevision(registry, transform, false);
        const meshes = core.registry_componentMutationRevision(registry, mesh, false);
        if (!(entities >= 0 && transforms >= 0 && meshes >= 0)) return undefined;
        // The stamps share a registry counter. Entity changes account for removals and resets.
        return { drawn, table, pageRevision: table.revision, drawRoot, material, registry,
            revision: Math.max(entities, transforms, meshes), padding, surfaceSlots };
    }
}

export function sameNodePlacement(previous: NodePlacement | undefined, next: NodePlacement | undefined): boolean {
    if (!previous || !next || previous.drawn !== next.drawn || previous.table !== next.table
        || previous.pageRevision !== next.pageRevision || previous.drawRoot !== next.drawRoot || previous.material !== next.material
        || previous.registry !== next.registry || previous.revision !== next.revision || previous.padding !== next.padding) return false;
    // Each surface-cache update returns a snapshot of the slots that are ready.
    const oldSlots = previous.surfaceSlots, slots = next.surfaceSlots;
    if (oldSlots === slots) return true;
    if (!oldSlots || !slots || oldSlots.size !== slots.size) return false;
    for (const [key, slot] of slots) if (oldSlots.get(key) !== slot) return false;
    return true;
}
