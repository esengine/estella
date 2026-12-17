// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    report.ts
 * @brief   What residency did, as numbers a check outside the frame can read.
 *
 * "Not drawn" and "does not exist" look identical on camera, so it publishes live counts per cell beside the
 * cook's. Read-only, and residency-owned facts only (physics body counts are physics' to report).
 */

import type { App } from '../app/app';
import type { Entity } from '../types';
import { SceneManager, type SceneContext } from '../scene/sceneManager';
import { WorldStreaming, worldResidencyView, type CellDelivery } from './WorldStreamer';
import type { RenderReadinessStamp } from '../render/renderReadiness';
import { visitSceneOrigins } from '../scene/sceneOrigins';
import { manifestPlane } from './cells';
import { renderableComponents } from '../ecs/component';

/** Package-relative document for a cell of the active world. @experimental */
export function worldCellDocumentPath(app: App, name: string): string | undefined {
    const manifest = worldResidencyView(app)?.manifest;
    return manifest?.cells.find(cell => cell.name === name)?.path;
}

/** @experimental */
export interface WorldResidencyReport {
    /** False when this build has no cooked world; every other field is empty. */
    streamed: boolean;
    cellCount: number;
    /** Cell coordinates in manifest order, so readers need no second copy of the partition. */
    cells: Array<{ name: string; x: number; z: number }>;
    /** World units. */
    cellSize: number;
    /** A cell's z is world z on 'xz' and world y on 'xy'. */
    plane: 'xz' | 'xy';
    sourceCount: number;
    desiredCells: string[];
    /** Cells any source is close enough to speculate about. */
    prefetchCells: string[];
    residentCells: string[];
    /** Ready, owning assets, and holding nothing the world can see. */
    preparedCells: string[];
    /** Prepared cells holding a render-program claim; none means the host has no renderer. */
    preparedWithRenderClaim: string[];
    /** Each claim and how often publication found it stale. Absent: no claim. */
    renderClaims: Record<string, RenderReadinessStamp & { restamps: number }>;
    loadingCells: string[];
    unloadingCells: string[];
    /** Cells drawn by their far proxy right now. */
    proxyCells: string[];
    loadCount: number;
    unloadCount: number;
    prepareCount: number;
    cancelCount: number;
    /** Preparations begun before anything asked for the cell. */
    prefetchRequests: number;
    /** Acquisitions released by discarding readiness, not by unloading. */
    cancelledRefs: number;
    /** See `WorldStreamerStatus`. */
    prefetchHits: number;
    prefetchMisses: number;
    lastDemandToResidentMs: number;
    /** Cells a source stands on that are not in yet, and cells waiting their turn (see `StreamingPolicy`). */
    urgentCells: string[];
    queuedCells: string[];
    /** Whether the game is held for an urgent cell, and the hold count and total ms. */
    holding: boolean;
    holdCount: number;
    holdMs: number;
    /** Publications finished outside the frame's budget because their cell was urgent. */
    rushCount: number;
    /** Live entities per resident cell. Absent: not resident. */
    cellEntityCounts: Record<string, number>;
    /** Of those, how many draw anything. */
    cellRenderCounts: Record<string, number>;
    /** Acquisitions each resident cell still holds. Zero after it unloads. */
    assetRefsByCell: Record<string, number>;
    /** The cook's count, to check live counts against. */
    authoredCellEntityCounts: Record<string, number>;
    /** Each resident cell's authored rows and current handles; the row survives a reload, the handle does not. */
    cellRows: Record<string, Array<{ id: number; entity: number }>>;
    /** Residency never touches these. */
    persistentEntities: number;
    /** Expected unchanged for the life of the world. */
    persistentHandles: number[];
    /**
     * Per cell: where its last delivery spent its time, and whether demand found it prepared. The phases run between
     * frames, so no frame profiler sees them and a total is not a hitch.
     */
    delivery: Record<string, CellDelivery>;
}

const EMPTY: WorldResidencyReport = {
    streamed: false, cellCount: 0, cells: [], cellSize: 0, plane: 'xz', sourceCount: 0,
    desiredCells: [], prefetchCells: [], residentCells: [], preparedCells: [],
    preparedWithRenderClaim: [], renderClaims: {},
    loadingCells: [], unloadingCells: [], proxyCells: [],
    loadCount: 0, unloadCount: 0, prepareCount: 0, cancelCount: 0,
    prefetchRequests: 0, cancelledRefs: 0,
    prefetchHits: 0, prefetchMisses: 0, lastDemandToResidentMs: 0,
    urgentCells: [], queuedCells: [], holding: false, holdCount: 0, holdMs: 0, rushCount: 0,
    cellEntityCounts: {}, cellRenderCounts: {}, assetRefsByCell: {},
    authoredCellEntityCounts: {}, cellRows: {},
    persistentEntities: 0, persistentHandles: [], delivery: {},
};

