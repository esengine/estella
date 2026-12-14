// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { InputState, TouchPoint } from './input';
import { touchEndPress, touchReleases } from './touchEdges';

export type SwipeDirection = 'left' | 'right' | 'up' | 'down';

const TAP_MAX_DISTANCE = 10;
const TAP_MAX_DURATION = 0.3;
const SWIPE_MIN_DISTANCE = 50;
const SWIPE_MIN_SPEED = 200;
const LONG_PRESS_DURATION = 0.5;
const LONG_PRESS_MAX_MOVE = 10;

interface TouchTrack {
    startX: number;
    startY: number;
    elapsed: number;
    maxDist: number;
    longPressFired: boolean;
}

export class GestureDetector {
    private input_: InputState;
    private tracks_ = new WeakMap<TouchPoint, TouchTrack>();
    private prevPinchDist_ = 0;

    onTap: ((x: number, y: number) => void) | null = null;
    onSwipe: ((direction: SwipeDirection, speed: number) => void) | null = null;
    onPinch: ((scale: number, centerX: number, centerY: number) => void) | null = null;
    onLongPress: ((x: number, y: number) => void) | null = null;

    constructor(input: InputState) {
        this.input_ = input;
    }

    update(dt: number): void {
        for (const point of touchReleases(this.input_)) {
            const press = touchEndPress(point, this.input_.touchesStarted.get(point.id));
            const track = this.tracks_.get(point) ?? (press && this.begin_(press));
            if (track) this.finish_(track, point, dt);
            this.tracks_.delete(point);
        }
        this.processActive_(dt);
        this.processPinch_();
    }

    private begin_(press: TouchPoint): TouchTrack {
        return { startX: press.x, startY: press.y, elapsed: 0, maxDist: 0, longPressFired: false };
    }

    private processActive_(dt: number): void {
        for (const touch of this.input_.touches.values()) {
            let track = this.tracks_.get(touch);
            if (!track) {
                const press = this.input_.touchesStarted.get(touch.id);
                if (!press) continue;
                track = this.begin_(press);
                this.tracks_.set(touch, track);
                this.prevPinchDist_ = 0;
            }
            track.elapsed += dt;
            const dist = Math.hypot(touch.x - track.startX, touch.y - track.startY);
            track.maxDist = Math.max(track.maxDist, dist);
            if (!track.longPressFired &&
                track.elapsed >= LONG_PRESS_DURATION &&
                track.maxDist < LONG_PRESS_MAX_MOVE &&
                this.input_.touches.size === 1) {
                track.longPressFired = true;
                this.onLongPress?.(touch.x, touch.y);
            }
        }
    }

    private finish_(track: TouchTrack, end: TouchPoint, dt: number): void {
        const dx = end.x - track.startX;
        const dy = end.y - track.startY;
        const distance = Math.hypot(dx, dy);
        if (track.elapsed < TAP_MAX_DURATION && Math.max(track.maxDist, distance) < TAP_MAX_DISTANCE) {
            this.onTap?.(track.startX, track.startY);
            return;
        }
        // A touch that began and ended between samples has no active frame.
        const duration = track.elapsed || dt;
        if (distance < SWIPE_MIN_DISTANCE || duration <= 0) return;
        const speed = distance / duration;
        if (speed < SWIPE_MIN_SPEED) return;
        const direction = Math.abs(dx) > Math.abs(dy)
            ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
        this.onSwipe?.(direction, speed);
    }

    private processPinch_(): void {
        if (this.input_.touches.size !== 2) {
            this.prevPinchDist_ = 0;
            return;
        }

        const ids = [...this.input_.touches.keys()];
        const t0 = this.input_.touches.get(ids[0])!;
        const t1 = this.input_.touches.get(ids[1])!;
        const dist = Math.hypot(t1.x - t0.x, t1.y - t0.y);

        if (this.prevPinchDist_ > 0 && dist > 0) {
            const scale = dist / this.prevPinchDist_;
            if (Math.abs(scale - 1) > 0.001) {
                const cx = (t0.x + t1.x) / 2;
                const cy = (t0.y + t1.y) / 2;
                this.onPinch?.(scale, cx, cy);
            }
        }

        this.prevPinchDist_ = dist;
    }

    reset(): void {
        this.tracks_ = new WeakMap();
        this.prevPinchDist_ = 0;
    }
}
