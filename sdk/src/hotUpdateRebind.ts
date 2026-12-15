// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hotUpdateRebind.ts
 * @brief   Built-in live-binding coordinator — makes a new generation transparent
 *          to game code. When applyUpdate / invalidate ends an asset's era this
 *          reloads the ref (now resolved to the fresh content) and moves every
 *          live binding of it onto the new one, so a scene that references an
 *          asset by @uuid updates on screen with ZERO game code.
 *
 *          A RECEIPT never changes generation: whoever holds one keeps the era
 *          they acquired until they release it. A live BINDING is the other
 *          thing — a field that names an asset and follows what that name means
 *          now — and it is the only thing migrated here.
 *
 *          Each loader declares how its fields bind. The coordinator migrates
 *          stored handles. A field that reads a registry or file by name
 *          keeps its authored reference.
 *
 *          It is a transaction coordinator, not an owner: which fields hold the
 *          asset comes from `component.assetFields` (liveAssetBindings.ts), and
 *          one replacement is acquired per sampling mode, and each scope still holding
 *          the asset receives its own receipt (liveAssetRebind.ts).
 *
 *          Registered once per App (initRuntime). State lives in this closure —
 *          per install, not module-global — so realms don't share queues.
 */
import type { App } from './app/app';
import type { World } from './ecs/world';
import { defineResource } from './ecs/resource';
import { Schedule, defineSystem, GetWorld } from './ecs/system';
import { assetScopeForEntity } from './scene/sceneManager';
import { linearColorSpace } from './ecs/env';
import type { Assets } from './asset/Assets';
import type { AssetLease } from './asset/AssetLease';
import type { AssetFieldType } from './scene/scene';
import { componentsBindingAssetTypes, liveAssetBindings, liveAssetUses } from './asset/liveAssetBindings';
import type { SurfaceUse } from './asset/surfaceTextureUses';
import { migrateLiveBindings } from './asset/liveAssetRebind';
import { boundValueIn } from './asset/leaseBindings';
import { log } from './util/logger';

function firstBindingUse(world: World, { type, oldValue }: BindingChange): SurfaceUse | undefined {
    const bindings = liveAssetBindings(world, type, oldValue);
    const first = bindings.next();
    if (first.done) return;
    if ((type === 'texture' || type === 'material') && first.value.measuresTextureDensity) {
        for (const binding of bindings) if (!binding.measuresTextureDensity) return 'full';
        return 'mesh';
    }
    return 'full';
}

/**
 * The second barrier of an update. `Assets.applyUpdate` resolves when the ASSET
 * graph has caught up; the bindings that read it move on a frame, so a paused
 * app converges when it resumes and this is how to wait for that.
 *
 * @beta
 */
export interface LiveBindingsData {
    /** Resolves once every ended era seen so far has been migrated onto its
     *  replacement, or given up on. Needs the app to be ticking. */
    settled(): Promise<void>;
}

/** The per-App live-binding coordinator, for a game or host that has to know
 *  when the world has caught up with an update.
 *
 * @beta
 */
export const LiveBindings = defineResource<LiveBindingsData>(null!, 'LiveBindings');

interface BindingChange {
    ref: string;
    type: AssetFieldType;
    oldValue: number | string;
    normal?: boolean;
}

interface BindingQueue {
    epoch: number;
    pending: BindingChange[];
    ready: Array<{ change: BindingChange; lease: AssetLease }>;
    reloading: number;
    waiting: Array<() => void>;
}

