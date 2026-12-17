// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TextureMetadata.hpp
 * @brief   Per-texture settings that change how sprites draw it: nine-slice borders and outline.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "../core/Types.hpp"

#include <glm/vec2.hpp>
#include <vector>

namespace esengine::resource {

// =============================================================================
// SliceBorder
// =============================================================================

/**
 * @brief Nine-slice border widths in pixels. A texture with any non-zero border
 *        is drawn as 9 quads that keep its corners unscaled.
 */
struct SliceBorder {
    f32 left = 0.0f;
    f32 right = 0.0f;
    f32 top = 0.0f;
    f32 bottom = 0.0f;

    bool hasSlicing() const {
        return left > 0 || right > 0 || top > 0 || bottom > 0;
    }

    bool isZero() const {
        return left == 0 && right == 0 && top == 0 && bottom == 0;
    }
};

// =============================================================================
// TextureMetadata
// =============================================================================

/** @brief Loaded from the texture's .meta sidecar file. */
struct TextureMetadata {
    SliceBorder sliceBorder;
    /// The convex outline a whole-picture sprite is drawn as instead of its rectangle, in 0..1 of the picture (v from the
    /// bottom, anticlockwise); empty draws the rectangle. Every texel with alpha lies inside it (the build works it out).
    std::vector<glm::vec2> outline;
};

}  // namespace esengine::resource
