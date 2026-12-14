// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Velocity.hpp
 * @brief   Velocity component.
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
// Velocity Component
// =============================================================================

/**
 * @brief Linear and angular (rad/s) velocity, integrated into Transform in play; physics-owned entities are
 * skipped.
 */
ES_COMPONENT()
struct Velocity {
    /** @brief Linear velocity (units per second) */
    ES_PROPERTY(replicated)
    glm::vec3 linear{0.0f};

    /** @brief Angular velocity (radians per second) */
    ES_PROPERTY(replicated)
    glm::vec3 angular{0.0f};

    /** @brief Default constructor (zero velocity) */
    Velocity() = default;

    /**
     * @brief Constructs with linear velocity only
     * @param lin Linear velocity vector
     */
    explicit Velocity(const glm::vec3& lin) : linear(lin) {}

    /**
     * @brief Constructs with both linear and angular velocity
     * @param lin Linear velocity vector
     * @param ang Angular velocity vector
     */
    Velocity(const glm::vec3& lin, const glm::vec3& ang) : linear(lin), angular(ang) {}
};

}  // namespace esengine::ecs
