// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ContentRect.hpp
 * @brief   The size and anchor of world content that sprites, masks and hit tests read.
 * @details For Transform-placed content; with a UINode, its layout box wins.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"

#include <glm/glm.hpp>

namespace esengine::ecs {

/**
 * @brief The rectangle of this entity's content, in its own units.
 */
ES_COMPONENT(stability=experimental)
struct ContentRect {
    /** @brief Width and height in local units, before the transform's scale. */
    ES_PROPERTY(min=0, tooltip="Width and height of the content in local units (before scale).")
    glm::vec2 size{100.0f, 100.0f};

    /** @brief The point of the rectangle the transform sits on, as a fraction of its size. */
    ES_PROPERTY(normalized_of=size, tooltip="The point of the rectangle the entity sits on, as a fraction of its size (0.5,0.5 = centre). Rotation and scale turn about it.")
    glm::vec2 pivot{0.5f, 0.5f};
};

}  // namespace esengine::ecs
