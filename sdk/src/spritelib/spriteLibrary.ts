// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    spriteLibrary.ts
 * @brief   The sprite library asset (`.esspritelib`): named pictures grouped by what they are, so one sprite can be told "Outfit, Red".
 *
 * @details A library holds categories (Head, Outfit, Weapon) and each category its labels (Happy, Red, Sword). A label names a picture:
 *          a texture, or a rectangle of one for a picture cut from a sheet. Two libraries with the same categories and labels are two
 *          looks of one character, and a {@link SpriteResolver} that names a category and a label draws whichever library it is given.
 */

/** One picture a label names. */
export interface SpriteLibraryLabel {
    name: string;
    /** The texture, as an asset reference. */
    texture: string;
    /** The rectangle of the texture the picture is, in the texture's uv space; absent is the whole of it. */
    uvOffset?: { x: number; y: number };
    uvScale?: { x: number; y: number };
}

export interface SpriteLibraryCategory {
    name: string;
    labels: SpriteLibraryLabel[];
}

/** What a sprite library file holds. @experimental */
export interface SpriteLibraryData {
    version: 1;
    categories: SpriteLibraryCategory[];
}

const NAME_LIMIT = 64;

const text = (value: unknown, limit: number): string => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

function vec(value: unknown): { x: number; y: number } | undefined {
    const v = value as { x?: unknown; y?: unknown } | null;
    return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: v.x as number, y: v.y as number } : undefined;
}

/**
 * A library read from untrusted JSON. A file that is no library throws. A category or label with no name, or a label with no
 * texture, is dropped, and the first of two with one name is kept: a name is how a sprite asks for a picture, so it names one.
 *
 * @experimental
 */
export function parseSpriteLibrary(raw: unknown): SpriteLibraryData {
    const data = raw as { categories?: unknown } | null;
    if (!data || typeof data !== 'object' || !Array.isArray(data.categories)) throw new Error('Invalid sprite library');
    const categories: SpriteLibraryCategory[] = [];
    const seen = new Set<string>();
    for (const c of data.categories as unknown[]) {
        const category = c as { name?: unknown; labels?: unknown } | null;
        const name = text(category?.name, NAME_LIMIT);
        if (!name || seen.has(name) || !Array.isArray(category?.labels)) continue;
        seen.add(name);
        const labels: SpriteLibraryLabel[] = [];
        const names = new Set<string>();
        for (const l of category!.labels as unknown[]) {
            const label = l as { name?: unknown; texture?: unknown; uvOffset?: unknown; uvScale?: unknown } | null;
            const labelName = text(label?.name, NAME_LIMIT), texture = text(label?.texture, 512);
            if (!labelName || !texture || names.has(labelName)) continue;
            names.add(labelName);
            const uvOffset = vec(label?.uvOffset), uvScale = vec(label?.uvScale);
            labels.push({ name: labelName, texture, ...(uvOffset && uvScale ? { uvOffset, uvScale } : {}) });
        }
        categories.push({ name, labels });
    }
    return { version: 1, categories };
}

/** The picture a category and label name in @p library, or null. @experimental */
export function spriteLibraryLabel(library: SpriteLibraryData, category: string, label: string): SpriteLibraryLabel | null {
    return library.categories.find(c => c.name === category)?.labels.find(l => l.name === label) ?? null;
}
