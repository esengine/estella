// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    handProperties.ts
 * @brief   What a person set on a model's material by hand, kept when the model is baked again.
 *
 * @details A bake writes the material beside the mesh whole. A property it does not write (a fade near the camera, a tint, a
 *          stronger normal map) can only have been set by hand, and a bake that rewrote the file without it took that away
 *          without a word every time the model changed. Kept while the shader is the same one: another shader may not have it.
 *          What the bake does write it decides; to change one of those for good, change the model's source.
 */

/** `baked`, a material document a bake made, with the properties `previous` (the file it replaces, as text) had that it does not set. */
export function withHandProperties<T extends { shader?: unknown; properties?: Record<string, unknown> }>(baked: T, previous: string | null): T {
    if (previous === null) return baked;
    let before: { shader?: unknown; properties?: Record<string, unknown> };
    try {
        before = JSON.parse(previous.replace(/^\uFEFF/, '')) as typeof before;
    } catch {
        return baked;
    }
    if (!before || typeof before !== 'object' || before.shader !== baked.shader || !before.properties || typeof before.properties !== 'object') return baked;
    const kept = Object.entries(before.properties).filter(([key]) => !(key in (baked.properties ?? {})));
    if (kept.length === 0) return baked;
    return { ...baked, properties: { ...baked.properties, ...Object.fromEntries(kept) } };
}
