// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ShaderHeaders.hpp
 * @brief   The shader source the parser injects ahead of a stage, in GLSL and WGSL.
 */
#pragma once

namespace esengine::resource {

extern const char* const kColorHelpers;
extern const char* const kFrameHeader;
extern const char* const kFragmentSceneDepth;
extern const char* const kTimeHeader;
extern const char* const kLightConstantsGLSL;
extern const char* const kCloudShadowGLSL;
extern const char* const kShadowAtlasGLSL;
extern const char* const kShadowCascadeWeightGLSL;
extern const char* const kLitHeader;
extern const char* const kLightmapHeader;
extern const char* const kPostLightHeader;
extern const char* const kSunVisibility;

extern const char* const kFrameHeaderWGSL;
extern const char* const kTimeHeaderWGSL;
extern const char* const kColorHelpersWGSL;
extern const char* const kLightConstantsWGSL;
extern const char* const kShadowCascadeWeightWGSL;
extern const char* const kCloudShadowWGSL;
extern const char* const kPostLightHeaderWGSL;
extern const char* const kSunVisibilityWGSL;
extern const char* const kLitHeaderWGSL;

}  // namespace esengine::resource
