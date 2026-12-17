// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    image.ts
 * @brief   Public `wx*` image helpers over the family image decode (part of `esengine/wechat`).
 */

/// <reference types="minigame-api-typings" />

import type { MiniGameGlobal, MiniGameImage } from '../minigame';
import { mgLoadImage, mgGetImagePixels, mgLoadImagePixels } from '../minigame';
import type { ImageLoadResult } from '../types';

export type { ImageLoadResult };

function g(): MiniGameGlobal {
    return wx as unknown as MiniGameGlobal;
}

export function wxLoadImage(path: string): Promise<MiniGameImage> {
    return mgLoadImage(g(), path);
}

export function wxGetImagePixels(img: MiniGameImage, maxEdge?: number): ImageLoadResult {
    return mgGetImagePixels(g(), img, maxEdge);
}

export function wxLoadImagePixels(path: string, maxEdge?: number): Promise<ImageLoadResult> {
    return mgLoadImagePixels(g(), path, maxEdge);
}
