// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    JsonAssetLoader.ts
 * @brief   A game's own data (levels, tuning, dialogue) as an asset.
 * @details Unlike a fetch it resolves refs, caches, ships in groups and hot updates.
 */
import type { AssetLoader, LoadContext, JsonResult } from '../AssetLoader';

export class JsonAssetLoader implements AssetLoader<JsonResult> {
    readonly type = 'json';
    readonly fieldBinding = 'source';
    readonly extensions = ['.json'];

    async load(path: string, ctx: LoadContext): Promise<JsonResult> {
        const buildPath = ctx.catalog.getBuildPath(path);
        const text = await ctx.loadText(buildPath);
        try {
            return { data: JSON.parse(text) as unknown };
        } catch (err) {
            // Name the file: the parser's own message is a line and column in a
            // document the caller never sees.
            throw new Error(`${path}: not valid JSON — ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    unload(): void {
        // A parsed document is plain JS memory the caller may still hold; there
        // is nothing outside the Assets cache to release.
    }
}
