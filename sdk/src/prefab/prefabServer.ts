// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    prefabServer.ts
 * @brief   The Prefabs resource: async instantiate and prepared synchronous spawns.
 */
import type { App, Plugin } from '../app/app';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import type { Assets as AssetsClass } from '../asset/Assets';
import { Assets } from '../asset/AssetPlugin';
import { SceneManager, type SceneManagerState } from '../scene/sceneManager';
import { sceneForSpawn } from '../scene/sceneManagerResource';
import { SceneLoadAttempt } from '../scene/sceneLoadAttempt';
import { defineResource } from '../ecs/resource';
import {
    instantiatePrefab,
    type PrefabData,
    type PrefabOverride,
    type InstantiatePrefabResult,
} from '../prefab';
import { spawnPrepared, type PreparedPrefab } from './preparedPrefab';

/**
 * An override as written at a SPAWN: the entity id may be left out, and then it
 * is the prefab's root — which is the entity a one-sprite prefab has.
 *
 * @beta
 */
export type SpawnOverride = Omit<PrefabOverride, 'prefabEntityId'> & { prefabEntityId?: string };

interface PrefabSpawnLocation {
    parent?: Entity;
    scene?: boolean;
    /** Follow this entity's scene at landing. A destroyed owner cancels the spawn. */
    owner?: Entity;
}

/**
 * A prefab {@link PrefabServer.prepare} has loaded: held until released, and
 * spawned synchronously while it is.
 *
 * @beta
 */
export interface PreparedSpawnable {
    /** Lets go of what the preparation loaded; a spawn after this throws. */
    release(): void;
    /**
     * Spawns under `parent`, in the current scene of `owner` or the active scene if omitted. `scene: false` opts out.
     * With `onto` the prefab is built on that entity, which becomes its root: a replicated ghost, or an entity a save
     * brought back.
     */
    spawn(options?: PrefabSpawnLocation & { onto?: Entity }): { root: Entity; entities: Map<number, Entity> };
}

/**
 * Prefab instantiation, as `Res(Prefabs)` hands it over. Beta because its result
 * and override shapes come from the prefab document model, the on-disk format.
 *
 * @beta
 */
export class PrefabServer {
    private readonly world_: World;
    private readonly getAssets_: () => AssetsClass;
    private readonly getScenes_: () => SceneManagerState | null;

    // Assets is resolved per call: the play/cooked runtime replaces the resource
    // after plugin build, and a captured instance would bypass its manifest.
    constructor(
        world: World,
        getAssets: () => AssetsClass,
        getScenes: () => SceneManagerState | null = () => null,
    ) {
        this.world_ = world;
        this.getAssets_ = getAssets;
        this.getScenes_ = getScenes;
    }

    /** Spawn in the origin entity's scene at landing, or the active scene if no origin was supplied.
     *  Pass `scene: false` for an instance that should outlive the area it came from. */
    async instantiate(pathOrAddress: string, options?: PrefabSpawnLocation & {
        baseUrl?: string;
        overrides?: SpawnOverride[];
    }): Promise<InstantiatePrefabResult> {
        const owner = options?.scene === false ? undefined : options?.owner;
        const attempt = this.spawnAttempt_(pathOrAddress, owner);
        attempt.assertCurrent();
        const assets = this.getAssets_();
        const lease = await assets.acquireTyped<{ data: PrefabData }>('prefab', pathOrAddress);
        try {
            const prefab = lease.value.data;
            attempt.assertCurrent();
            const result = await instantiatePrefab(this.world_, prefab, {
                assets,
                attempt,
                assetBaseUrl: options?.baseUrl,
                parent: options?.parent,
                overrides: resolveSpawnOverrides(prefab, pathOrAddress, options?.overrides),
            });
            const scene = options?.scene === false ? null : sceneForSpawn(this.world_, this.getScenes_(), owner);
            attempt.adoptEntities(result.entities, scene);
            return result;
        } catch (error) {
            attempt.discardEntities();
            throw error;
        } finally { lease.release(); }
    }

    /** Load a prefab and everything its entities use, held until released, so its spawns are synchronous. */
    async prepare(pathOrAddress: string): Promise<PreparedSpawnable> {
        const prepared = await this.getAssets_().preparePrefab(pathOrAddress);
        let held = true;
        return {
            release: () => {
                if (held) {
                    held = false;
                    prepared.release();
                }
            },
            spawn: (options) => {
                if (!held) throw new Error(`prefab "${pathOrAddress}" was released before this spawn`);
                return this.spawnPrepared(prepared, options);
            },
        };
    }

    /** @internal Spawn a recipe borrowed from an asset publication while its owner holds it. */
    spawnPrepared(prepared: PreparedPrefab, options?: PrefabSpawnLocation & { onto?: Entity }) {
        const owner = options?.scene === false ? undefined : options?.owner;
        return spawnPrepared(this.world_, prepared, {
            parent: options?.parent, onto: options?.onto, attempt: this.spawnAttempt_(prepared.ref, owner),
            scene: options?.scene === false ? null : sceneForSpawn(this.world_, this.getScenes_(), owner),
        });
    }

    private spawnAttempt_(path: string, owner?: Entity) {
        if (owner === undefined) return new SceneLoadAttempt(this.world_, path);
        return new SceneLoadAttempt(this.world_, path, { check: () => {
            if (!this.world_.valid(owner) || this.world_.isDestructionPending(owner)) {
                throw new Error(`Cannot spawn a prefab for destroyed owner ${owner}`);
            }
        } });
    }
}

/**
 * An omitted id means the root; an id the prefab lacks (often `'0'` copied from
 * old examples, where newer prefabs use uuids) throws instead of being silently
 * dropped. The editor's instance path keeps such overrides on purpose; at a
 * runtime spawn the caller just wrote it and can fix it.
 */
function resolveSpawnOverrides(
    prefab: PrefabData,
    path: string,
    overrides: SpawnOverride[] | undefined,
): PrefabOverride[] | undefined {
    if (!overrides?.length) return undefined;
    const known = new Set(prefab.entities.map((e) => e.prefabEntityId));
    return overrides.map((o): PrefabOverride => {
        if (!o.prefabEntityId) return { ...o, prefabEntityId: prefab.rootEntityId };
        if (!known.has(o.prefabEntityId)) {
            throw new Error(
                `prefab "${path}" has no entity "${o.prefabEntityId}" for this override `
                + `(${o.type}${o.componentType ? ` ${o.componentType}.${o.propertyName}` : ''}). `
                + `Its root is "${prefab.rootEntityId}" — or leave prefabEntityId out and the root is used. `
                + `Entities: ${[...known].join(', ')}`,
            );
        }
        return o as PrefabOverride;
    });
}

/**
 * Prefab instantiation, as a resource. Spawning from a prefab is asynchronous
 * because its assets may not be loaded yet.
 *
 * @beta
 */
export const Prefabs = defineResource<PrefabServer>(null!, 'Prefabs');

export class PrefabsPlugin implements Plugin {
    name = 'prefabs';
    dependencies = [Assets];

    build(app: App): void {
        app.insertResource(Prefabs, new PrefabServer(
            app.world,
            () => app.getResource(Assets),
            () => (app.hasResource(SceneManager) ? app.getResource(SceneManager) : null),
        ));
    }
}

export const prefabsPlugin = new PrefabsPlugin();
