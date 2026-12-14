// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MaterialConstants.hpp
 * @brief   Binding of per-material `#pragma param` UBOs; material textures start at MATERIAL_TEXTURE_UNIT_BASE.
 */
#pragma once

#include "../../core/Types.hpp"

namespace esengine {

/** @brief Indexed UBO binding point for the per-material MaterialConstants block. */
inline constexpr u32 MATERIAL_CONSTANTS_BINDING = 1;

/** @brief GLSL block name; must match ShaderParser's generated block + Shader::compile lookup. */
inline constexpr const char* MATERIAL_CONSTANTS_BLOCK = "MaterialConstants";

/** @brief First sampler unit a material texture parameter may use (batch owns units 0..7). */
inline constexpr u32 MATERIAL_TEXTURE_UNIT_BASE = 8;

/** @brief The top engine unit, where a PostProcess pass reads scene depth. */
inline constexpr u32 kSceneDepthUnit = 7;

/**
 * @brief The unit a PostProcess pass reads the scene's surface record at: what a surface IS —
 *        octahedral normal in rg, roughness in b, metalness in a (0 = nothing wrote here).
 *
 * @details Just below the depth, on the same reasoning: the loose-uniform path fills upward from
 *          2 and stops short of both, and a material's own textures start at 8.
 */
inline constexpr u32 kGBufferUnit = 6;

}  // namespace esengine
