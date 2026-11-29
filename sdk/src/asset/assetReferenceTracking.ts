// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { World } from '../ecs/world';
import type { App } from '../app/app';
import type { AnyComponentDef, AssetFieldMeta } from '../ecs/component';
import type { Entity } from '../types';
import type { Assets, SceneAssetResult } from './Assets';
import { AssetRefCounter } from './AssetRefCounter';
import { applyAtlasFrame, type AtlasFrameInfo } from './Catalog';
import type { AssetLease, AssetScope, FieldLeaseBinding } from './AssetLease';
import { sceneAssetScopeForEntity } from '../scene/sceneManagerResource';
import { SCENE_FORMAT_VERSION, type SceneData } from '../scene/scene';
import { log } from '../util/logger';
import { getResourceManager } from '../wasm/resourceManager';

type AssetSource = () => Assets | null | undefined;
const sources = new WeakMap<World, { current: AssetSource; sceneScope?: (entity: Entity) => AssetScope | null }>();

/** Whether an app already follows this realm's published fields on the World. */
export function observesAssetReferences(world: World, assets: Assets): boolean {
    return sources.get(world)?.current() === assets;
}

/** Install scene-aware field resolution in an App. The scene manager may be installed or replaced later. */
export function bindAppAssetReferences(app: App, assets: Assets, current: AssetSource): void {
    bindAssetReferenceTracking(app.world, assets, current, entity => sceneAssetScopeForEntity(app, entity));
}

/**
 * Bind a World to the asset layer of its App — one call on every core (web,
 * packaged, native). Two things a world needs from it:
 *   * references are dropped when an entity goes;
 *   * an asset PATH written into an engine-backed component at run time
 *     (`cmds.spawn().insert(Sprite, { texture: 'assets/hero.png' })`) is loaded
 *     and replaced by its handle, through the same preload and resolve a scene
 *     file goes through, and held while an entity field uses it.
 * `current` is read at notification time, so a replaced Assets is the one used.
 */
export function bindAssetReferenceTracking(
    world: World, assets: Assets, current: AssetSource, sceneScope?: (entity: Entity) => AssetScope | null,
): void {
    const existing = assets.getRefCounter();
    const counter = existing ?? new AssetRefCounter();
    if (!existing) assets.setRefCounter(counter);
    counter.bindDefaultWorld(world);
    const installed = sources.has(world);
    sources.set(world, { current, sceneScope });
    if (installed) return;
    const activeAssets = () => sources.get(world)?.current();
    world.onAssetFieldsChanged((entity, component) => activeAssets()?.syncAssetFieldReferences(world, entity, component));
    // An embedder can replace the app resource with an independently populated counter.
    world.onDespawn(entity => {
        const active = activeAssets()?.getRefCounter();
        if (active?.bindDefaultWorld(world)) active.removeAllRefsForEntity(entity, world);
    });
    world.onCoreDisconnect(() => { activeAssets()?.getRefCounter()?.bindDefaultWorld(world); });
    world.setAssetFieldResolver((entity, component, authored, currentFields) => {
        const source = sources.get(world);
        const live = source?.current();
        // A core with no resource manager (a headless server, a test world) loads
        // nothing: asking it to turned every authored path into a failed load with
        // an Error behind it — 6000 a scene in the scale suite, where the JS heap
        // budget then failed and a worker ran out of memory.
        if (!live || !getResourceManager()) return;
        return resolveAssetFields(world, live, entity, component, authored, currentFields, activeAssets, source?.sceneScope?.(entity));
    });
}

