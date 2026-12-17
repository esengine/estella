// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MaterialBindings.hpp
 * @brief   Material + `.esshader` entry points, for whichever core is embedded.
 * @details The SDK compiles a material's shader here and pushes its render state and
 *          params; the render path reads them by the handle a component carries.
 */
#pragma once


#include "../core/Types.hpp"
#include <string>

namespace esengine {

/**
 * Compile a `.esshader` permutation and register its param layout. @p featuresCsv
 * is the enabled `#pragma switch` set, comma-separated (each becomes `#define NAME 1`).
 * Returns the shader resource handle, or 0 on failure.
 */
u32 material_compileEsshader(const std::string& source, const std::string& featuresCsv);

/**
 * Publish a material's resolved render state. @p flags packs depthTest (bit 0),
 * depthWrite (bit 1) and CullMode (bits 2-3); @p depthBias is a value, so it is
 * its own parameter.
 */
void material_define(u32 materialId, u32 shaderHandle, u32 blendMode, u32 flags,
                     i32 depthBias);

/** Pack a named param's float components into the material's std140 block, by
 *  reflected offset. A no-op when the shader declares no matching `#pragma param`. */
void material_setUniform(u32 materialId, const std::string& name, u32 arity,
                         f32 v0, f32 v1, f32 v2, f32 v3);

/** Bind a texture param to its reflected sampler unit. @p textureHandle is an SDK
 *  texture resource handle; 0 clears the binding back to the param's default. */
void material_setTexture(u32 materialId, const std::string& name, u32 textureHandle);

void material_undefine(u32 materialId);

}  // namespace esengine
