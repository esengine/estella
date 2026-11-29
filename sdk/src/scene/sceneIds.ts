// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** Advance within the positive safe integer range. Zero is an empty reference. */
export function advanceSceneId(id: number, distance = 1): number {
    const remaining = Number.MAX_SAFE_INTEGER - id;
    return distance > remaining ? distance - remaining : id + distance;
}

/** Find a free ID without exceeding the range the scene format can round-trip. */
export function findAvailableSceneId(start: number, unavailable: (id: number) => boolean): number {
    let id = start;
    while (unavailable(id)) {
        id = advanceSceneId(id);
        if (id === start) throw new Error('No free scene entity IDs remain');
    }
    return id;
}
