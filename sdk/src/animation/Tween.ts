// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Tween.ts
 * @brief   Per-App property tween API over the C++ TweenSystem, published as the `Tween` resource.
 */

import { TweenTarget } from '../wasm/wasm.generated';

import type { Entity } from '../types';
import type { CppRegistry } from '../wasm';
import type { EngineApi } from '../ecs/bridge/engineApi';
import { defineResource } from '../ecs/resource';
import { EasingType } from './Easing';
import { LoopMode, TweenState, type TweenOptions } from './TweenTypes';
import { ValueTweenManager, ValueTweenHandle } from './ValueTween';
import {
    TweenGroup,
    TweenSequence,
    TweenCompositionManager,
    type Completable,
    type TweenFactory,
} from './TweenGroup';

export { EasingType, type BezierPoints } from './Easing';
export { TweenState, LoopMode, type TweenOptions } from './TweenTypes';
export { ValueTweenHandle } from './ValueTween';

// =============================================================================
// Tween Target
// =============================================================================

/**
 * The properties the C++ TweenSystem drives directly, generated from
 * TweenData.hpp, whose order and values are the wasm contract. A narrower set than
 * Timeline's `AnimTargetField`; for other fields use `tween.value(...)` with a
 * callback, or a Timeline.
 */
export { TweenTarget };

// =============================================================================
// Tween Handle (fluent builder)
// =============================================================================

/**
 * The wasm module on the web or the native host's bindings on a device. Calls
 * are optional-chained so a core built without tweens leaves them inert.
 */
export type AnimCore = NonNullable<EngineApi>;

export class TweenHandle {
    private readonly module_: AnimCore;
    private readonly registry_: CppRegistry;
    private readonly valueManager_: ValueTweenManager;
    readonly entity: Entity;

    constructor(
        module: AnimCore,
        registry: CppRegistry,
        valueManager: ValueTweenManager,
        entity: Entity,
    ) {
        this.module_ = module;
        this.registry_ = registry;
        this.valueManager_ = valueManager;
        this.entity = entity;
    }

    get state(): TweenState {
        return (this.module_.anim_getTweenState?.(this.registry_, this.entity)
            ?? TweenState.Completed) as TweenState;
    }

    bezier(p1x: number, p1y: number, p2x: number, p2y: number): this {
        this.module_.anim_setTweenBezier?.(this.registry_, this.entity, p1x, p1y, p2x, p2y);
        return this;
    }

    then(next: TweenHandle | ValueTweenHandle): this {
        if (next instanceof ValueTweenHandle) {
            this.valueManager_.registerCppSequence(this.entity, next.id);
            return this;
        }
        this.module_.anim_setSequenceNext?.(this.registry_, this.entity, next.entity);
        return this;
    }

    pause(): void {
        this.module_.anim_pauseTween?.(this.registry_, this.entity);
    }

    resume(): void {
        this.module_.anim_resumeTween?.(this.registry_, this.entity);
    }

    cancel(): void {
        this.module_.anim_cancelTween?.(this.registry_, this.entity);
    }
}

// =============================================================================
// Per-app Tween API
// =============================================================================

export class TweenAPI {
    private readonly module_: AnimCore;
    private readonly registry_: CppRegistry;
    private readonly valueManager_: ValueTweenManager;
    private readonly compositionManager_: TweenCompositionManager;
    private updating_ = false;
    /** The core keeps no tween count, so once one is made every frame may have work. */
    private madeInCore_ = false;

    constructor(module: AnimCore, registry: CppRegistry) {
        this.module_ = module;
        this.registry_ = registry;
        this.valueManager_ = new ValueTweenManager(module, registry);
        this.compositionManager_ = new TweenCompositionManager();
    }

    to(
        entity: Entity,
        target: TweenTarget,
        from: number,
        to: number,
        duration: number,
        options?: TweenOptions,
    ): TweenHandle {
        const easing = options?.easing ?? EasingType.Linear;
        const delay = options?.delay ?? 0;
        const loop = options?.loop ?? LoopMode.None;
        const loopCount = options?.loopCount ?? 0;

        // Without a tween system the handle is inert and reads Completed.
        this.madeInCore_ = true;
        const tweenEntity = (this.module_.anim_createTween?.(
            this.registry_, entity, target, from, to, duration,
            easing, delay, loop, loopCount,
        ) ?? 0) as Entity;

        return new TweenHandle(this.module_, this.registry_, this.valueManager_, tweenEntity);
    }

    value(
        from: number,
        to: number,
        duration: number,
        callback: (value: number) => void,
        options?: TweenOptions,
    ): ValueTweenHandle {
        const id = this.valueManager_.create(from, to, duration, callback, options);
        return new ValueTweenHandle(this.valueManager_, id);
    }

    cancel(tweenHandle: TweenHandle): void {
        this.module_.anim_cancelTween?.(this.registry_, tweenHandle.entity);
    }

    cancelAll(entity: Entity): void {
        this.module_.anim_cancelAllTweens?.(this.registry_, entity);
    }

    /** Whether {@link update} has anything to advance. */
    hasWork(): boolean {
        return this.madeInCore_ || this.valueManager_.busy() || this.compositionManager_.activeCount > 0;
    }

    update(deltaTime: number): void {
        if (this.updating_) return;
        this.updating_ = true;
        try {
            this.module_.anim_updateTweens?.(this.registry_, deltaTime);
            this.valueManager_.update(deltaTime);
            this.compositionManager_.update();
        } finally { this.updating_ = false; }
    }

    // ---- Composition builders -------------------------------------------------

    parallel(tweens: Completable[]): TweenGroup {
        const group = new TweenGroup(tweens);
        this.compositionManager_.add(group);
        return group;
    }

    sequence(factories: TweenFactory[]): TweenSequence {
        const seq = new TweenSequence(factories);
        this.compositionManager_.add(seq);
        return seq;
    }

    delay(seconds: number): ValueTweenHandle {
        const id = this.valueManager_.create(0, 0, seconds, () => {});
        return new ValueTweenHandle(this.valueManager_, id);
    }

    /** @internal For tests. */
    get activeCompositionCount(): number {
        return this.compositionManager_.activeCount;
    }

    /** @internal For plugin cleanup. */
    clear(): void {
        this.compositionManager_.clear();
    }
}

export const Tween = defineResource<TweenAPI>(null!, 'Tween');
