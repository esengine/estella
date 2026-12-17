// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    dragonbones/skeletonNames.ts
 * @brief   The armature and animation names a `_ske.json` declares.
 *
 * Read from the JSON so an inspector dropdown need not wait on a wasm module.
 * A binary `.dbbin` yields no names; callers then fall back to free text.
 */

export interface DragonBonesArmatureNames {
    name: string;
    animations: string[];
}

interface RawArmature {
    name?: unknown;
    animation?: unknown;
}

const nameOf = (v: unknown): string | null =>
    v && typeof v === 'object' && typeof (v as { name?: unknown }).name === 'string'
        ? (v as { name: string }).name
        : null;

/** Armatures and their animations, in file order. Anything unreadable yields no names, never a throw. */
export function parseDragonBonesNames(source: string | object): DragonBonesArmatureNames[] {
    let doc: unknown = source;
    if (typeof source === 'string') {
        try {
            doc = JSON.parse(source);
        } catch {
            return [];
        }
    }
    const armatures = (doc as { armature?: unknown } | null)?.armature;
    if (!Array.isArray(armatures)) return [];

    const out: DragonBonesArmatureNames[] = [];
    for (const raw of armatures as RawArmature[]) {
        const name = nameOf(raw);
        if (name === null) continue;
        const animations = Array.isArray(raw.animation)
            ? (raw.animation as unknown[]).map(nameOf).filter((n): n is string => n !== null)
            : [];
        out.push({ name, animations });
    }
    return out;
}
