// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ValueTween.ts
 * @brief   JS-side value tweening (fallback for fields not covered by C++ TweenTarget)
 *
 * Each App owns its own `ValueTweenManager` instance (held inside
 * `TweenAPI`). Handles carry a reference back to their manager so
 * `handle.state` / `handle.cancel()` etc. route to the right app.
 */

import type { CppRegistry } from '../wasm';
import type { AnimCore } from './Tween';
import type { Entity } from '../types';
import { applyEasing, EasingType, type BezierPoints } from './Easing';
import { LoopMode, TweenState, type TweenOptions } from './TweenTypes';

// =============================================================================
// Value Tween Entry
// =============================================================================

interface ValueTweenEntry {
    id: number;
    from: number;
    to: number;
    duration: number;
    elapsed: number;
    delay: number;
    easing: EasingType;
    bezierPoints: BezierPoints | null;
    state: TweenState;
    loop: LoopMode;
    loopCount: number;
    loopsRemaining: number;
    callback: (value: number) => void;
    sequenceNext: number | null;
    sequenceNextExternal: { pause(): void; resume(): void } | null;
}

// =============================================================================
// Value Tween Manager (per-app)
// =============================================================================

export class ValueTweenManager {
    private entries_ = new Map<number, ValueTweenEntry>();
    private nextId_ = 1;
    private updating_ = false;
    private cppSequences_ = new Map<number, number>();
    private readonly module_: AnimCore;
    private readonly registry_: CppRegistry;

    constructor(module: AnimCore, registry: CppRegistry) {
        this.module_ = module;
        this.registry_ = registry;
    }

    create(
        from: number,
        to: number,
        duration: number,
        callback: (value: number) => void,
        options?: TweenOptions,
    ): number {
        const id = this.nextId_++;
        this.entries_.set(id, {
            id,
            from,
            to,
            duration,
            elapsed: 0,
            delay: options?.delay ?? 0,
            easing: options?.easing ?? EasingType.Linear,
            bezierPoints: null,
            state: TweenState.Running,
            loop: options?.loop ?? LoopMode.None,
            loopCount: options?.loopCount ?? 0,
            loopsRemaining: options?.loopCount ?? 0,
            callback,
            sequenceNext: null,
            sequenceNextExternal: null,
        });
        return id;
    }

    /** Whether a value tween or a core sequence it watches is still running. */
    busy(): boolean {
        return this.entries_.size > 0 || this.cppSequences_.size > 0;
    }

    update(dt: number): void {
        if (this.updating_) return;
        this.updating_ = true;
        try { this.updateEntries_(dt); }
        finally { this.updating_ = false; }
    }

    private updateEntries_(dt: number): void {
        const lastId = this.nextId_ - 1;
        for (const [cppEntity, jsTweenId] of this.cppSequences_) {
            const cppState = this.module_.anim_getTweenState?.(
                this.registry_, cppEntity as Entity,
            );
            if (cppState === TweenState.Completed) {
                this.resume(jsTweenId);
                this.cppSequences_.delete(cppEntity);
            }
        }

        // Reap entries that finished on a PRIOR frame — deferring the sweep to the
        // NEXT update keeps a just-completed entry queryable for the rest of THIS
        // frame, so the composition manager (polled after this in TweenAPI.update)
        // observes Completed instead of a same-frame-deleted → Cancelled.
        for (const [id, entry] of this.entries_) {
            if (entry.state === TweenState.Completed || entry.state === TweenState.Cancelled) {
                this.entries_.delete(id);
            }
        }

        for (const entry of this.entries_.values()) {
            // The live Map can grow inside a callback. Newly created entries
            // start next frame; existing chained entries still resume this frame.
            if (entry.id > lastId) break;
            if (entry.state !== TweenState.Running) continue;

            // Per-entry step, NOT the shared `dt` — writing `dt` here would advance
            // every later entry in this loop by one delay's leftover, not the frame.
            let step = dt;
            if (entry.delay > 0) {
                entry.delay -= step;
                if (entry.delay > 0) continue;
                step = -entry.delay;
                entry.delay = 0;
            }

            entry.elapsed = Math.min(Number.MAX_VALUE, entry.elapsed + step);
            if (entry.loop !== LoopMode.None && entry.duration > 0 && entry.elapsed > entry.duration) {
                const remainder = entry.elapsed % entry.duration;
                let skipped = Math.floor(entry.elapsed / entry.duration) - (remainder === 0 ? 1 : 0);
                let reverse = (entry.elapsed % (entry.duration * 2) >= entry.duration) !== (remainder === 0);
                const finite = entry.loopCount !== 0;
                if (finite && skipped >= Math.max(1, entry.loopsRemaining)) {
                    skipped = Math.max(0, entry.loopsRemaining - 1);
                    reverse = skipped % 2 !== 0;
                    entry.elapsed = entry.duration;
                } else {
                    // Exact boundaries still deliver the endpoint of the cycle
                    // that just ended, rather than the next cycle's start.
                    entry.elapsed = remainder === 0 ? entry.duration : remainder;
                }
                if (finite) entry.loopsRemaining -= skipped;
                if (entry.loop === LoopMode.PingPong && reverse) {
                    const from = entry.from;
                    entry.from = entry.to;
                    entry.to = from;
                }
            }
            const t = entry.duration > 0 ? Math.min(entry.elapsed / entry.duration, 1) : 1;
            const easedT = applyEasing(entry.easing, t, entry.bezierPoints ?? undefined);
            entry.callback(entry.from + (entry.to - entry.from) * easedT);
            if (entry.state !== TweenState.Running) continue;

            if (t >= 1) {
                if (entry.loop !== LoopMode.None) {
                    const infinite = entry.loopCount === 0;
                    if (infinite || entry.loopsRemaining > 1) {
                        if (!infinite) entry.loopsRemaining--;
                        entry.elapsed = 0;
                        if (entry.loop === LoopMode.PingPong) {
                            const tmp = entry.from;
                            entry.from = entry.to;
                            entry.to = tmp;
                        }
                        continue;
                    }
                }
                entry.state = TweenState.Completed;
                if (entry.sequenceNext !== null) {
                    this.resume(entry.sequenceNext);
                }
                if (entry.sequenceNextExternal) {
                    entry.sequenceNextExternal.resume();
                }
            }
        }
    }

