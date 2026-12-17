// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    censusProbes.ts
 * @brief   The engine's own census probes — one place that knows which of the
 *          engine's counters obey a conservation law and which are caches.
 *
 * Installed by a call, never a side-effect import, which the bundler would drop. A probe returns `undefined`
 * rather than zeros when its subsystem is absent: zeros would show a leak as a clean fall to zero.
 */
import { registerCensusProbe, counter } from './censusRegistry';
import type { CensusContext, CensusEntry, CensusTier } from './censusTypes';
import { liveEmitterHandlers } from '../ecs/emitter';
import { liveDomListeners } from '../util/listeners';
import { getResourceManager } from '../wasm/resourceManager';
import type { World } from '../ecs/world';
import type { ESEngineModule } from '../wasm';

function worldOf(ctx: CensusContext): World | undefined {
    return ctx.world ?? ctx.app?.world;
}

function moduleOf(ctx: CensusContext): ESEngineModule | null {
    return ctx.module ?? ctx.app?.wasmModule ?? null;
}

/**
 * By resource name, not token: importing tokens would pull every plugin (Box2D included) into the census's
 * import graph and make a cycle for anything registering a probe.
 */
function resource<T>(ctx: CensusContext, name: string): T | undefined {
    return ctx.app?.getResourceByName(name) as T | undefined;
}

