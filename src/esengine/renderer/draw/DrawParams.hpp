// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    DrawParams.hpp
 * @brief   Per-draw UBO for user and post-process shaders' loose uniforms.
 * @details rewriteLooseUniforms() lifts them into std140 `DrawParams`; setUniform writes a shadow that
 *          commitParams() uploads. Samplers stay loose.
 */
#pragma once

#include "../../core/Types.hpp"

#include <string>
#include <vector>

namespace esengine {

/** @brief Indexed UBO binding point for the per-draw DrawParams block.
 *  (0 = FrameConstants, 1 = MaterialConstants, 2 = LightConstants, 3 = TimeConstants.) */
inline constexpr u32 DRAW_PARAMS_BINDING = 4;

/** @brief GLSL block name; must match the rewriter's generated block + Shader::compile lookup. */
inline constexpr const char* DRAW_PARAMS_BLOCK = "DrawParams";

/** @brief The zeroed fallback UBO bound for draws that never commit params, so WebGL accepts them. */
inline constexpr u32 DRAW_PARAMS_FALLBACK_SIZE = 4096;

/** @brief GLSL type of one lifted uniform (the subset the rewriter supports). */
enum class DrawParamType : u8 { Float, Int, Vec2, Vec3, Vec4, Mat3, Mat4 };

/** @brief One lifted uniform's slot in a shader's std140 DrawParams block. */
struct DrawParamSlot {
    std::string name;
    DrawParamType type = DrawParamType::Float;
    u32 offset = 0;  ///< std140 byte offset within the block.
};

/** @brief A shader's DrawParams layout: lifted members + 16-aligned block size. */
struct DrawParamsLayout {
    std::vector<DrawParamSlot> slots;
    u32 blockSize = 0;  ///< 0 ⇒ the shader has no DrawParams block.

    bool empty() const { return blockSize == 0; }
    const DrawParamSlot* find(const std::string& name) const;
};

/** @brief std140 size/base-alignment of a supported param type. */
void drawParamSizeAlign(DrawParamType t, u32& size, u32& align);

/** @brief Result of rewriteLooseUniforms; layout.empty() ⇒ sources unchanged. */
struct DrawParamsRewrite {
    std::string vertexSrc;
    std::string fragmentSrc;
    DrawParamsLayout layout;
};

/**
 * @brief Lift loose scalar, vector and matrix uniforms of both stages into one DrawParams block.
 * @details Arrays, initializers, samplers and structs stay loose; inputs return unchanged on type conflicts.
 */
DrawParamsRewrite rewriteLooseUniforms(const std::string& vertexSrc, const std::string& fragmentSrc);

}  // namespace esengine
