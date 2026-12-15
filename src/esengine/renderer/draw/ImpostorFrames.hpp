// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ImpostorFrames.hpp
 * @brief   Impostor atlas directions on a hemi-octahedral grid, horizon included.
 * @details Matches `impostorFrameDirection` in sdk/src/render/impostor.ts, held by tests on both sides.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../math/Math.hpp"

#include <algorithm>
#include <cmath>

namespace esengine::impostor {

/** @brief Where on the unit square a direction of the upper hemisphere folds to. Below the horizon is taken as on it. */
inline glm::vec2 encode(glm::vec3 d) {
    d.y = std::max(d.y, 0.0f);
    const f32 s = std::abs(d.x) + std::abs(d.y) + std::abs(d.z);
    if (s < 1e-12f) return glm::vec2(0.5f);
    const f32 px = d.x / s, pz = d.z / s;
    return glm::vec2((px + pz) * 0.5f + 0.5f, (px - pz) * 0.5f + 0.5f);
}

/** @brief The direction a point of the unit square unfolds to. */
inline glm::vec3 decode(glm::vec2 uv) {
    const f32 qx = uv.x * 2.0f - 1.0f, qy = uv.y * 2.0f - 1.0f;
    const f32 px = (qx + qy) * 0.5f, pz = (qx - qy) * 0.5f;
    const f32 y = 1.0f - std::abs(px) - std::abs(pz);
    return glm::normalize(glm::vec3(px, std::max(y, 0.0f), pz));
}

/** @brief The direction, from the object toward the camera, that frame (@p i, @p j) is taken from. */
inline glm::vec3 frameDirection(u32 i, u32 j, u32 frames) {
    const f32 last = static_cast<f32>(std::max(frames, 2u) - 1u);
    return decode(glm::vec2(static_cast<f32>(i) / last, static_cast<f32>(j) / last));
}

/** @brief The frame taken nearest @p d, a direction from the object toward the viewer in the object's own space. */
inline glm::uvec2 nearestFrame(const glm::vec3& d, u32 frames) {
    const glm::vec2 uv = encode(d);
    const f32 last = static_cast<f32>(std::max(frames, 2u) - 1u);
    const u32 i = static_cast<u32>(std::clamp(std::lround(uv.x * last), 0L, static_cast<long>(last)));
    const u32 j = static_cast<u32>(std::clamp(std::lround(uv.y * last), 0L, static_cast<long>(last)));
    return {i, j};
}

/**
 * @brief The up a picture is taken with from @p d: world up laid flat across the view.
 *
 * @details Straight overhead there is no such thing, and -Z stands in (the bake's camera looks down with the object's -Z at the
 *          top of the picture). The card is drawn with the same rule, so a picture and its card agree on which way is up.
 */
inline glm::vec3 pictureUp(const glm::vec3& d) {
    glm::vec3 up = glm::vec3(0.0f, 1.0f, 0.0f) - d * d.y;
    if (glm::dot(up, up) < 1e-8f) return glm::vec3(0.0f, 0.0f, -1.0f);
    return glm::normalize(up);
}

struct CardFrame {
    glm::uvec2 cell;
    glm::vec3 right;
    glm::vec3 up;
};

/** The atlas was baked at unit scale. Take the viewing ray back through the
 * instance transform, then bring the selected picture's half-axes forward.
 * The caller keeps the original mesh for a singular scale. */
inline CardFrame cardFrame(const glm::vec3& toward, const glm::quat& rotation, const glm::vec3& scale,
                           f32 localRadius, u32 frames) {
    const glm::vec3 local = glm::normalize((glm::inverse(rotation) * toward) / scale);
    const glm::uvec2 cell = nearestFrame(local, frames);
    const glm::vec3 d = frameDirection(cell.x, cell.y, frames);
    const glm::vec3 up = pictureUp(d);
    const glm::vec3 extent = scale * localRadius;
    return {cell, rotation * (glm::cross(up, d) * extent), rotation * (up * extent)};
}

}  // namespace esengine::impostor