/** Resolve a single live component through the same loaders, aliases and atlas conversion as a scene. */
async function resolveAssetFields(
    world: World, assets: Assets, entity: Entity, component: AnyComponentDef, authored: Record<string, unknown>,
    currentFields: ReadonlySet<string>, current: AssetSource, sceneScope?: AssetScope | null,
): Promise<void> {
    const row = { type: component._name, data: { ...authored } };
    const scene: SceneData = {
        version: SCENE_FORMAT_VERSION, name: `${component._name}@${entity}`,
        entities: [{ id: 0, name: '', parent: null, children: [], components: [row], visible: true }],
    };
    const epoch = assets.epoch;
    const present = () => current() === assets && assets.epoch === epoch && world.valid(entity) && !world.isDestructionPending(entity)
        && world.has(entity, component);
    try {
        if (!present()) return;
        const defaults = component._default as Record<string, unknown>;
        const requested = component.assetFields.flatMap(({ field, type }) => {
            const ref = authored[field];
            if (!currentFields.has(field)) {
                // An insertion observer can supersede just one path before the batch starts.
                if (typeof ref === 'string') row.data[field] = defaults[field] ?? 0;
                return [];
            }
            return typeof ref === 'string' && ref ? [{ field, type, ref }] : [];
        });
        const result = await assets.preloadSceneAssets(scene, undefined, { owner: { world, entity, sceneScope } });
        try {
            const requests = requested.map(({ field, type, ref }) => ({
                field, type, path: result.resolveRef ? result.resolveRef(ref) : assets.resolveRef(ref),
            }));
            if (!currentFields.size || !present()) return;
            for (const missing of result.missing) {
                log.warn('asset', `${component._name} on entity ${entity}: could not load "${missing.ref}"`);
            }
            const pending = (data: Record<string, unknown>, field: string): boolean =>
                currentFields.has(field) && data[field] === (defaults[field] ?? 0);
            let candidates = requests;
            while (candidates.length && present()) {
                const rowBefore = world.get(entity, component) as Record<string, unknown>;
                const live = candidates.filter(({ field }) => pending(rowBefore, field));
                if (!live.length) return;
                const data = { ...rowBefore };
                for (const { field } of live) data[field] = authored[field];
                row.data = data;
                const frames: AtlasFrameInfo[] = [];
                assets.resolveSceneAssetPaths(scene, result, frame => { frames.push(frame); });
                if (!present()) return;
                const rowAfter = world.get(entity, component) as Record<string, unknown>;
                const bound = live.filter(({ field }) => pending(rowAfter, field) && typeof data[field] === 'number' && data[field] !== 0);
                if (bound.length !== live.length) {
                    // Drop failed or reentrantly superseded paths and their derived UVs. Each retry removes a field.
                    candidates = bound;
                    continue;
                }
                try {
                    world.update(entity, component, draft => {
                        for (const { field } of bound) draft[field] = data[field];
                        // Compose with the live UVs after the resolver and all its callbacks.
                        for (const frame of frames) applyAtlasFrame(frame, draft);
                    });
                } finally {
                    // A write observer may already have removed the component or replaced a handle.
                    if (present()) {
                        const stored = world.get(entity, component) as Record<string, unknown>;
                        const accepted = bound.filter(({ field }) => stored[field] === data[field]);
                        if (accepted.length) retainPublished(assets, world, entity, result, requests, accepted, stored);
                    }
                }
                return;
            }
        } finally {
            result.scope.releaseAll();
        }
    } catch (err) {
        log.warn('asset', `${component._name} on entity ${entity}: loading its asset paths failed`, err);
    }
}

interface RequestedField extends AssetFieldMeta { path: string | null }

function retainPublished(
    assets: Assets, world: World, entity: Entity, result: SceneAssetResult,
    requests: RequestedField[], accepted: RequestedField[], stored: Record<string, unknown>,
): void {
    const owner = assets.entityScopes.ensure(world, entity);
    // Find all accepted receipts before moving any of them. Several fields can share one handle.
    const fields = new Map<AssetLease, FieldLeaseBinding>();
    for (const { type, field } of accepted) {
        const handle = stored[field] as number;
        const lease = assets.leaseForBinding(result.scope, type, handle);
        if (lease) fields.set(lease, { type, value: handle });
    }
    // A partial publication still owns the dependencies that discovery reported outside the requested fields.
    const auxiliary = accepted.length === requests.length ? undefined : new Set((result.acquisitions ?? [])
        .filter(({ type, path }) => !requests.some(request => request.type === type && request.path === path)).map(a => a.lease));
    owner.absorbFieldLeases(result.scope, fields, auxiliary);
}
