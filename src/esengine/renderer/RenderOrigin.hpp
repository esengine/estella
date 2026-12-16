// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderOrigin.hpp
 * @brief   The point a frame is drawn relative to, so far worlds keep float precision; zero changes nothing.
 * @details The host builds the view-projection for the same origin. One per frame, set between frames.
 */
#pragma once

#include "../core/Derived.hpp"

#include <glm/glm.hpp>
#include <glm/gtc/matrix_transform.hpp>

#include <cstring>

namespace esengine {

namespace render_origin_detail {
inline glm::dvec3& value() {
    static glm::dvec3 origin{0.0};
    return origin;
}

/// The origin as a source of kept state. Its revision is the origin itself, so state made at an origin is current again when
/// a nested draw (ScopedRenderOrigin) puts the origin back.
class OriginSource final : public Source {
public:
    OriginSource() : Source("render origin") {}
    u64 revision() const override {
        const glm::dvec3& o = value();
        u64 bits[3];
        std::memcpy(bits, &o, sizeof(bits));
        u64 h = 0xcbf29ce484222325ull;
        for (u64 b : bits) h = (h ^ b) * 0x100000001b3ull;
        return h;
    }
};
}  // namespace render_origin_detail

/// The render origin as a source of kept state (core/Derived.hpp).
inline const Source& renderOriginSource() {
    static const render_origin_detail::OriginSource source;
    return source;
}

/// The origin, in world units. A double, as the world positions it is taken from are far from zero. Reads renderOriginSource().
inline glm::dvec3& renderOrigin() {
    readSource(renderOriginSource());
    return render_origin_detail::value();
}

inline void setRenderOrigin(const glm::dvec3& origin) { render_origin_detail::value() = origin; }

/** Temporarily switch to the origin a nested draw's projection was built for. */
class ScopedRenderOrigin {
public:
    explicit ScopedRenderOrigin(const glm::dvec3& origin) : previous_(render_origin_detail::value()) {
        setRenderOrigin(origin);
    }
    ~ScopedRenderOrigin() { setRenderOrigin(previous_); }
    ScopedRenderOrigin(const ScopedRenderOrigin&) = delete;
    ScopedRenderOrigin& operator=(const ScopedRenderOrigin&) = delete;

private:
    glm::dvec3 previous_;
};

/// A world position as the frame draws it: from the origin.
inline glm::vec3 rebased(const glm::vec3& world) {
    return glm::vec3(glm::dvec3(world) - renderOrigin());
}

/// A view-projection made for `origin`, for a point given from the origin now: the point from the old origin is the new one's plus the step between them.
inline glm::mat4 viewProjectionFromOrigin(const glm::mat4& viewProjection, const glm::dvec3& origin) {
    const glm::dvec3 step = renderOrigin() - origin;
    if (step == glm::dvec3(0.0)) return viewProjection;
    return viewProjection * glm::translate(glm::mat4(1.0f), glm::vec3(step));
}

/// A model placed from `origin`, as it is placed from the origin now.
inline glm::mat4 modelFromOrigin(const glm::mat4& model, const glm::dvec3& origin) {
    const glm::dvec3 step = origin - renderOrigin();
    if (step == glm::dvec3(0.0)) return model;
    return glm::translate(glm::mat4(1.0f), glm::vec3(step)) * model;
}

}  // namespace esengine
