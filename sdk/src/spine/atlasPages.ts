// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    atlasPages.ts
 * @brief   The one parser of a Spine `.atlas`'s page image names.
 *
 * The cook's dependency scan and the runtime loaders all read pages here, so a
 * texture the loader requests is exactly one the cook shipped. Dependency-free so
 * the Node-side cook can import it.
 */

/** Parse a spine `.atlas`'s page image filenames (relative to the atlas file). */
export function parseSpineAtlasPages(content: string): string[] {
    const pages: string[] = [];
    for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.includes(':') && (/\.png$/i.test(trimmed) || /\.jpg$/i.test(trimmed))) {
            pages.push(trimmed);
        }
    }
    return pages;
}
