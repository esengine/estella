// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    components.ts
 * @brief   Authored residency: a streamed world, what stays out of streaming, and who asks for content.
 *
 * Declarations, no policy. There is deliberately no "load this now": a game that could say that would have an answer
 * the engine could never make asynchronous.
 */

import { defineComponent, defineTag, type ComponentDef } from '../ecs/component';

/** The plane a streamed world is cut on. @experimental */
export enum StreamPlane {
    /** 3D: cells along x and z; y does not partition. */
    Ground = 0,
    /** 2D: cells along x and y; z (depth) does not partition. */
    Screen = 1,
}

/** The fields of the `StreamedWorld` component. @experimental */
export interface StreamedWorldData {
    /**
     * Square cell edge in world units. The off-plane axis does not partition: on the ground a cell is a vertical
     * column, so a tower's floors stay together.
     */
    cellSize: number;
    plane: StreamPlane;
    /** Bake each cell a merged, simplified proxy of its static opaque meshes, drawn while the cell is not resident. */
    farProxies: boolean;
    /** World units from a source within which a non-resident cell shows its far proxy. */
    farDistance: number;
    /** Max world-unit distance a far proxy's surface may move from the original. */
    proxyError: number;
    /**
     * Minimum triangle share of the cell a proxy aims for, in (0, 1]. A floor, not a goal: `proxyError` keeps more
     * where needed, so the default leaves the error to decide.
     */
    proxyRatio: number;
}

/**
 * Makes the scene a streamed world cut by the cook. Its entity is always persistent. Without it the scene loads
 * whole, as a small one should.
 *
 * @experimental
 */
export const StreamedWorld: ComponentDef<StreamedWorldData> = defineComponent<StreamedWorldData>(
    'StreamedWorld',
    { cellSize: 1000, plane: StreamPlane.Ground, farProxies: false, farDistance: 8000, proxyError: 1, proxyRatio: 0.01 },
    {
        fields: {
            cellSize: { min: 1, unit: 'wu', tooltip: 'Edge of one cell on the plane.' },
            plane: { enum: [{ label: 'Ground (x, z)', value: StreamPlane.Ground }, { label: 'Screen (x, y)', value: StreamPlane.Screen }], tooltip: 'Which two world axes the cells are cut along: a 3D world is cut on the ground, a 2D world on the screen plane.' },
            farProxies: { tooltip: 'Bake each cell a merged, simplified stand-in of its static meshes, drawn while the cell is not loaded.' },
            farDistance: { min: 0, unit: 'wu', tooltip: 'How far from a source an unloaded cell still shows its far proxy. Zero disables proxies in Play and exports.' },
            proxyError: { min: 0, unit: 'wu', tooltip: 'How far a far proxy surface may move from the original.' },
            proxyRatio: { min: 0.001, max: 1, tooltip: 'The fewest triangles a far proxy aims for, as a share of what the cell holds; proxyError keeps more where it must.' },
        },
    },
);

/**
 * Keeps the subtree out of the partition (the player, camera, sun, services). Unlike `setPersistent`, which is about
 * surviving a scene switch, this decides which cooked scene the entity is written into.
 *
 * @experimental
 */
export const WorldPersistent: ComponentDef<{}> = defineTag('WorldPersistent');

/**
 * Keeps the subtree out of its cell's far proxy, for things a game's own code moves or swaps (sails, doors, signs).
 * Bodies, characters and animators are excluded without it. The subtree stays in the cell.
 *
 * @experimental
 */
export const ExcludeFromFarProxy: ComponentDef<{}> = defineTag('ExcludeFromFarProxy');

/** The fields of the `WorldStreamingSource` component. @experimental */
export interface WorldStreamingSourceData {
    /**
     * Cells this close are prepared (fetched, decoded, assets acquired) but not brought in. Speculative: a prepared
     * cell the source turns away from is discarded. Clamped up to `loadRadius`.
     */
    prefetchRadius: number;
    /** Cells whose nearest edge is within this distance are asked for. */
    loadRadius: number;
    /**
     * A resident cell is released once its nearest edge passes this. Must exceed `loadRadius`; the band between
     * stops a source on a boundary from thrashing.
     */
    unloadRadius: number;
    enabled: boolean;
}

/**
 * Keeps the world near its `Transform` present. Sources state needs and are unioned, so split screen, spectators,
 * cinematic cameras and editor previews all work alike.
 *
 * @experimental
 */
export const WorldStreamingSource: ComponentDef<WorldStreamingSourceData> =
    defineComponent<WorldStreamingSourceData>(
        'WorldStreamingSource',
        { prefetchRadius: 3000, loadRadius: 2000, unloadRadius: 3000, enabled: true },
        {
            fields: {
                prefetchRadius: { min: 0, unit: 'wu', tooltip: 'Cells this close are prepared, not shown.' },
                loadRadius: { min: 0, unit: 'wu', tooltip: 'Cells this close are brought in.' },
                unloadRadius: { min: 0, unit: 'wu', tooltip: 'Resident cells are kept until past this.' },
            },
        },
    );
