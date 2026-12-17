// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    identity.ts
 * @brief   The authored id an entity came from, which survives its cell unloading and reloading.
 *
 * A reload mints new handles, so records about a place use the authored row instead. Recorded through
 * `SceneOrigins`, which only a streamed world switches on.
 */

import type { App } from '../app/app';
import type { Entity } from '../types';
import { SceneManager } from '../scene/sceneManager';
import { sceneOriginOf, visitSceneOrigins } from '../scene/sceneOrigins';
import type { WorldManifest } from './cells';

/**
 * Authored id to live entity, only for the persistent rows the cook recorded as named by cells; a table of the
 * whole persistent world would cost every game for a handful of references.
 */
export function persistentEntityRows(
    app: App, manifest: WorldManifest,
): ReadonlyMap<number, Entity> {
    const rows = new Map<number, Entity>();
    if (manifest.persistentRefs.length === 0 || !app.hasResource(SceneManager)) return rows;
    const wanted = new Set(manifest.persistentRefs);
    const persistent = app.getResource(SceneManager).getScene(manifest.scene);
    if (persistent === null) return rows;
    visitSceneOrigins(app, persistent.entities, (entity, authored) => {
        if (wanted.has(authored)) rows.set(authored, entity);
    });
    return rows;
}

/** Stable across cell reloads, unlike the handle. */
export function stableEntityId(app: App, entity: Entity): number | undefined {
    return sceneOriginOf(app, entity);
}
