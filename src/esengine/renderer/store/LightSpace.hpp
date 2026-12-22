// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    LightSpace.hpp
 * @brief   Where a light's reach lies in a view: whether the view sees it, how much of the picture it takes, and which
 *          slices of depth it crosses. Pure arithmetic, shared by the tile masks and the grid a compute kernel fills.
 */
#pragma once

#include "../../core/Types.hpp"

#include <glm/glm.hpp>

#include <algorithm>
#include <cmath>

namespace esengine {

/// What a light can reach: nothing outside the sphere is lit by it.
struct LightSphere {
    glm::vec3 centre{0.0f};
    f32 radius = 0.0f;
};

/// A reach a hair wider than the light's: a fragment measures from an interpolated position.
inline f32 widenedReach(f32 radius) { return std::max(radius, 0.0001f) * 1.001f + 0.001f; }

/**
 * @brief The smallest sphere round a cone from @p position along @p aim (unit), whose half angle has the cosine @p cosHalf.
 * @details A narrow cone fits a sphere through its apex and its rim; one past 45 degrees the sphere on its rim; past a half
 *          space nothing smaller than the light's own.
 */
inline LightSphere coneSphere(const glm::vec3& position, const glm::vec3& aim, f32 radius, f32 cosHalf) {
    if (!(cosHalf > 0.0f)) return {position, radius};
    if (cosHalf >= 0.70710678f) {
        const f32 half = radius / (2.0f * cosHalf);
        return {position + aim * half, half};
    }
    return {position + aim * (radius * cosHalf), radius * std::sqrt(std::max(1.0f - cosHalf * cosHalf, 0.0f))};
}

/**
 * @brief How a view measures depth: along its axis through a perspective, whose slices grow with distance, or the picture's own
 *        depth through a parallel projection, whose slices are all as thick.
 */
struct LightDepthAxis {
    glm::vec3 direction{0.0f};
    f32 offset = 0.0f;
    f32 length = 0.0f;
    bool linear = false;

    /// Shallowest and deepest a sphere reaches, widened by what a float projection of its place can be off by.
    glm::vec2 span(const LightSphere& sphere) const {
        const glm::vec3 parts = direction * sphere.centre;
        const f32 at = parts.x + parts.y + parts.z + offset;
        const f32 size = std::abs(parts.x) + std::abs(parts.y) + std::abs(parts.z) + std::abs(offset);
        const f32 reach = sphere.radius * length + size * 2e-6f;
        return {at - reach, at + reach};
    }
};

inline glm::vec4 matrixRow(const glm::mat4& m, u32 row) { return {m[0][row], m[1][row], m[2][row], m[3][row]}; }

inline bool isParallelView(const glm::mat4& viewProjection) {
    return glm::vec3(matrixRow(viewProjection, 3)) == glm::vec3(0.0f);
}

inline LightDepthAxis lightDepthAxis(const glm::mat4& viewProjection) {
    const bool linear = isParallelView(viewProjection);
    const glm::vec4 row = matrixRow(viewProjection, linear ? 2 : 3);
    return {glm::vec3(row), row.w, glm::length(glm::vec3(row)), linear};
}

/**
 * @brief Depth as slices see it: 0 at the nearest reach a frame's lights have, 1 at the farthest.
 * @details `0` before the nearest is a slice of its own. The shaders do the same sum (lightSlice), from the same three numbers.
 */
struct LightSlicing {
    f32 scale = 0.0f;
    f32 bias = 0.0f;
    bool linear = false;

    f32 at(f32 depth) const { return (linear ? depth : std::log2(std::max(depth, 1e-6f))) * scale + bias; }

    u32 slice(f32 depth, u32 slices, f32 slack = 0.0f) const {
        const f32 last = static_cast<f32>(slices - 1);
        const f32 s = std::floor(1.0f + last * at(depth) + slack);
        // Written so that a depth that is not a number lands in the first.
        return s > 0.0f ? static_cast<u32>(std::min(s, last)) : 0u;
    }

    /// The first and the last slice a span crosses, a fiftieth of a slice wide either way; none when it ends behind the eye.
    bool range(const glm::vec2& span, u32 slices, u32& first, u32& last) const {
        if (!linear && !(span.y > 0.0f)) return false;
        first = slice(span.x, slices, -0.02f);
        last = slice(span.y, slices, 0.02f);
        return true;
    }
};

/// The slicing that spends its slices between @p span's ends, no more than 128 times apart through a perspective.
inline LightSlicing lightSlicing(const LightDepthAxis& axis, glm::vec2 span) {
    LightSlicing out;
    out.linear = axis.linear;
    if (!(span.y > span.x) || (!axis.linear && !(span.y > 0.0f))) return out;
    if (axis.linear) {
        // Thinner than a float tells the picture's depths apart by a fiftieth of a slice, there is nothing to cut.
        const f32 thinnest = 1e-3f * std::max({1.0f, std::abs(span.x), std::abs(span.y)});
        span.y = std::max(span.y, span.x + thinnest);
        out.scale = 1.0f / (span.y - span.x);
        out.bias = -span.x * out.scale;
        return out;
    }
    const f32 nearest = std::min(std::max(span.x, span.y / 128.0f), span.y * 0.5f);
    out.scale = 1.0f / (std::log2(span.y) - std::log2(nearest));
    out.bias = -std::log2(nearest) * out.scale;
    return out;
}

/// Whether any of a sphere may be in the picture: the four sides of the view, and in front of the eye of a perspective.
inline bool sphereInView(const glm::mat4& viewProjection, const LightSphere& sphere) {
    const glm::vec4 w = matrixRow(viewProjection, 3);
    const auto outside = [&](const glm::vec4& plane) {
        const glm::vec3 parts = glm::vec3(plane) * sphere.centre;
        const f32 size = std::abs(parts.x) + std::abs(parts.y) + std::abs(parts.z) + std::abs(plane.w);
        return parts.x + parts.y + parts.z + plane.w < -(sphere.radius * glm::length(glm::vec3(plane)) + size * 2e-6f);
    };
    for (u32 axis = 0; axis < 2; ++axis) {
        const glm::vec4 row = matrixRow(viewProjection, axis);
        if (outside(w + row) || outside(w - row)) return false;
    }
    return isParallelView(viewProjection) || !outside(w);
}

/**
 * @brief How much a light is missed from the picture when a frame cannot carry it: its strength times the share of the view its
 *        reach takes, nothing when the view does not see it.
 */
inline f32 lightImportance(const glm::mat4& viewProjection, const LightSphere& sphere, f32 strength) {
    if (!sphereInView(viewProjection, sphere)) return 0.0f;
    if (isParallelView(viewProjection)) return strength;
    const LightDepthAxis axis = lightDepthAxis(viewProjection);
    const f32 depth = glm::dot(axis.direction, sphere.centre) + axis.offset;
    const f32 reach = sphere.radius * axis.length;
    const f32 share = depth > reach ? reach / depth : 1.0f;
    return strength * share * share;
}

}  // namespace esengine
