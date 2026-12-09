// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The tween system runs only while TweenAPI.hasWork(): a value tween or a group running, or any tween ever made in the core,
 * which keeps no count of its own. An app that never tweens skips the system.
 */
import { describe, it, expect } from 'vitest';
import { TweenAPI } from '../src/animation/Tween';

const core = () => ({ anim_createTween: () => 7, anim_updateTweens: () => {} });

describe('TweenAPI.hasWork', () => {
    it('is false until something is tweened', () => {
        expect(new TweenAPI(core() as never, {} as never).hasWork()).toBe(false);
    });

    it('stays true once a tween is made in the core', () => {
        const tween = new TweenAPI(core() as never, {} as never);
        tween.to(1 as never, 0 as never, 0, 1, 0.5);
        expect(tween.hasWork()).toBe(true);
        tween.update(1);
        expect(tween.hasWork()).toBe(true);
    });

    it('is true while a value tween runs and false once it has finished', () => {
        const tween = new TweenAPI(core() as never, {} as never);
        const seen: number[] = [];
        tween.value(0, 1, 0.5, (v) => seen.push(v));
        expect(tween.hasWork()).toBe(true);
        tween.update(0.25);
        tween.update(0.5);
        tween.update(0.1);
        expect(seen.at(-1)).toBe(1);
        expect(tween.hasWork()).toBe(false);
    });
});
