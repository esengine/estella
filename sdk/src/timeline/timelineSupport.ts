// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    timelineSupport.ts
 * @brief   Registers the timeline plugin and `.estimeline` loader for builds that ship timelines.
 *
 * A call rather than an import side effect, so a build without timelines does not carry the loader.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { addAssetLoader } from '../asset/optionalLoaders';
import { TimelinePlugin } from './TimelinePlugin';
import { TimelineAssetLoader } from '../asset/loaders/TimelineAssetLoader';

export function registerTimelineSupport(): void {
    addEntryPlugin('timeline', () => new TimelinePlugin());
    addAssetLoader('timeline', () => new TimelineAssetLoader() as never);
}
