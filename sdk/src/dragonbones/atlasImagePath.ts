// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** The page a DragonBones atlas names. SubTexture names identify regions within that page. */
export function dragonBonesAtlasImagePath(atlas: unknown): string | undefined {
    if (!atlas || typeof atlas !== 'object') return undefined;
    const { imagePath } = atlas as { imagePath?: unknown };
    return typeof imagePath === 'string' && imagePath ? imagePath : undefined;
}
