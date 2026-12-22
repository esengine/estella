// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    preparedPrefab.ts
 * @brief   Prefabs loaded ahead of time so they spawn synchronously.
 *
 * Preparation runs the scene load path (flatten, preload, resolve), so a prefab
 * spawned this way resolves exactly like the same prefab placed in a scene.
 */

import type { World } from '../ecs/world';
import type { SceneContext } from '../scene/sceneManager';
import { SceneLoadAttempt } from '../scene/sceneLoadAttempt';
import type { Entity } from '../types';
import type { Assets } from '../asset/Assets';
import { loadSceneData, loadSceneDataOnto, SCENE_FORMAT_VERSION, type SceneData } from '../scene/scene';
import { Transform } from '../ecs/component';
import { prepareSpawnOwnership, type PreparedSpawnOwnership } from './preparedAssetOwnership';
import { flattenPrefab, migratePrefabData, preloadNestedPrefabs, type FlattenContext, type PrefabData, type PrefabOverride } from './index';

/** Flattened entities with their asset handles written in, and the leases that keep them valid. */
export interface PreparedPrefab {
    readonly ref: string;
    /** Never handed out: each spawn clones it. */
    readonly scene: SceneData;
    readonly rootId: number;
    /** Assets that failed to load; spawning still works and they draw as nothing. */
    readonly missing: readonly string[];
    release(): void;
    /** @internal Retain exact resource generations before creating a spawned copy. */
    retainSpawnAssets?(): PreparedSpawnOwnership;
    /** @internal Record references against this copy's runtime IDs after spawning. */
    trackSpawnReferences?(entities: ReadonlyMap<number, number>, world?: World): void;
}

/** Load a prefab and everything it names and flatten it once, overrides baked in: one preparation is one shape. */
export async function preparePrefab(
    assets: Assets,
    ref: string,
    overrides: readonly PrefabOverride[] = [],
): Promise<PreparedPrefab> {
    if (typeof assets.preparePrefab === 'function') return assets.preparePrefab(ref, overrides);
    return preparePrefabFromSource(assets, ref, overrides);
}

/** @internal The shared bake, with acquisition supplied by its owning era. */
export async function preparePrefabFromSource(
    assets: Pick<Assets, 'loadPrefab' | 'preloadSceneAssets' | 'resolveSceneAssetPaths'>
        & Partial<Pick<Assets, 'entityScopes' | 'resolveRef' | 'trackSceneAssetReferences'>>,
    ref: string,
    overrides: readonly PrefabOverride[] = [],
): Promise<PreparedPrefab> {
    const loaded = await assets.loadPrefab(ref);
    const normalized = migratePrefabData(loaded.data as PrefabData).data;

    // Flattening reads nested prefabs synchronously, so they must be cached first.
    const cache = new Map<string, PrefabData>();
    await preloadNestedPrefabs(normalized, async (path) =>
        migratePrefabData((await assets.loadPrefab(path)).data as PrefabData).data, cache);

    let nextId = 1;  // 0 is no entity: a reference field mapped to it names nothing.
    const ctx: FlattenContext = {
        allocateId: () => nextId++,
        loadPrefab: (path: string) => cache.get(path) ?? null,
        visited: new Set<string>(),
    };
    const { entities, rootId } = flattenPrefab(normalized, [...overrides], ctx);

    const scene: SceneData = {
        version: SCENE_FORMAT_VERSION,
        name: normalized.name,
        entities: entities.map((e) => ({
            id: e.id, name: e.name, parent: e.parent,
            children: e.children, components: e.components, visible: e.visible,
        })),
    };

    const result = await assets.preloadSceneAssets(scene, undefined, { entityOwnership: !!assets.entityScopes });
    const retainSpawnAssets = prepareSpawnOwnership(scene, result, assets.entityScopes, assets.resolveRef?.bind(assets));
    assets.resolveSceneAssetPaths(scene, result);

    return {
        ref,
        scene,
        rootId,
        missing: result.missing.map((m) => m.ref),
        release: () => result.scope.releaseAll(),
        retainSpawnAssets,
        trackSpawnReferences: (entities, world) => assets.trackSceneAssetReferences?.(scene, entities, world),
    };
}

export interface SpawnPreparedOptions {
    /** @internal Reuse the generation and origin checks of the spawning service. */
    attempt?: SceneLoadAttempt;
    scene?: Pick<SceneContext, 'adopt'> | null;
    /** A rejected parent attachment rolls back the spawned hierarchy. */
    parent?: Entity;
    /** Becomes the root instead of a new entity. It keeps its name and what the prefab's root does not carry. */
    onto?: Entity;
    /** Where the root lands. Absent leaves the prefab's own transform. */
    position?: { x: number; y: number; z?: number };
}

export function spawnPrepared(
    world: World,
    prepared: PreparedPrefab,
    options?: SpawnPreparedOptions,
): { root: Entity; entities: Map<number, Entity> } {
    // `loadSceneData` deep-clones while migrating, so the prepared scene is never mutated.
    const attempt = options?.attempt ?? new SceneLoadAttempt(world, prepared.scene.name);
    attempt.assertCurrent();
    const ownership = prepared.retainSpawnAssets?.();
    try {
        const entities = options?.onto === undefined ? loadSceneData(world, prepared.scene)
            : loadSceneDataOnto(world, prepared.scene, prepared.rootId, options.onto, attempt);
        attempt.entities = entities;
        attempt.assertCurrent();
        ownership?.attach(world, entities);
        prepared.trackSpawnReferences?.(entities, world);
        const root = entities.get(prepared.rootId)!;
        if (options?.parent !== undefined && !world.trySetParent(root, options.parent)) {
            throw new Error(`Prepared prefab "${prepared.scene.name}" could not attach to parent ${options.parent}`);
        }
        if (options?.position) {
            // Transform is C++-backed, so the read is a copy: change it and hand it back.
            const transform = world.get(root, Transform);
            transform.position = { ...transform.position, ...options.position };
            world.set(root, Transform, transform);
        }
        attempt.adoptEntities(entities, options?.scene);
        return { root, entities };
    } catch (error) {
        attempt.discardEntities();
        throw error;
    } finally { ownership?.release(); }
}
