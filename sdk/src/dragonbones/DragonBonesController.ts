// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    dragonbones/DragonBonesController.ts
 * @brief   One loaded DragonBones module, driven from TypeScript.
 *
 * Implements SkeletalController, plus what only DragonBones has: a file holds
 * several armatures (`getArmatures`), and crossfades are per play (`fadeIn`).
 */
import { forEachMeshBatch, type MeshBatchVisitor } from '../skeletal/meshBatches';
import type { SkeletalBone, SkeletalBounds, SkeletalController } from '../skeletal/types';
import type { DragonBonesWasmModule, DragonBonesWrappedAPI } from './DragonBonesModuleLoader';
import { withMalloc } from '../wasm/wasmScratch';
import { encodeUtf8 } from '../util/utf8';
import { log } from '../util/logger';

/** Parse a `["a","b"]` the module published; a malformed one is no names, not a throw. */
function parseNames(json: string): string[] {
    try {
        const parsed: unknown = JSON.parse(json);
        return Array.isArray(parsed) ? (parsed as string[]) : [];
    } catch {
        return [];
    }
}

export class DragonBonesModuleController implements SkeletalController {
    private readonly raw_: DragonBonesWasmModule;
    private readonly api_: DragonBonesWrappedAPI;

    constructor(raw: DragonBonesWasmModule, api: DragonBonesWrappedAPI) {
        this.raw_ = raw;
        this.api_ = api;
    }

    // — Resources ————————————————————————————————————————————————————————————

    /**
     * Parse a skeleton and its atlas together; -1 on failure, with the reason in
     * {@link getLastError}. Both are copied into the heap as terminated strings.
     */
    loadSkeleton(skeletonData: Uint8Array | string, atlasJson: string): number {
        const skeleton = typeof skeletonData === 'string'
            ? encodeUtf8(skeletonData)
            : skeletonData;
        const atlas = encodeUtf8(atlasJson);

        return withMalloc(this.raw_, skeleton.length + atlas.length, basePtr => {
            const skeletonPtr = basePtr;
            const atlasPtr = basePtr + skeleton.length;
            this.raw_.HEAPU8.set(skeleton, skeletonPtr);
            this.raw_.HEAPU8.set(atlas, atlasPtr);
            return this.api_.loadSkeleton(skeletonPtr, skeleton.length, atlasPtr, atlas.length);
        });
    }

    getLastError(): string {
        return this.api_.getLastError();
    }

    unloadSkeleton(handle: number): void {
        this.api_.unloadSkeleton(handle);
    }

    /** The armatures this file holds. */
    getArmatures(handle: number): string[] {
        return parseNames(this.api_.getArmatures(handle));
    }

    /** The image the atlas expects, so the caller knows what to upload. */
    getAtlasImageName(handle: number): string {
        return this.api_.getAtlasImageName(handle);
    }

    /** Bind the uploaded page. Safe after instances exist: the module invalidates them. */
    setAtlasTexture(handle: number, textureId: number): void {
        this.api_.setAtlasTexture(handle, textureId);
    }

    // — Instances ————————————————————————————————————————————————————————————

    /** -1 when the file holds no armature by that name (see {@link getArmatures}). */
    createInstance(skeletonHandle: number, armatureName: string): number {
        const id = this.api_.createInstance(skeletonHandle, armatureName);
        if (id < 0) log.warn('dragonbones', `createInstance failed: ${this.getLastError()}`);
        return id;
    }

    destroyInstance(instanceId: number): void {
        this.api_.destroyInstance(instanceId);
    }

    // — Animation ————————————————————————————————————————————————————————————

    /** `loop` false plays once; DragonBones counts plays, where 0 means forever. */
    play(instanceId: number, animation: string, loop = true): boolean {
        return this.api_.playAnimation(instanceId, animation, loop ? 0 : 1) !== 0;
    }

    /** Crossfade into `animation` over `fadeSeconds`. */
    fadeIn(instanceId: number, animation: string, fadeSeconds: number, loop = true): boolean {
        return this.api_.fadeInAnimation(instanceId, animation, fadeSeconds, loop ? 0 : 1) !== 0;
    }

    stop(instanceId: number, animation = ''): void {
        this.api_.stopAnimation(instanceId, animation);
    }

    setTimeScale(instanceId: number, scale: number): void {
        this.api_.setTimeScale(instanceId, scale);
    }

    /** Tint, multiplied onto each slot's authored colour — opaque white is "as drawn". */
    setColor(instanceId: number, r: number, g: number, b: number, a: number): void {
        this.api_.setColor(instanceId, r, g, b, a);
    }

    update(instanceId: number, dt: number): void {
        this.api_.update(instanceId, dt);
    }

    getAnimations(instanceId: number): string[] {
        return parseNames(this.api_.getAnimations(instanceId));
    }

    /**
     * The armature's bones as posed now, in the geometry's y-up space: name, parent
     * (-1 for a root), start, direction in degrees, length. Null from an older module. @experimental
     */
    getBoneTree(instanceId: number): SkeletalBone[] | null {
        const api = this.api_;
        if (!api.getBones || !api.getBonePoses) return null;
        const names = parseNames(api.getBones(instanceId));
        if (names.length === 0) return [];
        return withMalloc(this.raw_, names.length * 5 * 4, (ptr) => {
            const n = api.getBonePoses!(instanceId, ptr, names.length);
            const heap = this.raw_.HEAPF32;
            const out: SkeletalBone[] = [];
            for (let i = 0; i < n; i++) {
                const at = (ptr >> 2) + i * 5;
                out.push({
                    name: names[i]!, parent: heap[at]! | 0,
                    x: heap[at + 1]!, y: heap[at + 2]!, degrees: heap[at + 3]!, length: heap[at + 4]!,
                });
            }
            return out;
        });
    }

    // — Geometry ————————————————————————————————————————————————————————————

    getBounds(instanceId: number): SkeletalBounds {
        return withMalloc(this.raw_, 16, ptr => {
            this.api_.getBounds(instanceId, ptr, ptr + 4, ptr + 8, ptr + 12);
            const f = this.raw_.HEAPF32;
            return {
                x: f[ptr >> 2],
                y: f[(ptr + 4) >> 2],
                width: f[(ptr + 8) >> 2],
                height: f[(ptr + 12) >> 2],
            };
        });
    }

    forEachMeshBatch(instanceId: number, cb: MeshBatchVisitor): void {
        forEachMeshBatch(this.raw_, this.api_, instanceId, cb);
    }

    /** The DragonBones data format this module reads. */
    runtimeVersion(): number {
        return this.api_.runtimeVersion();
    }
}
