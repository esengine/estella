// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AnimationClip.ts
 * @brief   Reads an .esanim clip, the one format the Sequencer authors and the Animator references.
 */

import { readTimelineDocument } from './TimelineLoader';
import { WrapMode, TrackType, type TimelineAsset, type AnimFramesTrack } from './TimelineTypes';

/** A flipbook clip (frames + fps) becomes a clip with a single sprite-frame track. */
function readLegacyFlipbook(raw: Record<string, any>): TimelineAsset | undefined {
    if (Array.isArray(raw.tracks) || !Array.isArray(raw.frames)) return undefined;
    const fps = typeof raw.fps === 'number' && raw.fps > 0 ? raw.fps : 12;
    const frames = raw.frames.map((f: any) => ({
        texture: f.texture ?? '',
        duration: f.duration ?? 1 / fps,
    }));
    const duration = frames.reduce((sum: number, f: any) => sum + (f.duration ?? 1 / fps), 0);
    const track: AnimFramesTrack = {
        type: TrackType.AnimFrames,
        name: 'Sprite',
        childPath: '',
        frames,
    };
    return {
        version: '1.1',
        type: 'timeline',
        duration,
        wrapMode: raw.loop === false ? WrapMode.Once : WrapMode.Loop,
        tracks: [track],
    };
}

/**
 * Parses an `.esanim` or `.estimeline` document, or its JSON text. Tells the kinds apart by shape, not by the
 * `type` string: a `tracks` array is a multi-track clip, a `frames` array a flipbook.
 */
export function parseAnimationClip(rawJson: unknown): TimelineAsset {
    return readTimelineDocument(rawJson, readLegacyFlipbook);
}
