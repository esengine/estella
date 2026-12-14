// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Occluder.hpp
 * @brief   A box sight does not pass through (ShadowCaster2D is for light).
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"

#include <glm/glm.hpp>

namespace esengine::ecs {

/** @brief A solid box cameras cannot see through, authored inside the geometry, rotated but unscaled. */
ES_COMPONENT(stability=beta)
struct Occluder {
    /** @brief Half the box, in world units, from the entity's position. The
     *         default fills an unscaled builtin cube exactly. */
    ES_PROPERTY(min=0, tooltip="Half the solid box, in world units, from the entity's position.")
    glm::vec3 halfExtents{50.0f, 50.0f, 50.0f};

    /** @brief Disabled occluders hide nothing, which is what every scene without
     *         one gets: the test costs a comparison and no object is ever refused. */
    ES_PROPERTY(tooltip="Off: this box hides nothing.")
    bool enabled{true};

    Occluder() = default;
};

}  // namespace esengine::ecs