export function installHotUpdateRebind(app: App, assets: Assets): LiveBindingsData {
    const newQueue = (): BindingQueue => ({ epoch: assets.epoch, pending: [], ready: [], reloading: 0, waiting: [] });
    let active = newQueue();
    const converged = ({ pending, ready, reloading }: BindingQueue): boolean =>
        !assets.assetGraphPending && pending.length === 0 && ready.length === 0 && reloading === 0;

    function releaseObsolete(lease: AssetLease): void {
        try { lease.release(); }
        catch (error) { log.warn('asset', 'hot-update rebind: could not release an obsolete replacement', error); }
    }

    function currentQueue(): BindingQueue {
        while (active.epoch !== assets.epoch) {
            const retired = active;
            // Lease disposal can invoke an unloader synchronously. New work
            // raised from it belongs to the new queue.
            active = newQueue();
            retired.pending.length = 0;
            for (const { lease } of retired.ready.splice(0)) releaseObsolete(lease);
            for (const wake of retired.waiting.splice(0)) wake();
        }
        return active;
    }

    assets.onInvalidate((event) => {
        // The type vocabulary is one: what a loader answers to is what a field
        // declares. A ref-bound asset reports one too, and has nothing to move.
        const type = event.type as AssetFieldType;
        if (!assets.handleBoundTypes().includes(type)) return;
        const oldValue = boundValueIn(event.oldValue);
        if ((typeof oldValue === 'number' || typeof oldValue === 'string') && oldValue) {
            const epoch = assets.epoch;
            const queue = currentQueue();
            if (queue.epoch === epoch) queue.pending.push({ ref: event.bindingRef ?? event.ref, type, oldValue });
        }
    });

    function publish(world: World, queue: BindingQueue, change: BindingChange, lease: AssetLease): void {
        try {
            if (queue.epoch !== assets.epoch) return;
            const { ref, type, oldValue } = change;
            if (!assets.isCurrentBindingLease(type, ref, lease)) {
                // A second invalidation still owes the original bindings the latest era.
                queue.pending.push(change);
                return;
            }
            const { moved, revisit } = migrateLiveBindings(world, type, oldValue, lease,
                (entity, create, value, preferred) => queue.epoch === assets.epoch
                    ? assetScopeForEntity(app, assets, entity, type, value, create, preferred) : null, change.normal);
            if (queue.epoch !== assets.epoch) return;
            if (revisit) queue.pending.push(change);
            else if (!moved) log.warn('asset', `hot-update rebind: placed nothing for "${type}" at ${String(oldValue)}`);
        } finally {
            lease.release();
        }
    }

    function startReloads(world: World, queue: BindingQueue, canAdvance: () => boolean): void {
        const { pending, ready } = queue;
        function reload(change: BindingChange, use: SurfaceUse): void {
            const { ref, type } = change;
            queue.reloading++;
            const replacement = type === 'texture' || type === 'material'
                ? assets.acquireSurfaceBinding(type, ref, use) : assets.acquireTyped(type, ref);
            void replacement.then(
                lease => {
                    if (queue.epoch === assets.epoch) ready.push({ change, lease });
                    else releaseObsolete(lease);
                },
                error => {
                    if (queue.epoch === assets.epoch) log.warn('asset', `hot-update rebind: reloading "${ref}" failed; its holders keep the asset they have`, error);
                },
            ).finally(() => { queue.reloading--; });
        }
        let uses: ReturnType<typeof liveAssetUses> | undefined;
        let remaining = 0, version = 0;
        let stop: (() => void) | undefined;
        try {
            while (canAdvance() && pending.length > 0) {
                if (uses && version !== world.getWorldVersion()) uses = undefined;
                const split = pending[0].type === 'texture' && linearColorSpace();
                if ((pending.length > 1 || split) && (!uses || remaining === 0)) {
                    // Loader callbacks may change the world synchronously. Discard
                    // the snapshot on writes and membership changes before using it again.
                    stop ??= world.onAssetFieldsChanged(() => { uses = undefined; });
                    version = world.getWorldVersion();
                    uses = liveAssetUses(world, pending);
                    remaining = pending.length;
                }
                const change = pending.shift()!;
                const { ref, type, oldValue } = change;
                const batch = uses && remaining > 0;
                const consumers = batch ? uses?.get(type)?.get(oldValue) : undefined;
                const use = batch ? consumers?.use : firstBindingUse(world, change);
                if (remaining > 0) remaining--;
                if (!use) {
                    log.warn('asset', `hot-update rebind: nothing holds "${ref}" (${type}) at ${String(oldValue)}`);
                    continue;
                }
                if (split && consumers?.normals && change.normal === undefined) {
                    const numeric = assets.normalMapBinding(ref);
                    if (numeric !== ref) {
                        reload({ ...change, ref: numeric, normal: true }, 'mesh');
                        if (consumers.normals === 'shared') reload({ ...change, normal: false }, use);
                        continue;
                    }
                }
                reload(change, use);
            }
        } finally { stop?.(); }
    }

    app.addSystemToSchedule(Schedule.Update, defineSystem(
        [GetWorld()],
        (world) => {
            const queue = currentQueue();
            const { ready } = queue;
            // A directly changed handle can be invalidated before its registry
            // inputs have published new versions. Keep the old binding until
            // the dependency graph has settled, including changes started by a write.
            const canAdvance = () => queue.epoch === assets.epoch && !assets.assetGraphPending;
            while (canAdvance() && ready.length > 0) {
                const { change, lease } = ready.shift()!;
                try {
                    publish(world, queue, change, lease);
                } catch (error) {
                    log.warn('asset', `hot-update rebind: could not finish publishing "${change.ref}"`, error);
                }
            }
            startReloads(world, queue, canAdvance);
            const current = currentQueue();
            if (current.waiting.length && converged(current)) for (const wake of current.waiting.splice(0)) wake();
        },
        {
            name: 'HotUpdateRebindSystem',
            touches: () => ({ writes: componentsBindingAssetTypes(app.world, assets.handleBoundTypes()) }),
        },
    ));

    const coordinator: LiveBindingsData = {
        settled: () => {
            const queue = currentQueue();
            return converged(queue) ? Promise.resolve() : new Promise<void>(resolve => { queue.waiting.push(resolve); });
        },
    };
    app.insertResource(LiveBindings, coordinator);
    return coordinator;
}
