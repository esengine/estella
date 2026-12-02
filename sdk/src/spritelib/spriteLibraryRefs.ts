// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

export function isSpriteLibraryPath(path: string): boolean {
    return /\.esspritelib$/i.test(path);
}

/** Visit the texture each label names while preserving every other field of the document. */
export function mapSpriteLibraryTextureRefs(document: unknown, map: (ref: string) => string): void {
    const categories = (document as { categories?: { labels?: { texture?: unknown }[] }[] } | null)?.categories;
    if (!Array.isArray(categories)) return;
    for (const category of categories) {
        if (!Array.isArray(category?.labels)) continue;
        for (const label of category.labels) {
            if (typeof label?.texture === 'string' && label.texture.trim()) label.texture = map(label.texture);
        }
    }
}
