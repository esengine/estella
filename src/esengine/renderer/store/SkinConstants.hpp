// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    SkinConstants.hpp
 * @brief   Per-draw bone matrices (world space, jointWorld * inverseBind).
 * @details A uniform block, since WebGPU textures are fragment-only here.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../rhi/GfxEnums.hpp"
#include "../../math/Math.hpp"

namespace esengine {

/** @brief Indexed UBO binding point for the per-draw SkinConstants block. */
inline constexpr u32 SKIN_CONSTANTS_BINDING = 5;

/** @brief GLSL block name; must match the shader's declaration + Shader::compile lookup. */
inline constexpr const char* SKIN_CONSTANTS_BLOCK = "SkinConstants";

/** @brief std140 mirror of the block. One mat4 per joint, MESH_MAX_BONES of them. */
struct SkinConstants {
    glm::mat4 bones[MESH_MAX_BONES];
};

static_assert(sizeof(SkinConstants) == MESH_MAX_BONES * 64,
              "SkinConstants must be a tight array of mat4 to match std140");

}  // namespace esengine
