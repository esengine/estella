// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sceneStreaming.ts
 * @brief   Proximity-driven scene streaming over the SceneManager primitives.
 *
 * Large/open worlds split into cells, each an additively-loaded scene. A focus
 * point (usually the player/camera) drives which cells are resident: cells within
 * `loadRadius` of the focus are brought in, cells past `unloadRadius` are dropped.
 * The two radii form a hysteresis band so a focus hovering at a boundary does not
 * thrash. This is pure orchestration — it owns no loading itself, only calls the
 * existing `loadAdditive`/`unload`/`sleep`/`wake` primitives.
 */
import { defineResource } from '../ecs/resource';
import { RuntimeConfig } from '../defaults';
import type { World } from '../ecs/world';
import type { Entity } from '../types';

/** A streamable cell: an additive scene with a world-space center + radius. */
export interface StreamCell {
    /** Registered scene name (must be a `SceneManager.register`ed scene). */
    scene: string;
    x: number;
    y: number;
    /** Where the cell sits in depth. Absent = the plane a flat scene draws on. */
    z?: number;
    /** Cell radius in world units; distances are measured to the cell edge. */
    radius: number;
}

export interface StreamDecision {
    toActivate: string[];
    toDeactivate: string[];
}

/**
 * Decide which cells cross the load/unload thresholds this tick. A cell becomes
 * active when its edge is within `loadRadius`; an active cell deactivates only
 * once its edge passes `unloadRadius` (hysteresis). Cells inside the band keep
 * their current state. Pure.
 *
 * A cell is a sphere, not a circle: measuring in two axes makes every floor of a
 * tower the same place, so a world stacked in depth holds all of it resident at
 * once. Both z default to 0, which is where a flat game's cells and focus are —
 * the third term vanishes and the answer is the plane one.
 */
export function computeStreaming(
    cells: Iterable<StreamCell>,
    focusX: number,
    focusY: number,
    loadRadius: number,
    unloadRadius: number,
    active: ReadonlySet<string>,
    focusZ = 0,
): StreamDecision {
    const toActivate: string[] = [];
    const toDeactivate: string[] = [];
    for (const c of cells) {
        const isActive = active.has(c.scene);
        const limit = isActive ? unloadRadius : loadRadius;
        const dx = focusX - c.x, dy = focusY - c.y, dz = focusZ - (c.z ?? 0);
        // The largest axis is a lower bound on the spherical distance.
        // Keep the exact edge calculation when that bound could still fit.
        const lowerEdge = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) - c.radius;
        const edge = lowerEdge > limit ? lowerEdge : Math.max(0, Math.hypot(dx, dy, dz) - c.radius);
        if (isActive) {
            if (edge > limit) toDeactivate.push(c.scene);
        } else if (edge <= limit) {
            toActivate.push(c.scene);
        }
    }
    return { toActivate, toDeactivate };
}

/** Out-of-range cells are fully unloaded, or merely put to sleep (faster wake). */
export type StreamPolicy = 'unload' | 'sleep';

export interface SceneStreamingConfig {
    loadRadius: number;
    /** Clamped up to `loadRadius` if smaller (hysteresis requires unload ≥ load). */
    unloadRadius: number;
    policy?: StreamPolicy;
}

/**
 * The slice of SceneManager the streamer drives. `SceneManagerState` satisfies it
 * structurally; tests inject a recording stub.
 */
export interface SceneStreamHost {
    loadAdditive(name: string): Promise<unknown>;
    unload(name: string): Promise<void>;
    sleep(name: string): void;
    wake(name: string): void;
    isLoaded(name: string): boolean;
    isSleeping(name: string): boolean;
}

export class SceneStreamingController {
    private readonly host_: SceneStreamHost;
    private readonly world_?: World;
    private population_?: symbol;
    private readonly cells_ = new Map<string, StreamCell>();
    /** Cells the controller currently considers in-range (hysteresis state). */
    private readonly active_ = new Set<string>();
    /** Out-of-range scenes kept resident under the sleep policy. */
    private readonly retained_ = new Set<string>();
    /** Cells with an async load/unload in flight, so it isn't issued twice. */
    private readonly inFlight_ = new Set<string>();
    private readonly retryAt_ = new Map<string, number>();
    private focusX_ = 0;
    private focusY_ = 0;
    private focusZ_ = 0;
    private loadRadius_ = 0;
    private unloadRadius_ = 0;
    private policy_: StreamPolicy = 'unload';
    private focusEntity_: { entity: Entity; lifetime?: symbol } | null = null;

    constructor(host: SceneStreamHost, config?: SceneStreamingConfig, world?: World) {
        this.host_ = host;
        this.world_ = world;
        this.population_ = world?.entityLifetime;
        if (config) this.configure(config);
    }

