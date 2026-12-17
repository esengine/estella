// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { flushEngineStamps } from '../ecs/engineStamps';
import type { CppRegistry } from '../wasm';
import type { EngineApi } from '../ecs/bridge/engineApi';
import type { Entity } from '../types';
import { defineResource } from '../ecs/resource';

/** One simulated point of a chain. */
export interface SpringBoneParticle {
    /** Simulated position, in world units. */
    position: [number, number, number];
    /** Where the animation puts it. */
    pose: [number, number, number];
    /** -1 for the chain's root. */
    parent: number;
}

/**
 * Per-app spring-bone API over the registry-scoped C++ system, so two Apps (editor
 * tabs) simulate independent chains. Reach it with `Res(SpringBoneRes)` or
 * `app.getResource(SpringBoneRes)`.
 */
export class SpringBoneAPI {
    private readonly module_: NonNullable<EngineApi>;
    private readonly registry_: CppRegistry;

    constructor(module: NonNullable<EngineApi>, registry: CppRegistry) {
        this.module_ = module;
        this.registry_ = registry;
    }

    /** Step every chain's springs toward the animated pose, then turn the bones to match. */
    update(dt: number): void {
        // The update composes world transforms from write stamps; flush script writes first.
        flushEngineStamps(this.registry_);
        this.module_.springbone_update?.(this.registry_, dt);
    }

    /** A chain's particles as the engine has them now, for an editor to draw. Empty before the first step. */
    snapshot(root: Entity): SpringBoneParticle[] {
        const count = this.module_.springbone_snapshot?.(this.registry_, root as number) ?? 0;
        if (!count) return [];
        const ptr = this.module_.springbone_snapshotDataInWorld
            ? this.module_.springbone_snapshotDataInWorld(this.registry_)
            : this.module_.springbone_snapshotData?.();
        const heap = this.module_.HEAPF32;
        if (!ptr || !heap) return [];
        const out: SpringBoneParticle[] = [];
        for (let i = 0; i < count; i++) {
            const k = ptr / 4 + i * 7;
            out.push({
                position: [heap[k]!, heap[k + 1]!, heap[k + 2]!],
                pose: [heap[k + 3]!, heap[k + 4]!, heap[k + 5]!],
                parent: heap[k + 6]!,
            });
        }
        return out;
    }

    /** Restore a chain's animated bones and forget its state, as an editor preview ends. */
    release(root: Entity): void {
        this.module_.springbone_release?.(this.registry_, root as number);
    }

    /** Snap a chain to its animated pose next frame (a teleport, a respawn). */
    reset(root: Entity): void {
        this.module_.springbone_reset?.(this.registry_, root as number);
    }
}

export const SpringBoneRes = defineResource<SpringBoneAPI>(null!, 'SpringBone');
