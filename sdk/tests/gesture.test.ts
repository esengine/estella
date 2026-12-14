// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GestureDetector, type SwipeDirection } from '../src/input/gesture';
import { InputState, inputEventCallbacks } from '../src/input/input';
import { createPrimaryPointer } from '../src/platform/primaryPointer';

describe('GestureDetector', () => {
    let input: InputState;
    let gesture: GestureDetector;

    beforeEach(() => {
        input = new InputState();
        gesture = new GestureDetector(input);
    });

    it('finishes the old tap without retiring the replacement long press', () => {
        const fingers = createPrimaryPointer(inputEventCallbacks(input));
        gesture.onTap = vi.fn();
        gesture.onLongPress = vi.fn();
        fingers.start(3, 10, 20);
        gesture.update(.016);
        input.clearFrameState();
        fingers.end(3);
        fingers.start(3, 150, 30);
        gesture.update(.016);
        expect(gesture.onTap).toHaveBeenCalledWith(10, 20);
        input.clearFrameState();
        gesture.update(.5);
        expect(gesture.onLongPress).toHaveBeenCalledWith(150, 30);
    });

    it('reports every release in order across reused ids and a cancelled replacement', () => {
        const fingers = createPrimaryPointer(inputEventCallbacks(input));
        const taps: number[] = [];
        gesture.onTap = x => taps.push(x);
        for (const [id, x] of [[1, 10], [2, 20], [2, 30], [1, 40]]) {
            fingers.start(id, x, 0);
            fingers.end(id);
        }
        fingers.start(1, 50, 0);
        fingers.cancel(1);
        gesture.update(.016);
        expect(taps).toEqual([10, 20, 30, 40]);
        expect(input.getTouchesStarted().map(t => t.x)).toEqual(taps);
        expect(input.getTouchesEnded().map(t => t.x)).toEqual(taps);
        input.clearFrameState();
        expect(input.getTouchesStarted()).toEqual([]);
        expect(input.getTouchesEnded()).toEqual([]);
    });

    it('uses the final host position even when no move arrived before release', () => {
        const fingers = createPrimaryPointer(inputEventCallbacks(input));
        gesture.onTap = vi.fn();
        gesture.onSwipe = vi.fn();
        fingers.start(0, 150, 200);
        fingers.end(0, 50, 200);
        gesture.update(.1);
        expect(gesture.onTap).not.toHaveBeenCalled();
        expect(gesture.onSwipe).toHaveBeenCalledWith('left', 1000);
    });

    it('matches a release to the captured point or same-frame press, never to a recycled id', () => {
        const fingers = createPrimaryPointer(inputEventCallbacks(input));
        fingers.start(5, 40, 10);
        const point = input.getTouch(5)!;
        input.clearFrameState();
        fingers.end(5, 60, 15);
        fingers.start(5, 100, 20);
        fingers.end(5, 125, 24);
        fingers.start(5, 300, 20);
        const [flick, held] = input.getTouchesStarted();
        expect(input.getTouchEnd(point)).toBe(point);
        expect(input.getTouchEnd(flick)).toEqual({ id: 5, x: 125, y: 24 });
        expect(input.getTouchEnd(held)).toBeNull();
        input.clearFrameState();
        expect(input.getTouchEnd(point)).toBeNull();
        expect(input.getTouchEnd(flick)).toBeNull();
    });

    it('associates a live drag only with its own press edge', () => {
        const fingers = createPrimaryPointer(inputEventCallbacks(input));
        fingers.start(7, 10, 0);
        fingers.end(7);
        fingers.start(7, 70, 0);
        fingers.move(7, 80, 0);
        const [tap, drag] = input.getTouchesStarted();
        expect(input.getTouch(7, tap)).toBeNull();
        expect(input.getTouch(7, drag)).toEqual({ id: 7, x: 80, y: 0 });
    });

    describe('tap', () => {
        it('should detect tap on quick touch and release', () => {
            const onTap = vi.fn();
            gesture.onTap = onTap;

            input.touches.set(0, { id: 0, x: 100, y: 100 });
            input.touchesStarted.set(0, { id: 0, x: 100, y: 100 });
            gesture.update(0.016);
            input.clearFrameState();

            input.endTouch(0);
            gesture.update(0.016);

            expect(onTap).toHaveBeenCalledWith(100, 100);
        });

        it('should not fire tap if touch moves too far', () => {
            const onTap = vi.fn();
            gesture.onTap = onTap;

            input.touches.set(0, { id: 0, x: 100, y: 100 });
            input.touchesStarted.set(0, { id: 0, x: 100, y: 100 });
            gesture.update(0.016);
            input.clearFrameState();

            input.touches.get(0)!.x = 200;
            input.touches.get(0)!.y = 200;
            gesture.update(0.016);
            input.clearFrameState();

            input.endTouch(0);
            gesture.update(0.016);

            expect(onTap).not.toHaveBeenCalled();
        });
    });

    describe('swipe', () => {
        it('should detect right swipe', () => {
            const onSwipe = vi.fn();
            gesture.onSwipe = onSwipe;

            input.touches.set(0, { id: 0, x: 100, y: 200 });
            input.touchesStarted.set(0, { id: 0, x: 100, y: 200 });
            gesture.update(0.016);
            input.clearFrameState();

            input.touches.get(0)!.x = 250;
            gesture.update(0.1);
            input.clearFrameState();

            input.endTouch(0);
            gesture.update(0.016);

            expect(onSwipe).toHaveBeenCalledWith('right', expect.any(Number));
        });
    });

    describe('pinch', () => {
        it('should detect pinch scale change', () => {
            const onPinch = vi.fn();
            gesture.onPinch = onPinch;

            input.touches.set(0, { id: 0, x: 100, y: 100 });
            input.touches.set(1, { id: 1, x: 200, y: 100 });
            input.touchesStarted.set(0, { id: 0, x: 100, y: 100 });
            input.touchesStarted.set(1, { id: 1, x: 200, y: 100 });
            gesture.update(0.016);
            input.clearFrameState();

            input.touches.get(0)!.x = 50;
            input.touches.get(1)!.x = 250;
            gesture.update(0.016);

            expect(onPinch).toHaveBeenCalled();
            const scale = onPinch.mock.calls[0][0];
            expect(scale).toBeGreaterThan(1);
        });
    });

    describe('longPress', () => {
        it('should detect long press after threshold', () => {
            const onLongPress = vi.fn();
            gesture.onLongPress = onLongPress;

            input.touches.set(0, { id: 0, x: 100, y: 100 });
            input.touchesStarted.set(0, { id: 0, x: 100, y: 100 });
            gesture.update(0.016);
            input.clearFrameState();

            for (let i = 0; i < 35; i++) {
                gesture.update(0.016);
            }

            expect(onLongPress).toHaveBeenCalledWith(100, 100);
        });

        it('should not fire if finger moves', () => {
            const onLongPress = vi.fn();
            gesture.onLongPress = onLongPress;

            input.touches.set(0, { id: 0, x: 100, y: 100 });
            input.touchesStarted.set(0, { id: 0, x: 100, y: 100 });
            gesture.update(0.016);
            input.clearFrameState();

            input.touches.get(0)!.x = 200;
            for (let i = 0; i < 35; i++) {
                gesture.update(0.016);
            }

            expect(onLongPress).not.toHaveBeenCalled();
        });
    });
});
