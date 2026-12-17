// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    spineSupport.ts
 * @brief   What a build that ships Spine tells the core about it.
 *
 * A function call rather than a module side effect: the SDK marks non-entry
 * modules pure, so a bare side-effect import is tree-shaken away, while a called
 * function is a value dependency no bundler may drop.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { setSceneOptionals } from '../runtime/sceneOptionals';
import { SpinePlugin as SpinePluginCtor } from './SpinePlugin';
import { loadSpineAssets, applySpineEntities } from './loadSpineScene';

/** Called by both the `esengine/spine` subpath and an entry that ships
 *  everything; `addEntryPlugin` keys by subsystem so the second call replaces. */
export function registerSpineSupport(): void {
    addEntryPlugin('spine', () => new SpinePluginCtor());
    setSceneOptionals({
        spine: {
            manager: (app) => app.getPlugin(SpinePluginCtor)?.spineManager ?? null,
            load: loadSpineAssets,
            apply: applySpineEntities,
        },
    });
}
