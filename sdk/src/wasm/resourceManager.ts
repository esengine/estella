// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { CppResourceManager, ESEngineModule } from '../wasm';
import { WasmBridge } from './WasmBridge';
import { clearTextureRefills } from './textureRefill';
export { provideTextureContent, textureRefill, withdrawTextureContent, type TextureRefill } from './textureRefill';

export interface TextureDimensions {
    width: number;
    height: number;
}

/**
 * The ResourceManager is an embind object with no heap or onAbort, so the main
 * module is its abort authority. Proxying it is safe: methods run with the real
 * instance as `this`.
 */
class ResourceManagerBridge extends WasmBridge<CppResourceManager> {
    protected readonly label = 'resourceManager';
}

const bridge = new ResourceManagerBridge();
let rm_: CppResourceManager | null = null;
const dimsCache_ = new Map<number, TextureDimensions>();

/** @internal Wired by the engine plugins — not part of the public API. */
export function initResourceManager(rm: CppResourceManager, module?: ESEngineModule): void {
    // Production (corePlugin) passes the main module → guarded calls. Tests pass
    // only a mock rm → kept raw (unguarded), since they don't exercise abort.
    if (module) {
        bridge.connect(rm, module);
        rm_ = bridge.module;
    } else {
        bridge.disconnect();
        rm_ = rm;
    }
    dimsCache_.clear();
    clearTextureRefills();
}

export function shutdownResourceManager(): void {
    bridge.disconnect();
    rm_ = null;
    dimsCache_.clear();
    clearTextureRefills();
}

export function getResourceManager(): CppResourceManager | null {
    return rm_;
}

export function requireResourceManager(): CppResourceManager {
    if (!rm_) {
        throw new Error('ResourceManager not initialized. Call initResourceManager() first.');
    }
    return rm_;
}

/**
 * Resident GPU-texture byte budget; above it the pool evicts least recently used
 * unreferenced textures. `0` frees a texture as soon as its refcount hits zero.
 * Applied from `RuntimeConfig.textureCacheBudget` at startup.
 */
export function setTextureBudget(bytes: number): void {
    requireResourceManager().setTextureBudget(Math.max(0, Math.floor(bytes)));
}

/**
 * Warn once when the CPU copies the graphics device keeps to survive a GPU loss
 * ({@link ResourceStats.retainedBytes}) grow past `bytes`; 0 never warns. The
 * engine applies `RuntimeConfig.retainedBudget` at startup.
 */
export function setRetainedBudget(bytes: number): void {
    requireResourceManager().setRetainedBudget?.(Math.max(0, Math.floor(bytes)));
}

/** GPU resource counts + texture residency figures. See {@link getResourceStats}. */
export interface ResourceStats {
    shaderCount: number;
    textureCount: number;
    vertexBufferCount: number;
    indexBufferCount: number;
    cacheHits: number;
    cacheMisses: number;
    /** Resident texture bytes (RGBA8 estimate) — held + evictable entries. */
    textureBytes: number;
    /** The texture pool's resident-byte budget (0 = eviction off). */
    textureBudget: number;
    /** Cached refCount==0 textures awaiting revive or eviction. */
    textureEvictableCount: number;
    /** CPU copies the graphics device keeps so content survives a device loss. */
    retainedBytes: number;
}

/** GPU resource usage, for sizing the texture budget; null when the resource manager is not initialized. */
export function getResourceStats(): ResourceStats | null {
    if (!rm_ || typeof rm_.getResourceStats !== 'function') return null;
    return rm_.getResourceStats();
}

/**
 * Free every evictable cached texture; held textures and the budget stay. The
 * engine calls it on OS memory warnings. Returns how many were freed.
 */
export function trimTextureCache(): number {
    if (!rm_ || typeof rm_.trimTextureCache !== 'function') return 0;
    return rm_.trimTextureCache();
}

export function evictTextureDimensions(handle: number): void {
    dimsCache_.delete(handle);
}

export function getTextureDimensions(handle: number): TextureDimensions | null {
    if (!handle) return null;
    const cached = dimsCache_.get(handle);
    if (cached) return cached;
    if (!rm_) return null;
    const dims = rm_.getTextureDimensions(handle);
    if (dims) dimsCache_.set(handle, dims);
    return dims;
}
