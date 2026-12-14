// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ProbeConstants.hpp
 * @brief   Per-draw baked irradiance (nine coefficients, as envIrradiance), rewritten before each draw.
 */
#pragma once

#include "../../core/Types.hpp"

#include <glm/glm.hpp>

namespace esengine {

/** @brief Indexed UBO binding point for the per-draw ProbeConstants block. */
inline constexpr u32 PROBE_CONSTANTS_BINDING = 7;

/** @brief GLSL block name; must match the injected Lit header + Shader::compile lookup. */
inline constexpr const char* PROBE_CONSTANTS_BLOCK = "ProbeConstants";

/** @brief Instances of a merged draw with their own irradiance: 100 runs fit the 16 KB block; more stop merging. */
inline constexpr u32 PROBE_MAX_INSTANCES = 100;

/// Texels one instance's indirect light occupies in that block.
inline constexpr u32 PROBE_TEXELS = 10;

/** @brief The indirect light one instance stands in — both halves of it. */
struct ProbeConstants {
    /// SH9, rgb in xyz. `[0].w` is 1 where this draw stands in a volume — a flag
    /// and not the absence of coefficients, since zeroes ARE an answer here: a
    /// probe in the dark.
    glm::vec4 irradiance[9]{};
    /// x reflection column (0 environment), y first sky-visibility coefficient (others in irradiance[1..8].w), z 1
    /// when baked.
    glm::vec4 reflection{0.0f};
};

static_assert(sizeof(ProbeConstants) == 16 * PROBE_TEXELS,
              "ProbeConstants must be a tight array of vec4 to match std140");

/**
 * @brief Declared block size, with a spare vec4: a lone array becomes a StructuredBuffer on ANGLE D3D11 and
 * crashes.
 */
inline constexpr u32 PROBE_BLOCK_BYTES =
    static_cast<u32>(sizeof(ProbeConstants)) * PROBE_MAX_INSTANCES + 16;

}  // namespace esengine