/** Idempotent: probes are keyed by id. */
export function installBuiltinCensusProbes(): void {
    // =============================================================================
    // ECS
    // =============================================================================

    registerCensusProbe({
        id: 'ecs',
        read(ctx) {
            const world = worldOf(ctx);
            if (!world) return undefined;
            const s = world.getStorageSizes();
            return [
                counter('ecs.entities', s.entities, 'conserved'),
                counter('ecs.scriptRows', s.scripts.rows, 'conserved'),
                counter('ecs.scriptEntities', s.scripts.entities, 'conserved'),
                counter('ecs.names', s.names.entities, 'conserved'),
                counter('ecs.spawnCallbacks', s.spawnCallbacks, 'conserved'),
                counter('ecs.despawnCallbacks', s.despawnCallbacks, 'conserved'),
                counter('ecs.changeRows.added', s.changes.addedRows, 'conserved'),
                counter('ecs.changeRows.changed', s.changes.changedRows, 'conserved'),
                // Held for history readers and pruned to their lowest claim: non-zero mid-frame, but must not
                // climb from cycle to cycle.
                counter('ecs.changeRows.removed', s.changes.removedRows, 'bounded'),
                counter('ecs.nameKeys', s.names.names, 'bounded'),
                counter('ecs.scriptStorages', s.scripts.storages, 'bounded'),
                counter('ecs.trackedComponents', s.changes.tracked, 'bounded'),
                counter('ecs.queryCacheEntries', s.queryCacheEntries, 'bounded'),
                counter('ecs.indexSlots', s.indexSlots, 'bounded'),
            ];
        },
    });

    // =============================================================================
    // Subscriptions
    // =============================================================================

    registerCensusProbe({
        id: 'events',
        read() {
            return [
                counter('events.emitterHandlers', liveEmitterHandlers(), 'conserved'),
                counter('events.domListeners', liveDomListeners(), 'conserved'),
            ];
        },
    });

    // =============================================================================
    // Renderer
    // =============================================================================

    registerCensusProbe({
        id: 'render',
        read(ctx) {
            const module = moduleOf(ctx);
            if (!module) return undefined;
            const out: CensusEntry[] = [];

            const live = module.renderer_getLiveObjects?.();
            if (live) {
                out.push(
                    counter('render.gl.buffers', live.buffers, 'conserved'),
                    counter('render.gl.textures', live.textures, 'conserved'),
                    counter('render.gl.programs', live.programs, 'conserved'),
                    counter('render.gl.renderTargets', live.renderTargets, 'conserved'),
                    // A readback is a request awaiting collection; at rest there are none.
                    counter('render.gl.readbacks', live.readbacks, 'conserved'),
                    counter('render.gl.layouts', live.layouts, 'bounded'),
                    counter('render.gl.pipelines', live.pipelines, 'bounded'),
                );
            }

            const stats = getResourceManager()?.getResourceStats();
            if (stats) {
                out.push(
                    counter('render.rm.textures', stats.textureCount, 'bounded'),
                    counter('render.rm.shaders', stats.shaderCount, 'bounded'),
                    counter('render.rm.vertexBuffers', stats.vertexBufferCount, 'bounded'),
                    counter('render.rm.indexBuffers', stats.indexBufferCount, 'bounded'),
                    counter('render.rm.textureBytes', stats.textureBytes, 'bounded', 'bytes'),
                    counter('render.rm.evictable', stats.textureEvictableCount, 'info'),
                    counter('render.rm.retainedBytes', stats.retainedBytes, 'bounded', 'bytes'),
                );
            }

            return out.length > 0 ? out : undefined;
        },
    });

    // =============================================================================
    // Assets
    // =============================================================================

    type AssetSizes = ReturnType<import('../asset/Assets').Assets['sizes']>;

    registerCensusProbe({
        id: 'asset',
        read(ctx) {
            const assets = resource<{ sizes?: () => AssetSizes }>(ctx, 'Assets');
            if (!assets?.sizes) return undefined;
            const s = assets.sizes();
            return [
                counter('asset.refCounts', s.refCounts, 'conserved'),
                // References, not keys: a key whose count runs away is still one key.
                counter('asset.refRows', s.refRows, 'conserved'),
                counter('asset.handlePaths', s.handlePaths, 'conserved'),
                counter('asset.trackedRefRows', s.trackedRefRows, 'conserved'),
                counter('asset.invalidateListeners', s.invalidateListeners, 'conserved'),
                // Zero at rest: a load pending between cycles holds its callbacks and all they closed over.
                counter('asset.pendingLoads', s.pendingLoads, 'conserved'),
                counter('asset.textureCached', s.textureCached, 'bounded'),
                counter('asset.genericCached', s.genericCached, 'bounded'),
                counter('asset.genericCaches', s.genericCaches, 'bounded'),
            ];
        },
    });

    // =============================================================================
    // Physics — only present once the side module is loaded
    // =============================================================================

    interface PhysicsCensusModule {
        _physics_getBodyCount?(): number;
        _physics_getShapeCount?(): number;
        _physics_getJointCount?(): number;
        _physics_getTrackingRows?(): number;
        _physics_getDynamicBodyCount?(): number;
    }

    registerCensusProbe({
        id: 'physics',
        read(ctx) {
            const m = resource<{ module: PhysicsCensusModule | null }>(ctx, 'Physics2DRuntime')?.module;
            if (!m?._physics_getBodyCount) return undefined;
            return [
                counter('physics.bodies', m._physics_getBodyCount(), 'conserved'),
                counter('physics.shapes', m._physics_getShapeCount?.() ?? 0, 'conserved'),
                counter('physics.joints', m._physics_getJointCount?.() ?? 0, 'conserved'),
                counter('physics.trackingRows', m._physics_getTrackingRows?.() ?? 0, 'conserved'),
                counter('physics.dynamicBodies', m._physics_getDynamicBodyCount?.() ?? 0, 'info'),
            ];
        },
    });

    // =============================================================================
    // Heaps
    // =============================================================================

    interface ChromiumMemory {
        usedJSHeapSize: number;
        totalJSHeapSize: number;
    }

    registerCensusProbe({
        id: 'heap',
        read(ctx) {
            const out: CensusEntry[] = [];

            // Judged only where a collection can be forced first, and loosely: the exact malloc counter below is
            // what catches a leak.
            const jsTier: CensusTier = typeof (globalThis as { gc?: unknown }).gc === 'function' ? 'trend' : 'info';

            // performance.memory is Chromium only; Node answers through process.memoryUsage.
            const mem = (performance as unknown as { memory?: ChromiumMemory }).memory;
            if (mem && typeof mem.usedJSHeapSize === 'number') {
                out.push(counter('js.heapUsed', mem.usedJSHeapSize, jsTier, 'bytes'));
            } else {
                const proc = (globalThis as { process?: { memoryUsage?: () => { heapUsed: number; external: number } } }).process;
                const usage = proc?.memoryUsage?.();
                if (usage) {
                    out.push(
                        counter('js.heapUsed', usage.heapUsed, jsTier, 'bytes'),
                        counter('js.external', usage.external, jsTier, 'bytes'),
                    );
                }
            }

            const module = moduleOf(ctx);
            const heap = (module as { HEAPU8?: Uint8Array } | null)?.HEAPU8;
            if (heap) {
                // Reserved, not used: emscripten's heap only grows. A step that keeps repeating is the leak.
                out.push(counter('wasm.heapReserved', heap.length, 'bounded', 'bytes'));
            }
            const mallocBytes = module?.es_getMallocBytes?.();
            if (typeof mallocBytes === 'number') {
                // Exact, and it falls when memory is returned. Bounded rather than conserved only because
                // allocator free-lists legitimately settle.
                out.push(counter('wasm.mallocBytes', mallocBytes, 'bounded', 'bytes'));
            }

            return out.length > 0 ? out : undefined;
        },
    });
}
