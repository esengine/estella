// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    FrameConstants.hpp
 * @brief   The one per-frame UBO (view-projection and friends), bound at FRAME_CONSTANTS_BINDING.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../rhi/GfxEnums.hpp"
#include "../store/ShadowFilterOffsets.hpp"

#include <glm/glm.hpp>

#include <cmath>
#include <cstddef>

namespace esengine {

/**
 * @brief CPU mirror of the std140 FrameConstants block; append here and in ShaderParser's block in the same
 * order. camera: w = 1 is the eye position, w = 0 the direction to the viewer.
 */
struct SceneDistanceFog {
    // Near distance, far distance and intensity. Zero intensity keeps the
    // scene shader inert in passes that never apply camera fog.
    // A height fog (w = 1) keeps its start distance, how much of the sun's glow shows, and its opacity here.
    glm::vec4 range{0.0f};
    // A height fog's is in the pipeline's space, with the strength of its glow in w.
    glm::vec4 color{0.0f};
    // Viewport origin followed by its reciprocal extent.
    glm::vec4 rasterRect{0.0f};
};

/// The rest of a height fog the scene's own shaders draw (SceneDistanceFog::range.w), at the block's end so a shorter copy of it still fits.
struct SceneHeightFog {
    glm::vec4 heightFogSun{0.0f};   ///< xyz toward the sun, w the glow's exponent.
    glm::vec4 heightFogTint{0.0f};  ///< rgb the glow's colour, w the share of the sky that is fogged.
    glm::vec4 heightFogAir{0.0f};   ///< x density at the base, y the eye's height above it, z the sky's distance, w the falloff.
    glm::vec4 heightFogClear{0.0f}; ///< What the scene was cleared to, for the backdrop that fogs its empty pixels (RenderFrame::collectSky).
};

struct FrameConstants {
    glm::mat4 viewProjection{1.0f};
    glm::vec4 camera{0.0f, 0.0f, 1.0f, 0.0f};
    /**
     * The inverse of the matrix ABOVE, so a shader holding a depth sample can put
     * it back in the world — of the UPLOADED one, since what a shader un-projects
     * is the clip space its own device rasterised into. Without it a sampled
     * depth is a number with no length in it.
     */
    glm::mat4 inverseViewProjection{1.0f};
    /// The high part of the render origin (RenderOrigin.hpp). W keeps the Y remainder for existing shaders.
    glm::vec4 renderOrigin{0.0f};
    glm::vec4 raster{0.0f}; // w is the device's near clip Z, assigned when uploading the frame.
    SceneDistanceFog distanceFog;
    // xy = near/far for a standard scene camera. z selects logarithmic scene depth.
    // w = scale for reconstructing clip Z from W in distant views, zero for ordinary projection.
    glm::vec4 perspectiveClipPlanes{0.0f};
    /// The residual on each axis. Combine it with local offsets before adding the high part.
    glm::vec4 renderOriginLow{0.0f};
    /// The scene eye for view-dependent geometry in a shadow pass. Same convention as camera.
    glm::vec4 sceneCamera{0.0f, 0.0f, 1.0f, 0.0f};
    SceneHeightFog heightFog;
};

/**
 * @brief Where the frame is seen from, read out of the matrix that projects it.
 *
 * @details A perspective eye (w = 1) is the point where clip X, Y and W are zero.
 *          An orthographic view has constant clip W. Its inverse Z axis points
 *          away from the viewer, so negate it to get the view direction (w = 0).
 */
inline glm::vec4 cameraFromViewProjection(const glm::mat4& viewProjection) {
    const auto& p = viewProjection;
    const glm::dvec3 w(p[0].w, p[1].w, p[2].w);
    if (w != glm::dvec3(0.0)) {
        // Solve the same three rows as perspectiveRayPerViewDepth. The depth
        // row can make the inverse clip axis' w arbitrarily small at a large near plane.
        const glm::dvec3 x(p[0].x, p[1].x, p[2].x), y(p[0].y, p[1].y, p[2].y);
        const glm::dvec3 wx = glm::cross(y, w), wy = glm::cross(w, x), ww = glm::cross(x, y);
        const double det = glm::dot(x, wx);
        if (std::isfinite(det) && det != 0.0) {
            const glm::dvec3 eye = -(wx * double(p[3].x) + wy * double(p[3].y) + ww * double(p[3].w)) / det;
            return glm::vec4(glm::vec3(eye), 1.0f);
        }
        return glm::vec4(0.0f, 0.0f, 1.0f, 0.0f);
    }
    const glm::vec4 axis = glm::inverse(viewProjection)[2];
    const f32 len = glm::length(glm::vec3(axis));
    if (!(len >= 1e-12f) || !std::isfinite(len)) return glm::vec4(0.0f, 0.0f, 1.0f, 0.0f);
    return glm::vec4(-glm::vec3(axis) / len, 0.0f);
}

/// Shift clip XY by a fixed amount after the divide, keeping clip Z and W unchanged.
inline glm::mat4 jitterViewProjection(const glm::mat4& viewProjection, const glm::vec2& jitterNdc) {
    glm::mat4 jittered = viewProjection;
    for (int col = 0; col < 4; ++col) {
        jittered[col][0] += jitterNdc.x * viewProjection[col][3];
        jittered[col][1] += jitterNdc.y * viewProjection[col][3];
    }
    return jittered;
}

/** @brief The projection for a device's clip depth range; [-1, 1] passes through unchanged. */
inline glm::mat4 toClipDepthRange(const glm::mat4& p, ClipDepthRange range) {
    if (range == ClipDepthRange::MinusOneToOne) return p;
    glm::mat4 out = p;
    for (int col = 0; col < 4; ++col) out[col][2] = (p[col][2] + p[col][3]) * 0.5f;
    return out;
}

inline constexpr f32 clipDepthNearZ(ClipDepthRange range) {
    return range == ClipDepthRange::MinusOneToOne ? -1.0f : 0.0f;
}

/** @brief Indexed uniform binding point the FrameConstants block is bound to. */
inline constexpr u32 FRAME_CONSTANTS_BINDING = 0;

/** @brief GLSL block name; must match the shader declarations and Shader::compile lookup. */
inline constexpr const char* FRAME_CONSTANTS_BLOCK = "FrameConstants";

/**
 * @brief Per-frame prefix of the injected TimeConstants block (std140).
 * @details u_time = (elapsed s, delta s, view exposure EV, elapsed s again for what is no motion: ShaderClock.hpp); u_viewport = (w, h, 1/w, 1/h) of the
 *          canvas in pixels. Engine-owned: ShaderParser injects the block into every
 *          assembled stage — shaders never declare it.
 */
struct FrameTimeValues {
    glm::vec4 time{0.0f};
    glm::vec4 viewport{0.0f};
    glm::vec4 quality{0.0f};
};

struct TimeConstants {
    FrameTimeValues frame;
    // Static tail shared by lit shaders. Per-frame writes touch only the prefix.
    std::array<glm::vec4, kShadowFilterOffsets.size()> shadowTaps = kShadowFilterOffsets;
};

static_assert(sizeof(FrameTimeValues) == 48);
static_assert(offsetof(TimeConstants, shadowTaps) == sizeof(FrameTimeValues));
static_assert(sizeof(TimeConstants) == 48 + 16 * kShadowFilterOffsets.size());

inline constexpr u32 TIME_CONSTANTS_BINDING = 3;
inline constexpr const char* TIME_CONSTANTS_BLOCK = "TimeConstants";

}  // namespace esengine
