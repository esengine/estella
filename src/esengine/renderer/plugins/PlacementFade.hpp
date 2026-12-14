// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "esengine/core/Types.hpp"

#include <algorithm>

namespace esengine::placement_fade {

/** @brief A placement's own number in [0, 1), from where it stands in its set: the same for it every frame, scattered across the set. */
inline f32 placementNumber(u32 index) {
    u32 h = index * 0x9E3779B1u;
    h ^= h >> 15;
    h *= 0x85EBCA77u;
    h ^= h >> 13;
    return static_cast<f32>(h >> 8) * (1.0f / 16777216.0f);
}

/**
 * @brief Whether placement `index`, `distance` from the eye, has been thinned away: over the last `fadeShare` of `drawDistance` a set
 *        keeps fewer of its placements the further they are, down to none at the draw distance, each going at its own distance.
 *
 * @details Cut all at once, a meadow ends in a line across the ground at its draw distance, as straight as the distance is round.
 *          Thinned, it ends as a meadow does. A placement goes and comes back at the same distance whichever way the eye moves.
 */
inline bool placementFadedOut(f32 fadeShare, f32 drawDistance, f32 distance, u32 index) {
    if (!(fadeShare > 0.0f) || !(drawDistance > 0.0f)) return false;
    const f32 share = std::min(fadeShare, 1.0f);
    const f32 from = drawDistance * (1.0f - share);
    if (distance <= from) return false;
    const f32 left = (drawDistance - distance) / (drawDistance - from);
    return placementNumber(index) >= left;
}

}  // namespace esengine::placement_fade