    pause(id: number): void {
        const entry = this.entries_.get(id);
        if (entry && entry.state === TweenState.Running) {
            entry.state = TweenState.Paused;
        }
    }

    resume(id: number): void {
        const entry = this.entries_.get(id);
        if (entry && entry.state === TweenState.Paused) {
            entry.state = TweenState.Running;
        }
    }

    cancel(id: number): void {
        const entry = this.entries_.get(id);
        if (entry) {
            entry.state = TweenState.Cancelled;
        }
    }

    getState(id: number): TweenState {
        const entry = this.entries_.get(id);
        return entry ? entry.state as TweenState : TweenState.Cancelled;
    }

    setBezier(id: number, p1x: number, p1y: number, p2x: number, p2y: number): void {
        const entry = this.entries_.get(id);
        if (entry) {
            entry.bezierPoints = { p1x, p1y, p2x, p2y };
        }
    }

    setSequenceNext(id: number, nextId: number): void {
        const entry = this.entries_.get(id);
        if (entry) {
            entry.sequenceNext = nextId;
            this.pause(nextId);
        }
    }

    setSequenceNextExternal(id: number, external: { pause(): void; resume(): void }): void {
        const entry = this.entries_.get(id);
        if (entry) {
            entry.sequenceNextExternal = external;
            external.pause();
        }
    }

    registerCppSequence(cppEntity: Entity, jsTweenId: number): void {
        this.cppSequences_.set(cppEntity as number, jsTweenId);
        this.pause(jsTweenId);
    }
}

// =============================================================================
// Value Tween Handle — carries a back-ref to its manager so handle-side
// calls route to the right app's state.
// =============================================================================

export class ValueTweenHandle {
    private readonly manager_: ValueTweenManager;
    readonly id: number;

    constructor(manager: ValueTweenManager, id: number) {
        this.manager_ = manager;
        this.id = id;
    }

    /** @internal used by TweenAPI.then() to chain the C++ tween side */
    get manager(): ValueTweenManager {
        return this.manager_;
    }

    get state(): TweenState {
        return this.manager_.getState(this.id);
    }

    bezier(p1x: number, p1y: number, p2x: number, p2y: number): this {
        this.manager_.setBezier(this.id, p1x, p1y, p2x, p2y);
        return this;
    }

    then(next: ValueTweenHandle): this;
    then(next: { pause(): void; resume(): void }): this;
    then(next: ValueTweenHandle | { pause(): void; resume(): void }): this {
        if (next instanceof ValueTweenHandle) {
            this.manager_.setSequenceNext(this.id, next.id);
        } else {
            this.manager_.setSequenceNextExternal(this.id, next);
        }
        return this;
    }

    pause(): void {
        this.manager_.pause(this.id);
    }

    resume(): void {
        this.manager_.resume(this.id);
    }

    cancel(): void {
        this.manager_.cancel(this.id);
    }
}
