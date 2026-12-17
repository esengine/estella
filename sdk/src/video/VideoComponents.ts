// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    VideoComponents.ts
 * @brief   The Video component. It draws through its entity's Sprite, which receives the live frame texture.
 */
import { defineComponent } from '../ecs/component';

export interface VideoData {
    source: string;
    autoplay: boolean;
    loop: boolean;
    muted: boolean;
    volume: number;
    playbackRate: number;
    /** On first frame, size the Sprite to the video's native pixels. */
    fitSize: boolean;
    enabled: boolean;
}

export const Video = defineComponent<VideoData>('Video', {
    source: '',
    autoplay: true,
    loop: true,
    muted: true,
    volume: 1.0,
    playbackRate: 1.0,
    fitSize: true,
    enabled: true,
}, {
    assetFields: [{ field: 'source', type: 'video' }],
});
