// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Emitter2D.hpp
 * @brief   A 2D shape that gives out light to the scene's global illumination.
 * @details Read only while a GlobalIllumination2D is in the scene. The shape is placed the way a
 *          ShadowCaster2D's is: its own outline, or a box of its own size, at the Transform and
 *          turned with it. Light leaves every edge of it, so a lamp's glass, a lava pool or a
 *          neon sign lights what is near in its own shape, and a wall (a ShadowCaster2D) between
 *          them shades it. It draws nothing itself: the sprite that shows the lamp is the
 *          artwork, this is the light it gives.
 *
 * @copyright Copyright (c) 2026 ESEngine Team
 *            Licensed under the Apache License, Version 2.0.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"
#include "../../math/Math.hpp"

#include <vector>

namespace esengine::ecs {

/**
 * @brief A shape that lights the 2D scene through its global illumination.
 */
ES_COMPONENT(renderable=enabled)
struct Emitter2D {
    /** @brief The colour of the light it gives. */
    ES_PROPERTY(animatable)
    glm::vec4 color{1.0f, 1.0f, 1.0f, 1.0f};

    /** @brief How bright the light it gives is: what a surface surrounded by it on every side receives. */
    ES_PROPERTY(animatable, min=0, tooltip="How bright the light it gives is: what a surface surrounded by it on every side receives.")
    f32 intensity{1.0f};

    /** @brief Box size in world units (centred on the entity, turning with it). Ignored with a @ref path. */
    ES_PROPERTY(animatable, min=0, tooltip="Box size in world units (centred on the entity, turning with it). Unused when it has an outline.")
    glm::vec2 size{16.0f, 16.0f};

    /**
     * @brief The shape's outline in local units, or empty for @ref size's box.
     * @details Three points or more, in order round the shape, placed and turned by the Transform.
     */
    ES_PROPERTY()
    std::vector<glm::vec2> path;

    /** @brief Disabled emitters give no light. */
    ES_PROPERTY()
    bool enabled{true};

    bool operator==(const Emitter2D&) const = default;
};

}  // namespace esengine::ecs
