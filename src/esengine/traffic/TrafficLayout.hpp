// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TrafficLayout.hpp
 * @brief   How things on their way along paths are written down for the GPU: the world's table, and what a draw of them says.
 *
 * @details An item's place is not written anywhere: the vertex stage works it out from the clock (ShaderCanonicalStages). The table
 *          (TexelMirror) holds, in texels:
 *            an item:   (its path's first texel, its order, how far the path had run when it stood at the start, its colour)
 *            a path:    (first sample, segments, segments a metre, spacing)
 *                       (speed, stop, the order of the front item, how far the path had run at the time below)
 *                       (that time's whole seconds, the rest of it, how far the queue still lags, 0)
 *            a sample:  (position, 0) (orientation), evenly spaced along the path
 *          With `went` = speed * (clock - time), an item stands at
 *            min(run + went - entered, stop - (order - front) * spacing - clamp(lag - went, 0, lag))
 *          metres along: on its own way, or in the queue behind the front one, whichever is less. Nothing in it changes while
 *          everything keeps moving, so only an item coming or going, or a path changing speed, is written.
 */
#pragma once

#include "../core/Types.hpp"

#include <glm/glm.hpp>

namespace esengine::traffic {

inline constexpr u32 PATH_TEXELS = 3;
inline constexpr u32 SAMPLE_TEXELS = 2;

/** What a draw of items says of all of them, in the frame's record texture behind the draws' entries. */
struct TrafficConstants {
    /// The time the picture is of and the one the last picture was of, each as whole seconds and the rest.
    glm::vec4 clock{0.0f};
    /// Rows: from the paths' space to the world.
    glm::vec4 parent[3];
    /// Rows: from the mesh's space to an item's, whose +Z runs along the path and whose +Y is up.
    glm::vec4 local[3];
    glm::vec4 color{1.0f};
    /// The motion pass's: last picture's view-projection from the paths' space, as rows, and in xy the shift it was drawn with.
    glm::vec4 before[4];
    glm::vec4 shift{0.0f};
};

inline constexpr u32 TRAFFIC_TEXEL_CLOCK = 0;
inline constexpr u32 TRAFFIC_TEXEL_PARENT = 1;
inline constexpr u32 TRAFFIC_TEXEL_LOCAL = 4;
inline constexpr u32 TRAFFIC_TEXEL_COLOR = 7;
inline constexpr u32 TRAFFIC_TEXEL_BEFORE = 8;
inline constexpr u32 TRAFFIC_TEXEL_SHIFT = 12;
inline constexpr u32 TRAFFIC_TEXELS = 13;
static_assert(sizeof(TrafficConstants) == TRAFFIC_TEXELS * 16, "TrafficConstants must be a tight run of texels");

}  // namespace esengine::traffic
