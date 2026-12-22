// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** @file  The optional features a WebGPU device is created with; unrequested ones fail late and silently. */

/** Optional device features the engine uses when the adapter has them. */
export const ENGINE_WEBGPU_FEATURES = [
    // Compressed textures: the cook ships KTX2, and which family a device can
    // sample decides what the transcoder targets.
    'texture-compression-astc',
    'texture-compression-bc',
    'texture-compression-etc2',
    // Scene colour in four bytes at the levels that ask for it (packedSceneColor); absent, it stays in eight.
    'rg11b10ufloat-renderable',
    // GPU timing for the profiler; absent, the backend reports no GPU time.
    'timestamp-query',
] as const;

/** An adapter, as far as this needs to know it. */
export interface WebGPUAdapterLike {
    readonly features?: { has(name: string): boolean };
}

/** The subset of {@link ENGINE_WEBGPU_FEATURES} this adapter actually offers. */
export function engineWebGPUFeatures(adapter: WebGPUAdapterLike): string[] {
    return ENGINE_WEBGPU_FEATURES.filter((f) => adapter.features?.has(f) ?? false);
}
