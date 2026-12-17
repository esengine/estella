// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../ecs/Registry.hpp"
#include "./UITree.hpp"

#include <glm/glm.hpp>

namespace esengine::ecs {

/**
 * The world-space box a UI subtree is laid out in (the "screen"). Yoga solves
 * against its size; its center places a screen root. A box that only resized
 * needs a new solve, one that only moved needs only the roots repositioned.
 */
struct LayoutRect {
    f32 left;
    f32 bottom;
    f32 right;
    f32 top;

    [[nodiscard]] f32 width() const { return right - left; }
    [[nodiscard]] f32 height() const { return top - bottom; }
    [[nodiscard]] f32 centerX() const { return 0.5f * (left + right); }
    [[nodiscard]] f32 centerY() const { return 0.5f * (bottom + top); }
};

}  // namespace esengine::ecs
