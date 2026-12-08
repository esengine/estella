// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A frame packed without its empty border stands where it stood in the whole picture, and the frame after it that was
 *        packed whole fills the box again.
 */
import { describe, expect, it } from 'vitest';
import type { SpriteData } from '../src/ecs/component';
import { applyTrackedSpriteFrame, restoredSpriteFramePose, setSpriteFrameTexture, type SpritePoseTracking } from '../src/animation/spriteFrameProjection';

const sprite = (): SpriteData => ({
    texture: 1, uvOffset: { x: 0, y: 0 }, uvScale: { x: 1, y: 1 }, size: { x: 64, y: 64 }, pivot: { x: 0.5, y: 0.5 },
} as unknown as SpriteData);
const tracking = (): SpritePoseTracking => ({ base: {}, projected: {} });

const CUT = { texture: 5, uvOffset: { x: 0.1, y: 0.2 }, uvScale: { x: 0.2, y: 0.3 }, imageOffset: { x: 0.25, y: 0.125 }, imageScale: { x: 0.5, y: 0.75 } };

describe('a sprite animation frame cut to what is drawn in it', () => {
    it('puts the cut part where it stood and leaves the box alone', () => {
        const s = sprite(), pose = tracking();
        expect(applyTrackedSpriteFrame(s, CUT, pose)).toBe(true);
        expect(s.imageOffset).toEqual({ x: 0.25, y: 0.125 });
        expect(s.imageScale).toEqual({ x: 0.5, y: 0.75 });
        expect(s.size).toEqual({ x: 64, y: 64 });
        expect(s.pivot).toEqual({ x: 0.5, y: 0.5 });
        // The same frame again changes nothing.
        expect(applyTrackedSpriteFrame(s, CUT, pose)).toBe(false);
    });

    it('fills the box again on a frame packed whole', () => {
        const s = sprite(), pose = tracking();
        applyTrackedSpriteFrame(s, CUT, pose);
        expect(applyTrackedSpriteFrame(s, { texture: 6 }, pose)).toBe(true);
        expect(s.imageOffset).toEqual({ x: 0, y: 0 });
        expect(s.imageScale).toEqual({ x: 1, y: 1 });
    });

    it('gives the Sprite back its own box when the animation lets go', () => {
        const s = sprite(), pose = tracking();
        applyTrackedSpriteFrame(s, CUT, pose);
        const restored = restoredSpriteFramePose(s, pose.base, pose.projected)!;
        expect(restored.imageOffset).toEqual({ x: 0, y: 0 });
        expect(restored.imageScale).toEqual({ x: 1, y: 1 });
        expect(restored.texture).toBe(1);
    });

    it('draws the whole of a texture set by hand', () => {
        const s = sprite(), pose = tracking();
        applyTrackedSpriteFrame(s, CUT, pose);
        setSpriteFrameTexture(s, 9);
        expect(s.imageOffset).toEqual({ x: 0, y: 0 });
        expect(s.imageScale).toEqual({ x: 1, y: 1 });
        expect(s.uvScale).toEqual({ x: 1, y: 1 });
    });
});
