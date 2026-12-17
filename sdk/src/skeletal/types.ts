// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    skeletal/types.ts
 * @brief   What a caller can ask of any skeletal runtime the engine hosts.
 *
 * The intersection of Spine and DragonBones, not the union: features only one
 * runtime has stay on its own controller.
 */
import type { MeshBatchVisitor } from './meshBatches';

/** One bone of a posed skeleton, in the skeleton's own space. */
export interface SkeletalBone {
    name: string;
    /** Index of the parent in the same list; -1 for a root. */
    parent: number;
    x: number;
    y: number;
    degrees: number;
    length: number;
}

/** A skeleton's bones as drawn this frame, with the scale and flips the draw applies. */
export interface SkeletalBoneTree {
    bones: SkeletalBone[];
    scale: number;
    flipX: boolean;
    flipY: boolean;
}

export interface SkeletalBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface SkeletalController {
    /** Why the last call that could fail did. Empty when it did not. */
    getLastError(): string;

    /** Drop a loaded file and every instance built from it. */
    unloadSkeleton(handle: number): void;

    destroyInstance(instanceId: number): void;

    /** Advance by `dt` seconds and re-pose. Geometry is read back after this. */
    update(instanceId: number, dt: number): void;

    getAnimations(instanceId: number): string[];

    /** Where the posed skeleton currently is, in its own units. */
    getBounds(instanceId: number): SkeletalBounds;

    /** Visit the posed geometry; views live only for the duration of each call. */
    forEachMeshBatch(instanceId: number, cb: MeshBatchVisitor): void;
}

export type { MeshBatchVisitor };
