// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    InstanceConstants.hpp
 * @brief   Where a draw's entry is in the frame's record texture, and what the entry says.
 * @details x is the draw's first record (gl_InstanceID restarts per draw); values are exact in RGBA32F.
 */
#pragma once

#include "../../core/Types.hpp"

namespace esengine {

/** @brief Indexed UBO binding point for the per-draw InstanceConstants block.
 *  Nine and not four: slot 4 is DRAW_PARAMS_BINDING, which every shader whose
 *  loose uniforms were lifted declares — two blocks on one binding is a pipeline
 *  the device refuses without naming either. */
inline constexpr u32 INSTANCE_CONSTANTS_BINDING = 8;

/** @brief GLSL block name; must match the injected mesh header + Shader::compile lookup. */
inline constexpr const char* INSTANCE_CONSTANTS_BLOCK = "InstanceConstants";

/** @brief Where one draw's entry is: a texel of the record texture. */
struct InstanceConstants {
    u32 entry = 0;
    /// std140 rounds a block up to a vec4 anyway; naming the rest keeps the C++
    /// size equal to what the shader's block occupies rather than nearly equal.
    u32 pad[3]{};
};

static_assert(sizeof(InstanceConstants) == 16,
              "InstanceConstants must be one vec4 to match std140");

/** @brief The most draws one call may carry where the device draws runs (WEBGL_multi_draw). */
inline constexpr u32 MULTI_DRAW_MAX = 64;

/**
 * @brief Whether this process's GLSL mesh programs count through a run's entries by gl_DrawID.
 *
 * @details Set by the GL device when it enables WEBGL_multi_draw, before any program is assembled, and read by the shader
 *          assembly, which then enables the extension in a stage that reads an entry.
 */
inline bool& glslMultiDraw() {
    static bool on = false;
    return on;
}

}  // namespace esengine
