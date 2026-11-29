// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../../math/Math.hpp"

#include <algorithm>
#include <cmath>

namespace esengine {

/** Frame local mesh bounds for an orthographic preview. The eye direction is a unit vector. */
inline glm::mat4 makeMeshPreviewViewProjection(const glm::vec3& lo, const glm::vec3& hi,
                                               const glm::vec3& eyeDirection, float aspect) {
    const glm::vec3 centre = (lo + hi) * 0.5f;
    const float radius = std::max(glm::length(hi - lo) * 0.5f, 1e-4f);
    const glm::vec3 eye = centre + eyeDirection * (radius * 4.0f);
    const glm::mat4 view = glm::lookAt(eye, centre, glm::vec3(0.0f, 1.0f, 0.0f));

    // Frame the bounds after applying the orbit so a thin mesh stays legible.
    float half = 1e-4f;
    for (int corner = 0; corner < 8; ++corner) {
        const glm::vec3 at{(corner & 1) ? hi.x : lo.x, (corner & 2) ? hi.y : lo.y, (corner & 4) ? hi.z : lo.z};
        const glm::vec3 v = glm::vec3(view * glm::vec4(at, 1.0f));
        half = std::max({half, std::abs(v.x), std::abs(v.y)});
    }
    half *= 1.08f;

    // Expand the longer axis to keep the same world units per pixel on both axes.
    const float hx = aspect >= 1.0f ? half * aspect : half;
    const float hy = aspect >= 1.0f ? half : half / aspect;
    // From an eye at 4r, the bounding sphere occupies depths [3r, 5r].
    return math::ortho(-hx, hx, -hy, hy, radius * 2.0f, radius * 6.0f) * view;
}

}  // namespace esengine