/** @experimental */
export function worldResidencyReport(app: App): WorldResidencyReport {
    if (!app.hasResource(WorldStreaming) || !app.hasResource(SceneManager)) return { ...EMPTY };
    const streamer = app.getResource(WorldStreaming);
    const manifest = streamer.manifest;
    if (manifest === null) return { ...EMPTY };
    const scenes = app.getResource(SceneManager);
    const status = streamer.status();

    const cellEntityCounts: Record<string, number> = {};
    const cellRenderCounts: Record<string, number> = {};
    const assetRefsByCell: Record<string, number> = {};
    const authoredCellEntityCounts: Record<string, number> = {};
    const cellRows: Record<string, Array<{ id: number; entity: number }>> = {};
    const populated: SceneContext[] = [];
    let members = 0;
    for (const cell of manifest.cells) {
        authoredCellEntityCounts[cell.name] = cell.entityCount;
        const context = scenes.getScene(cell.name);
        // No row at all for an absent cell: a zero would hide "not here" behind "here and empty".
        if (context === null) continue;
        populated.push(context);
        members += context.entities.size;
    }
    const world = app.world;
    const drawing = renderableComponents();
    // Bulk membership pays off only when cells hold much of the world; otherwise probe each row.
    let renderers: Set<Entity> | undefined;
    if (members >= 128 && members * 2 >= world.entityCount()) {
        renderers = new Set();
        for (const component of drawing) {
            for (const entity of world.getStoredComponentEntities(component)) renderers.add(entity);
        }
    }
    const hasRenderer = (entity: Entity) => renderers ? renderers.has(entity)
        : drawing.some(component => world.has(entity, component));
    for (const context of populated) {
        let drawn = 0;
        const rows: Array<{ id: number; entity: number }> = [];
        for (const entity of context.entities) {
            if (hasRenderer(entity)) drawn++;
        }
        visitSceneOrigins(app, context.entities, (entity, id) => rows.push({ id, entity }));
        cellEntityCounts[context.name] = context.entities.size;
        cellRenderCounts[context.name] = drawn;
        cellRows[context.name] = rows.sort((a, b) => a.id - b.id);
        assetRefsByCell[context.name] = scenes.assetScopeFor(context.name)?.size ?? 0;
    }

    const persistent = [...(scenes.getScene(manifest.scene)?.entities ?? [])].sort((a, b) => a - b);
    return {
        streamed: true,
        cellCount: status.cellCount,
        cells: manifest.cells.map((cell) => ({ name: cell.name, x: cell.x, z: cell.z })),
        cellSize: manifest.cellSize,
        plane: manifestPlane(manifest),
        sourceCount: status.sourceCount,
        desiredCells: status.desiredCells,
        prefetchCells: status.prefetchCells,
        residentCells: status.residentCells,
        preparedCells: status.preparedCells,
        preparedWithRenderClaim:
            status.preparedCells.filter((c) => streamer.renderReadinessOf(c) !== null),
        renderClaims: Object.fromEntries(
            [...status.preparedCells, ...status.residentCells]
                .map((c) => [c, streamer.renderReadinessOf(c)])
                .filter((row): row is [string, RenderReadinessStamp] => row[1] !== null)
                .map(([c, stamp]) => [c, { ...stamp, restamps: streamer.restampsOf(c) }])),
        loadingCells: status.loadingCells,
        unloadingCells: status.unloadingCells,
        proxyCells: status.proxyCells,
        loadCount: status.loadCount,
        unloadCount: status.unloadCount,
        prepareCount: status.prepareCount,
        cancelCount: status.cancelCount,
        prefetchRequests: status.prefetchRequests,
        cancelledRefs: status.cancelledRefs,
        prefetchHits: status.prefetchHits,
        prefetchMisses: status.prefetchMisses,
        lastDemandToResidentMs: status.lastDemandToResidentMs,
        urgentCells: status.urgentCells,
        queuedCells: status.queuedCells,
        holding: status.holding,
        holdCount: status.holdCount,
        holdMs: status.holdMs,
        rushCount: status.rushCount,
        cellEntityCounts, cellRenderCounts, assetRefsByCell, authoredCellEntityCounts,
        cellRows,
        persistentEntities: persistent.length,
        persistentHandles: persistent,
        delivery: streamer.delivery(),
    };
}
