// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    spineMetrics.ts
 * @brief   What one runtime's frame cost, per runtime rather than per entity.
 *
 * Fine-grained work is counted, coarse phases are timed: a clock read per ABI
 * crossing would cost more than what it measures. So `readback` is one timed
 * phase; sdk/benchmarks/spine-readback-phases.bench.ts splits it.
 */

/**
 * What one skeleton's clipping costs, in work rather than time. Kept as separate
 * facts because they grow differently: `rawVertices` prices opening a region,
 * `edgeWork` the cut (triangles x edges), amplification what later stages get.
 */
export interface SpineClipBudget {
    /** The polygon as authored; fixed by the attachment, not the pose. */
    rawVertices: number;
    /** Convex pieces it decomposed into. More than one means concave. */
    pieces: number;
    /** Edges across those pieces: what a cut is charged per triangle. */
    effectiveEdges: number;

    candidateTriangles: number;
    /** Candidates whose bounds could not meet the region. */
    rejectedTriangles: number;
    /** Candidates wholly inside a convex region, passed through untouched. */
    bypassedTriangles: number;
    /** Candidates the cut actually ran on; the only ones charged. */
    chargedTriangles: number;
    /** Sum of charged triangles x the edges of the region charging them. */
    edgeWork: number;

    inputVertices: number;
    outputVertices: number;
    outputTriangles: number;
    /** The cut rebuilds every triangle's own vertices, so shared vertices are lost. */
    vertexAmplification: number;
    triangleAmplification: number;
}

/** Every crossing a frame made into the module, by what it asked for. */
export interface SpineAbiCounts {
    pose: number;
    /** Crossings that resolved world transforms. */
    world: number;
    batchCount: number;
    vertexCount: number;
    indexCount: number;
    batchData: number;
    batchColor: number;
    malloc: number;
    free: number;
    submit: number;
}

export interface SpineByteCounts {
    /** Read out of the module's heap by the walk. */
    wasmRead: number;
    /** Written into the engine core's heap for submission. */
    coreWrite: number;
    /** Handed out by the module's allocator for one frame's batches. */
    scratchAllocated: number;
}

/**
 * A frame's posing, as what was asked for rather than what was called.
 * `renderCulled` counts per (entity, camera), so it is not a count of deferred
 * world poses.
 */
export interface SpinePoseCounts {
    logicalUpdates: number;
    worldMaterializations: number;
    worldAlreadyCurrent: number;
    meshExtractions: number;
    renderCulled: number;
}

/** One runtime's frame, mutated in place so measuring allocates nothing. */
export interface SpineFrameMetrics {
    frame: number;
    entities: number;
    residencies: number;
    meshBatches: number;
    vertices: number;
    indices: number;
    abi: SpineAbiCounts;
    pose: SpinePoseCounts;
    bytes: SpineByteCounts;
    /** Milliseconds. `readback` is the whole extract+submit pass. */
    time: { pose: number; readback: number; total: number };
}

export function newSpineFrameMetrics(): SpineFrameMetrics {
    return {
        frame: 0, entities: 0, residencies: 0, meshBatches: 0, vertices: 0, indices: 0,
        abi: { pose: 0, world: 0, batchCount: 0, vertexCount: 0, indexCount: 0, batchData: 0, batchColor: 0, malloc: 0, free: 0, submit: 0 },
        pose: { logicalUpdates: 0, worldMaterializations: 0, worldAlreadyCurrent: 0, meshExtractions: 0, renderCulled: 0 },
        bytes: { wasmRead: 0, coreWrite: 0, scratchAllocated: 0 },
        time: { pose: 0, readback: 0, total: 0 },
    };
}

/** Start a frame's counts over, keeping the object. */
export function beginSpineFrame(m: SpineFrameMetrics): void {
    m.frame++;
    m.entities = 0; m.residencies = 0; m.meshBatches = 0; m.vertices = 0; m.indices = 0;
    m.abi.pose = 0; m.abi.world = 0; m.abi.batchCount = 0; m.abi.vertexCount = 0; m.abi.indexCount = 0;
    m.abi.batchData = 0; m.abi.batchColor = 0; m.abi.malloc = 0; m.abi.free = 0; m.abi.submit = 0;
    m.bytes.wasmRead = 0; m.bytes.coreWrite = 0; m.bytes.scratchAllocated = 0;
    m.pose.logicalUpdates = 0; m.pose.worldMaterializations = 0;
    m.pose.worldAlreadyCurrent = 0; m.pose.meshExtractions = 0; m.pose.renderCulled = 0;
    m.time.pose = 0; m.time.readback = 0; m.time.total = 0;
}

/** Counters incremented where the crossings happen; shared by every skeletal runtime. */
export interface SkeletalProbe {
    meshBatches: number;
    vertices: number;
    indices: number;
    abi: SpineAbiCounts;
    bytes: SpineByteCounts;
}

/** The last N frames of one number, kept whole because a mean hides the frame that missed. */
export class SpineTimeWindow {
    private samples_: Float64Array;
    private count_ = 0;
    private at_ = 0;
    private scratch_: Float64Array;

    constructor(readonly capacity = 120) {
        this.samples_ = new Float64Array(capacity);
        this.scratch_ = new Float64Array(capacity);
    }

    push(ms: number): void {
        this.samples_[this.at_] = ms;
        this.at_ = (this.at_ + 1) % this.capacity;
        if (this.count_ < this.capacity) this.count_++;
    }

    get size(): number {
        return this.count_;
    }

    /** Allocates one object per call; meant for diagnostics, not per frame. */
    stats(): { last: number; mean: number; p50: number; p95: number; max: number } {
        if (this.count_ === 0) return { last: 0, mean: 0, p50: 0, p95: 0, max: 0 };
        const sorted = this.scratch_.subarray(0, this.count_);
        sorted.set(this.samples_.subarray(0, this.count_));
        sorted.sort();
        let sum = 0;
        for (let i = 0; i < this.count_; i++) sum += sorted[i];
        const at = (q: number) => sorted[Math.min(this.count_ - 1, Math.floor(q * this.count_))];
        return {
            last: this.samples_[(this.at_ - 1 + this.capacity) % this.capacity],
            mean: sum / this.count_,
            p50: at(0.5),
            p95: at(0.95),
            max: sorted[this.count_ - 1],
        };
    }
}