    configure(config: SceneStreamingConfig): void {
        this.loadRadius_ = config.loadRadius;
        this.unloadRadius_ = Math.max(config.loadRadius, config.unloadRadius);
        this.policy_ = config.policy ?? 'unload';
    }

    register(cell: StreamCell): void {
        this.cells_.set(cell.scene, cell);
    }

    unregister(scene: string): void {
        this.cells_.delete(scene);
        this.active_.delete(scene);
        this.retained_.delete(scene);
        this.retryAt_.delete(scene);
    }

    clear(): void {
        this.cells_.clear();
        this.active_.clear();
        this.retained_.clear();
        this.retryAt_.clear();
        // Outstanding operations still own their scene name until they settle.
        this.focusEntity_ = null;
    }

    /** Set the focus directly (or let the streaming system read a focus entity).
     *  @p z defaults to the plane a flat game's cells sit on. */
    setFocus(x: number, y: number, z = 0): void {
        this.focusX_ = x;
        this.focusY_ = y;
        this.focusZ_ = z;
    }

    /** Follow an entity; an attached World retires the binding when its population changes. */
    setFocusEntity(entity: Entity | null): void {
        this.focusEntity_ = entity === null ? null : { entity, lifetime: this.world_?.entityLifetime };
    }

    getFocusEntity(): Entity | null {
        const focus = this.focusEntity_;
        if (!focus) return null;
        if (focus.lifetime !== this.world_?.entityLifetime) {
            this.focusEntity_ = null;
            return null;
        }
        return focus.entity;
    }

    /** Scenes the controller currently holds in-range. */
    getActive(): string[] {
        return [...this.active_];
    }

    /** Reconcile resident cells against the current focus. Idempotent per tick. */
    update(): void {
        if (this.cells_.size === 0) return;
        const population = this.world_?.entityLifetime;
        const replaced = population !== this.population_;
        if (replaced) {
            // Residency belongs to the old population. Keep the range decisions
            // so a cell in the hysteresis band remains wanted.
            this.population_ = population;
            this.inFlight_.clear();
            this.retained_.clear();
            this.retryAt_.clear();
        }
        const decision = computeStreaming(
            this.cells_.values(),
            this.focusX_, this.focusY_,
            this.loadRadius_, this.unloadRadius_,
            this.active_,
            this.focusZ_,
        );
        for (const scene of decision.toActivate) {
            this.active_.add(scene);
            this.retryAt_.delete(scene);
            if (!replaced) this.reconcile_(scene);
        }
        for (const scene of decision.toDeactivate) {
            this.active_.delete(scene);
            this.retryAt_.delete(scene);
            this.reconcile_(scene);
        }
        if (replaced) {
            for (const scene of this.active_) this.reconcile_(scene);
        }
        // Apply a policy change after computing the latest focus. A retained scene
        // becoming wanted on this tick can wake in place.
        if (this.policy_ === 'unload') {
            for (const scene of this.retained_) this.reconcile_(scene);
        }
        if (this.retryAt_.size > 0) {
            const now = Date.now();
            for (const [scene, at] of this.retryAt_) {
                if (at > now) continue;
                this.retryAt_.delete(scene);
                this.reconcile_(scene);
            }
        }
    }

    private reconcile_(scene: string): void {
        if (this.inFlight_.has(scene)) return;
        const wanted = this.active_.has(scene);
        const loaded = this.host_.isLoaded(scene);
        if (!wanted && loaded && this.policy_ === 'sleep') {
            this.retained_.add(scene);
            if (!this.host_.isSleeping(scene)) this.host_.sleep(scene);
            return;
        }
        this.retained_.delete(scene);
        if (wanted && loaded) {
            if (this.host_.isSleeping(scene)) this.host_.wake(scene);
        } else if (wanted !== loaded) {
            void this.changeResidency_(scene, wanted);
        }
    }

    private async changeResidency_(scene: string, wanted: boolean): Promise<void> {
        const population = this.population_;
        this.inFlight_.add(scene);
        let failed = false;
        try {
            if (wanted) await this.host_.loadAdditive(scene);
            else await this.host_.unload(scene);
        } catch {
            failed = true;
        }
        if (population !== this.world_?.entityLifetime) return;
        this.inFlight_.delete(scene);
        if (failed) {
            // Keep the hysteresis state. The next tick after the asset cooldown
            // retries only if the cell still has the same demand.
            if (this.cells_.has(scene) && this.active_.has(scene) === wanted) {
                this.retryAt_.set(scene, Date.now() + Math.max(1000, RuntimeConfig.assetFailureCooldown));
            }
        }
        if (this.active_.has(scene) !== wanted) this.reconcile_(scene);
    }
}

export const SceneStreaming = defineResource<SceneStreamingController>(null!, 'SceneStreaming');
