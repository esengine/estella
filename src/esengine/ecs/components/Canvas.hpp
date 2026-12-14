// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Canvas.hpp
 * @brief   Canvas component: design resolution, pixels per unit and screen scaling.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"
#include "../../math/Math.hpp"

namespace esengine::ecs {

// =============================================================================
// Scale Mode
// =============================================================================

/**
 * @brief Canvas scaling mode for different screen resolutions
 */
ES_ENUM()
enum class CanvasScaleMode : u8 {
    FixedWidth,
    FixedHeight,
    Expand,
    Shrink,
    Match
};

// =============================================================================
// Canvas Component
// =============================================================================

/**
 * @brief Design resolution and scaling; world units are design pixels and orthoSize = designResolution.y / 2.
 * pixelsPerUnit is the physics scale.
 */
ES_COMPONENT()
struct Canvas {
    /** @brief Design resolution in pixels */
    ES_PROPERTY()
    glm::uvec2 designResolution{1920, 1080};

    /** @brief World pixels per physics meter (e.g., 100 means 100px = 1 Box2D meter) */
    ES_PROPERTY(min=1, tooltip="World pixels per physics meter (Box2D + tile collider scale).")
    f32 pixelsPerUnit{100.0f};

    /** @brief Scaling mode for different screen resolutions */
    ES_PROPERTY(tooltip="How the canvas adapts the design resolution to the screen.")
    CanvasScaleMode scaleMode{CanvasScaleMode::FixedHeight};

    /** @brief Match factor for Match scale mode (0 = width, 1 = height) */
    ES_PROPERTY(min=0, max=1, slider, tooltip="0 matches width, 1 matches height (Match mode only).")
    f32 matchWidthOrHeight{0.5f};

    /** @brief Background color for letterbox/pillarbox areas */
    ES_PROPERTY()
    glm::vec4 backgroundColor{0.0f, 0.0f, 0.0f, 1.0f};

    /** @brief Sorting layer this canvas' UI belongs to, for Camera.cullingMask.
     *         Membership only — UI draw order comes from the tree, not from this. */
    ES_PROPERTY(step=1, enum_source=sortingLayers, tooltip="Sorting layer this UI belongs to: cameras cull by it, and a CanvasEffect draws its layer as one picture. Draw order is the hierarchy (a later sibling on top), not this.")
    i32 layer{0};

    Canvas() = default;
};

}  // namespace esengine::ecs
