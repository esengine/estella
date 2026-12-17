// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    SceneTransitionController.ts
 * @brief   Fade transition state machine for scene switches, driven by SceneManagerState.
 */
import type { Color } from '../types';
import type { World } from '../ecs/world';
import { registerWorldDrawCallback } from '../render/customDraw';
import { Draw } from '../render/draw';
import { log } from '../util/logger';

export interface FadeTransitionOptions {
    readonly duration: number;
    readonly color: Color;
    readonly onStart?: () => void;
    readonly onComplete?: () => void;
}

/**
 * Each fade takes half the duration. `loading` holds the overlay opaque for as
 * long as the swap takes, so a slow load never flashes the scene underneath.
 */
type TransitionPhase = 'fade-out' | 'loading' | 'fade-in';

type SwitchOutcome =
    | { readonly status: 'pending' }
    | { readonly status: 'success' }
    | { readonly status: 'error'; readonly error: unknown };

interface TransitionState {
    phase: TransitionPhase;
    elapsed: number;
    duration: number;
    color: Color;
    resolve: () => void;
    reject: (reason?: unknown) => void;
    onComplete: (() => void) | undefined;
    outcome: SwitchOutcome;
}

const TRANSITION_CALLBACK_ID = Symbol('scene-transition');
const OVERLAY_SIZE = 20000;

export class SceneTransitionController {
    private state_: TransitionState | null = null;
    private releaseOverlay_: (() => void) | null = null;

    constructor(private readonly world_: World) {}

    isTransitioning(): boolean {
        return this.state_ !== null;
    }

    /** Resolves after the fade-in that follows a successful swap; rejects with a swap or callback error. */
    start(options: FadeTransitionOptions, performSwap: () => Promise<void>): Promise<void> {
        return new Promise((resolve, reject) => {
            const { duration, color, onComplete } = options;

            const state: TransitionState = {
                phase: 'fade-out',
                elapsed: 0,
                duration,
                color,
                resolve,
                reject,
                onComplete,
                outcome: { status: 'pending' },
            };

            this.state_ = state;
            this.performSwap_ = performSwap;
            try {
                options.onStart?.();
                if (this.state_ === state) {
                    this.releaseOverlay_ = registerWorldDrawCallback(TRANSITION_CALLBACK_ID, this.world_, () => this.drawOverlay_());
                }
            } catch (error) {
                if (this.state_ === state) this.teardown_();
                reject(error);
            }
        });
    }

    update(dt: number): void {
        if (!this.state_) return;

        this.state_.elapsed += dt;
        const halfDuration = this.state_.duration / 2;

        if (this.state_.phase === 'fade-out' && this.state_.elapsed >= halfDuration) {
            this.state_.phase = 'loading';
            this.state_.elapsed = 0;
            this.kickSwap_();
            return;
        }

        if (this.state_.phase === 'loading') {
            const outcome = this.state_.outcome;
            if (outcome.status === 'pending') {
                this.state_.elapsed = 0;
                return;
            }
            if (outcome.status === 'error') {
                const { reject } = this.state_;
                this.teardown_();
                reject(outcome.error);
                return;
            }
            this.state_.phase = 'fade-in';
            this.state_.elapsed = 0;
            return;
        }

        if (this.state_.phase === 'fade-in' && this.state_.elapsed >= halfDuration) {
            const { resolve, reject, onComplete } = this.state_;
            this.teardown_();
            try {
                onComplete?.();
                resolve();
            } catch (error) {
                reject(error);
            }
        }
    }

    /** Drop the overlay and cancel its pending switch. */
    reset(reason: Error): void {
        const state = this.state_;
        if (!state) return;
        this.teardown_();
        state.reject(reason);
    }

    private performSwap_: (() => Promise<void>) | null = null;

    private kickSwap_(): void {
        const state = this.state_;
        const swap = this.performSwap_;
        this.performSwap_ = null;
        if (!state || !swap) return;

        void (async () => {
            try {
                await swap();
                // A reset or replacement may have cleared state_ meanwhile.
                if (this.state_ === state) {
                    state.outcome = { status: 'success' };
                }
            } catch (err) {
                log.error('scene', 'Scene transition failed', err);
                if (this.state_ === state) {
                    state.outcome = { status: 'error', error: err };
                }
            }
        })();
    }

    private teardown_(): void {
        this.state_ = null;
        this.performSwap_ = null;
        this.releaseOverlay_?.();
        this.releaseOverlay_ = null;
    }

    private drawOverlay_(): void {
        const state = this.state_;
        if (!state) return;
        const halfDuration = state.duration / 2;
        let alpha: number;
        switch (state.phase) {
            case 'fade-out':
                alpha = Math.min(state.elapsed / halfDuration, 1);
                break;
            case 'loading':
                alpha = 1;
                break;
            case 'fade-in':
                alpha = Math.max(1 - state.elapsed / halfDuration, 0);
                break;
        }
        Draw.setLayer(9999);
        Draw.setDepth(9999);
        Draw.rect(
            { x: 0, y: 0 },
            { x: OVERLAY_SIZE, y: OVERLAY_SIZE },
            { r: state.color.r, g: state.color.g, b: state.color.b, a: alpha },
        );
    }
}
