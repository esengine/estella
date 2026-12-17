// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Entity } from '../types';
import { defineResource } from '../ecs/resource';
import { createTimelineState, type TimelineState } from './TimelineDrive';
import { WrapMode, playableTimeline, type PublishedTimeline, type TimelineAsset } from './TimelineTypes';

/**
 * @internal Writes the `TimelinePlayer` play flags; injected by `TimelinePlugin` to avoid a module cycle.
 * The flags are authoritative (the per-frame system reconciles them into {@link TimelineState}), so
 * play/pause/stop write through to them or the next tick overwrites the change.
 */
export interface PlayerFlagChannel {
    /** Raise `playing` (replays from the top when the clip is finished). */
    raise(entity: Entity): void;
    /** Lower `playing`, keeping the clock (pause). */
    lower(entity: Entity): void;
    /** Lower `playing` and clear `finished` (a stopped clip is rewound, not completed). */
    reset(entity: Entity): void;
}

/**
 * Per-App timeline playback control, published as the {@link Timeline} resource. `TimelinePlugin` advances each
 * entity's {@link TimelineState} every frame; these methods flip or seek that state and write the play flags
 * through to the entity's `TimelinePlayer`.
 */
export class TimelineAPI {
    private readonly playable_ = new WeakMap<TimelineAsset | PublishedTimeline, Partial<PublishedTimeline> & { asset: TimelineAsset }>();
    private readonly states_ = new Map<Entity, TimelineState>();
    private readonly codeAssets_ = new Map<string, TimelineAsset>();
    private assetTimelines_: ((ref: string, entity?: Entity) => TimelineAsset | PublishedTimeline | undefined) | null = null;

    constructor(private readonly flags_: PlayerFlagChannel | null = null) {}

    /**
     * Registers a timeline built in code under `name`, so a `TimelinePlayer` naming it plays it like an
     * authored one. The registration is this app's and wins over an asset of the same name.
     */
    registerAsset(name: string, asset: TimelineAsset): void {
        this.codeAssets_.set(name, asset);
    }

    unregisterAsset(name: string): void {
        this.codeAssets_.delete(name);
    }

    /** @internal Where a loaded `.estimeline` comes from: this app's realm. */
    useAssetTimelines(source: (ref: string, entity?: Entity) => TimelineAsset | PublishedTimeline | undefined): void {
        this.assetTimelines_ = source;
    }

    /** Code registrations take precedence. An entity reads the timeline held by its owner. */
    getAsset(name: string, entity?: Entity): TimelineAsset | undefined {
        return this.playback(name, entity)?.asset;
    }

    /** @internal The playable tracks and their resources from the same publication. */
    playback(name: string, entity?: Entity) {
        const source = this.codeAssets_.get(name) ?? this.assetTimelines_?.(name, entity);
        if (!source) return;
        let playable = this.playable_.get(source);
        if (!playable) {
            playable = 'textureHandles' in source
                ? { ...source, asset: playableTimeline(source.asset) }
                : { asset: playableTimeline(source) };
            this.playable_.set(source, playable);
        }
        return playable;
    }

    /** @internal */
    ensureState(entity: Entity, wrapMode: WrapMode, speed: number): TimelineState {
        let s = this.states_.get(entity);
        if (!s) {
            s = createTimelineState(wrapMode, speed);
            this.states_.set(entity, s);
        }
        return s;
    }

    getState(entity: Entity): TimelineState | undefined {
        return this.states_.get(entity);
    }

    /** @internal Called on despawn. */
    removeState(entity: Entity): void {
        this.states_.delete(entity);
    }

    /** @internal */
    clearStates(): void {
        this.states_.clear();
    }

    play(entity: Entity): void {
        const s = this.states_.get(entity);
        if (s) s.playing = true;
        this.flags_?.raise(entity);
    }

    pause(entity: Entity): void {
        const s = this.states_.get(entity);
        if (s) s.playing = false;
        this.flags_?.lower(entity);
    }

    stop(entity: Entity): void {
        const s = this.states_.get(entity);
        if (s) {
            s.playing = false;
            s.time = 0;
            s.prevTime = 0;
            s.phase = 0;
            s.started = false;
            s.seekPending = false;
            s.spineClipIndices = {};
            s.nested = {};
        }
        this.flags_?.reset(entity);
    }

    /** Move the playhead. While paused, the next update samples the destination once. */
    setTime(entity: Entity, time: number): void {
        const s = this.states_.get(entity);
        if (s) {
            s.prevTime = s.time;
            s.time = time;
            s.phase = time;
            s.started = true;
            s.seekPending = true;
        }
    }

    isPlaying(entity: Entity): boolean {
        return this.states_.get(entity)?.playing ?? false;
    }

    getCurrentTime(entity: Entity): number {
        return this.states_.get(entity)?.time ?? 0;
    }
}

/**
 * Per-App timeline control resource, published by `TimelinePlugin`. Drive
 * playback as `app.getResource(Timeline).play(entity)`.
 */
export const Timeline = /* @__PURE__ */ defineResource<TimelineAPI>(null!, 'Timeline');
