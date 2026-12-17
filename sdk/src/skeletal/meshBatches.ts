// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    skeletal/meshBatches.ts
 * @brief   Reading posed geometry back out of a skeletal side module.
 *
 * Written against the readback entry points SkeletalModule.hpp packs, so Spine and
 * DragonBones share it. Callback views point into the module's scratch heap and die
 * when the call returns, so nothing allocates a typed array per batch per frame.
 */
import { withMalloc, withScratch } from '../wasm/wasmScratch';
import type { SkeletalProbe } from '../spine/spineMetrics';

/** The heap a module marshals through. */
export interface SkeletalHeap {
    _malloc(size: number): number;
    _free(ptr: number): void;
    HEAPU8: Uint8Array;
    HEAPU32: Uint32Array;
}

/** The four readback entry points, however a module spells them. */
export interface MeshBatchSource {
    getMeshBatchCount(instanceId: number): number;
    getMeshBatchColorPremultiplied?(instanceId: number, batchIndex: number): number;
    getMeshBatchVertexCount(instanceId: number, batchIndex: number): number;
    getMeshBatchIndexCount(instanceId: number, batchIndex: number): number;
    getMeshBatchData(
        instanceId: number, batchIndex: number,
        verticesPtr: number, indicesPtr: number, textureIdPtr: number, blendModePtr: number,
    ): void;
}

export type MeshBatchVisitor = (
    vertBytes: Uint8Array, indexBytes: Uint8Array,
    vertexCount: number, indexCount: number,
    textureId: number, blendMode: number, premultipliedColor?: boolean,
) => void;

/** Interleaved x,y,u,v,r,g,b,a — the layout every skeletal module writes. */
const VERTEX_FLOATS = 8;

/**
 * Visit each posed batch. Views are valid only for the duration of each call.
 * `probe` is counted, never timed: a clock read here would be one per batch.
 */
export function forEachMeshBatch(
    heap: SkeletalHeap,
    api: MeshBatchSource,
    instanceId: number,
    cb: MeshBatchVisitor,
    probe?: SkeletalProbe,
): void {
    const batchCount = api.getMeshBatchCount(instanceId);
    if (probe) probe.abi.batchCount++;
    if (batchCount === 0) return;

    withMalloc(heap, 8, metaPtr => {
        if (probe) { probe.abi.malloc++; probe.abi.free++; probe.bytes.scratchAllocated += 8; }
        const texIdPtr = metaPtr;
        const blendPtr = metaPtr + 4;

        for (let i = 0; i < batchCount; i++) {
            const vertexCount = api.getMeshBatchVertexCount(instanceId, i);
            const indexCount = api.getMeshBatchIndexCount(instanceId, i);
            if (probe) { probe.abi.vertexCount++; probe.abi.indexCount++; }
            if (vertexCount <= 0 || indexCount <= 0) continue;

            const vertByteLen = vertexCount * VERTEX_FLOATS * 4;
            const idxByteLen = indexCount * 2;
            withScratch(heap, alloc => {
                const vertPtr = alloc(vertByteLen);
                const idxPtr = alloc(idxByteLen);
                api.getMeshBatchData(instanceId, i, vertPtr, idxPtr, texIdPtr, blendPtr);
                if (probe) {
                    probe.meshBatches++;
                    probe.vertices += vertexCount;
                    probe.indices += indexCount;
                    probe.abi.batchData++;
                    probe.abi.malloc += 2;
                    probe.abi.free += 2;
                    probe.bytes.scratchAllocated += vertByteLen + idxByteLen;
                    probe.bytes.wasmRead += vertByteLen + idxByteLen;
                }
                const blendMode = heap.HEAPU32[blendPtr >> 2];
                const premultipliedColor = api.getMeshBatchColorPremultiplied
                    ? api.getMeshBatchColorPremultiplied(instanceId, i) !== 0
                    : blendMode === 4 || blendMode === 5;
                if (probe && api.getMeshBatchColorPremultiplied) probe.abi.batchColor++;
                cb(
                    new Uint8Array(heap.HEAPU8.buffer, vertPtr, vertByteLen),
                    new Uint8Array(heap.HEAPU8.buffer, idxPtr, idxByteLen),
                    vertexCount, indexCount,
                    heap.HEAPU32[texIdPtr >> 2],
                    blendMode, premultipliedColor,
                );
            });
        }
    });
}
