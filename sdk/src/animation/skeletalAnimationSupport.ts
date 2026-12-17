// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    skeletalAnimationSupport.ts
 * @brief   Registers the skeletal animation plugin and its asset loaders, for builds that ship it.
 *
 * A call rather than an import side effect, so packages that never call it do not carry the animator's parsers.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { addAssetLoader } from '../asset/optionalLoaders';
import { SkeletalAnimationPlugin } from './SkeletalAnimationPlugin';
import { AnimatorControllerAssetLoader } from '../asset/loaders/AnimatorControllerAssetLoader';
import { AvatarAssetLoader } from '../asset/loaders/AvatarAssetLoader';

export function registerSkeletalAnimationSupport(): void {
    addEntryPlugin('skeletalAnimation', () => new SkeletalAnimationPlugin());
    addAssetLoader('animatorcontroller', () => new AnimatorControllerAssetLoader() as never);
    addAssetLoader('avatar', () => new AvatarAssetLoader() as never);
}
